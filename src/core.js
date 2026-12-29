// Runtime-agnostic CLI execution, injection cache and prompt composition.
// Adapters inject host execution, logging and authorization capabilities;
// neither plugin SDK is imported here.

import { parseCommand, classifyCommand, isDestructive } from './lib/helpers.js'
import { createPermissionIntent, permissionUnavailable } from './lib/permissions.js'
import { renderProposal, renderSpec, renderDesign, renderTasks, toggleTasks, DESIGN_WORD_CAP } from './lib/render.js'

export { isDestructive }

// ---------------------------------------------------------------------------
// V2 tool-visibility constant (design.md D-2)
// ---------------------------------------------------------------------------

/**
 * Every V2 custom tool descriptor MUST carry this, or it silently becomes
 * Code-Mode-only (indirect-call-only) instead of directly callable —
 * confirmed empirically against the real host in the opencode-use port.
 * Applied uniformly to all three tools, never re-spelled per call site.
 */
export const V2_TOOL_OPTIONS = Object.freeze({ codemode: false })

const TOOLS_NOTICE =
  'This project uses OpenSpec: use the `openspec_cli`, `openspec_status`, `openspec_instructions`, ' +
  '`openspec_write_proposal`, `openspec_write_spec`, `openspec_write_design`, `openspec_write_tasks` and ' +
  '`openspec_complete_tasks` tools (see their descriptions) instead of the `openspec` CLI and hand-written artifact files.'

const MAX_SUMMARISED_CHANGES = 5
const NEXT_STEP_TIMEOUT_MS = 5000
const STALE_AFTER_MS = 30000
const MAX_DEPENDENCY_CHARS = 20000

export const DEFAULT_TIMEOUT_MS = 120000
export const MIN_TIMEOUT_MS = 1000
export const MAX_TIMEOUT_MS = 600000
const INTERNAL_TIMEOUT_MS = 30000

const BLOCKED_HINT =
  'This command is not available through openspec_cli. Ask the user to run it in their own terminal.'
const TIMEOUT_HINT =
  'The process was killed. Project state may be partly changed: inspect `openspec list` and git status.'

// ---------------------------------------------------------------------------
// resolveWorkdir (design.md D-4)
// ---------------------------------------------------------------------------

/**
 * Resolves the working directory for a tool call.
 * Priority: args.workdir (if non-empty) -> the session-scoped directory
 * (looked up via sessionDirs.get(sessionID), if both are provided) -> defaultDir.
 *
 * V1 supplies `defaultDir = context.worktree ?? context.directory` per call
 * and no `sessionDirs`/`sessionID` (preserving exact V1 behavior). V2 has no
 * per-call directory field on `Tool.Context` at all (design.md F5), so it
 * supplies `sessionDirs`/`sessionID` (tracked from the session.created event
 * stream) and `defaultDir = ctx.location.directory` as the final fallback.
 *
 * @param {{ workdir?: string }} args
 * @param {{ defaultDir: string, sessionID?: string, sessionDirs?: Map<string,string> }} resolveCtx
 * @returns {string}
 */
export function resolveWorkdir(args, { defaultDir, sessionID, sessionDirs }) {
  if (args.workdir && args.workdir.length > 0) return args.workdir
  if (sessionID && sessionDirs?.has(sessionID)) return sessionDirs.get(sessionID)
  return defaultDir
}

// ---------------------------------------------------------------------------
// runOpenspec — shared CLI helper
// ---------------------------------------------------------------------------

/**
 * Run `openspec <argv>` in cwd via the injected `exec` capability
 * (src/lib/exec.js). A non-zero exit is a normal result; `exec` rejects only
 * when the process cannot be spawned.
 *
 * @param {Function} exec
 * @param {string} cwd
 * @param {string[]} argv
 * @param {number} [timeoutMs]
 */
export function runOpenspec(exec, cwd, argv, timeoutMs = INTERNAL_TIMEOUT_MS) {
  return exec(argv, { cwd, timeoutMs })
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

/**
 * Runs an openspec command and returns its parsed JSON stdout, or undefined
 * on any failure (spawn error, timeout, non-JSON output, and a non-zero exit
 * unless `anyExit`: `validate` exits 1 for an invalid change and still prints
 * its report).
 */
async function runJson(exec, dir, argv, timeoutMs, { anyExit = false } = {}) {
  try {
    const proc = await runOpenspec(exec, dir, argv, timeoutMs)
    if (proc.timedOut || (!anyExit && proc.exitCode !== 0)) return undefined
    return JSON.parse(proc.stdout)
  } catch {
    return undefined
  }
}

/** The change's validation report as `{ valid, issues }`, or null when it cannot be had. */
async function runValidation(exec, dir, change) {
  const report = await runJson(exec, dir, ['validate', change, '--type', 'change', '--json'], INTERNAL_TIMEOUT_MS, { anyExit: true })
  const item = report?.items?.[0]
  return item
    ? { valid: item.valid, issues: (item.issues ?? []).map(i => ({ level: i.level, path: i.path, message: i.message })) }
    : null
}

/**
 * The next action for a change: the first artifact ready to write while
 * planning is open, then the first unchecked task, then "ready to archive".
 * Undefined when the CLI cannot say.
 */
async function deriveNextStep(exec, dir, name) {
  const status = await runJson(exec, dir, ['status', '--change', name, '--json'], NEXT_STEP_TIMEOUT_MS)
  if (!status) return undefined
  if (!status.isPlanningComplete) {
    const ready = (status.artifacts ?? []).find(a => a.status === 'ready')
    return ready ? `write ${ready.id}` : undefined
  }
  const apply = await runJson(exec, dir, ['instructions', 'apply', '--change', name, '--json'], NEXT_STEP_TIMEOUT_MS)
  if (!apply) return undefined
  const task = (apply.tasks ?? []).find(t => !t.done)
  if (task) return `task ${task.id}: ${task.description}`
  return apply.state === 'all_done' ? 'ready to archive' : undefined
}

// Per cache map and directory: the sequence number of the newest populate
// started (an older one must not overwrite its result) and whether a
// background refresh is running (at most one at a time).
const populateState = new WeakMap()

function stateFor(cacheByDir, dir) {
  let perDir = populateState.get(cacheByDir)
  if (!perDir) populateState.set(cacheByDir, (perDir = new Map()))
  let state = perDir.get(dir)
  if (!state) perDir.set(dir, (state = { latest: 0, refreshing: false }))
  return state
}

/**
 * Populate (or refresh) the injection cache entry for a project directory.
 * When several populates overlap, only the newest one writes its result.
 *
 * @param {Map<string, object>} cacheByDir
 * @param {Function} exec
 * @param {(level: string, message: string, err?: unknown) => void} log
 * @param {string} dir
 * @param {number} [timeoutMs]
 */
export async function populateCache(cacheByDir, exec, log, dir, timeoutMs) {
  const state = stateFor(cacheByDir, dir)
  const mine = ++state.latest
  const isCurrent = () => state.latest === mine
  // Keep the last good entry: an empty one would hide the active changes.
  // Its timestamp moves so a failing refresh is not retried on every call.
  const keepPrevious = () => {
    if (!isCurrent()) return
    const previous = cacheByDir.get(dir)
    if (previous) previous.at = Date.now()
    else cacheByDir.set(dir, { present: true, changes: [], at: Date.now() })
  }
  try {
    const proc = await runOpenspec(exec, dir, ['list', '--json'], timeoutMs)
    if (proc.timedOut || proc.exitCode !== 0) {
      keepPrevious()
      return
    }
    let changes = []
    try {
      const parsed = JSON.parse(proc.stdout)
      changes = (parsed.changes ?? []).map(c => ({
        name: c.name,
        done: c.completedTasks ?? 0,
        total: c.totalTasks ?? 0,
      }))
    } catch {
      // JSON parse failure — leave changes empty, cache still marked present
    }
    await Promise.all(
      changes.slice(0, MAX_SUMMARISED_CHANGES).map(async c => {
        c.next = await deriveNextStep(exec, dir, c.name)
      }),
    )
    if (isCurrent()) cacheByDir.set(dir, { present: true, changes, at: Date.now() })
  } catch (err) {
    log('error', `populateCache failed for ${dir}`, err)
    keepPrevious()
  }
}

/**
 * Starts a cache refresh without waiting for it when the entry for `dir` is
 * older than STALE_AFTER_MS and no refresh is already running. Never called
 * from the injection hook, which must stay free of subprocesses.
 */
function refreshIfStale(caps, dir) {
  const entry = caps.cacheByDir.get(dir)
  if (!entry?.present || Date.now() - entry.at <= STALE_AFTER_MS) return
  const state = stateFor(caps.cacheByDir, dir)
  if (state.refreshing) return
  state.refreshing = true
  populateCache(caps.cacheByDir, caps.exec, caps.log, dir)
    .catch(() => {}) // a throwing log callback must not become an unhandled rejection
    .finally(() => {
      state.refreshing = false
    })
}

/**
 * Handles a session-created event: checks for `openspec/` presence and
 * populates (or marks absent) the cache entry for that directory.
 *
 * @param {Map<string, object>} cacheByDir
 * @param {Function} exec
 * @param {(level: string, message: string, err?: unknown) => void} log
 * @param {(path: string) => boolean} existsSyncFn
 * @param {string} dir
 * @param {{ join: (...parts: string[]) => string }} pathLib
 * @param {number} [timeoutMs]
 */
export async function handleSessionCreated(cacheByDir, exec, log, existsSyncFn, dir, pathLib, timeoutMs) {
  if (!dir) return
  const present = existsSyncFn(pathLib.join(dir, 'openspec'))
  if (!present) {
    cacheByDir.set(dir, { present: false, changes: [], at: Date.now() })
    return
  }
  await populateCache(cacheByDir, exec, log, dir, timeoutMs)
}

// ---------------------------------------------------------------------------
// System-prompt composition (pure — no I/O)
// ---------------------------------------------------------------------------

/**
 * Returns an array of plain-text strings to inject into the system prompt
 * for the given directory's cache state. Each adapter wraps these as its
 * runtime requires (V1 pushes bare strings; V2 wraps each in
 * `{type:'text', text}`, design.md F13).
 *
 * @param {string} dir
 * @param {Map<string, object>} cacheByDir
 * @returns {string[]}
 */
export function composeSystemParts(dir, cacheByDir) {
  const entry = cacheByDir.get(dir)
  if (!entry) {
    return [TOOLS_NOTICE]
  }
  if (!entry.present) {
    return []
  }
  const parts = [TOOLS_NOTICE]
  if (entry.changes.length > 0) {
    const lines = entry.changes
      .slice(0, MAX_SUMMARISED_CHANGES)
      .map(c => `  - ${c.name} (${c.done}/${c.total} tasks done)${c.next ? ` - next: ${c.next}` : ''}`)
    const omitted = entry.changes.length - lines.length
    if (omitted > 0) lines.push(`  - ... ${omitted} more`)
    parts.push(`## Active OpenSpec changes\n\n${lines.join('\n')}`)
  }
  return parts
}

// ---------------------------------------------------------------------------
// Tool behaviors
// ---------------------------------------------------------------------------

/**
 * @typedef {{ exec: Function, log: (level: string, message: string, err?: unknown) => void,
 *   confirm: ((command: string) => Promise<void>) | null, cacheByDir: Map<string, object>,
 *   readFile?: Function, writeFile?: Function, pathExists?: Function,
 *   runtime?: string, authorize?: (intent: object, context: object) => Promise<object | void> }} Caps
 * @typedef {{ defaultDir: string, sessionID?: string, sessionDirs?: Map<string,string>,
 *   agent?: string, messageID?: string, id?: string }} ResolveCtx
 */

const timeoutResult = ({ stdout, stderr }, timeoutMs) => ({
  stdout,
  stderr,
  exitCode: null,
  timedOut: true,
  reason: 'timeout',
  error: `Command exceeded ${timeoutMs} ms`,
  hint: TIMEOUT_HINT,
})

const isValidTimeout = (t) => Number.isInteger(t) && t >= MIN_TIMEOUT_MS && t <= MAX_TIMEOUT_MS

/**
 * Native authorization is outside spawn-error conversion: a host decline
 * must retain its step-ending control flow, not become ordinary tool output.
 *
 * @param {{ command: string, workdir?: string, timeout?: number }} args
 * @param {ResolveCtx} resolveCtx
 * @param {Caps} caps
 * @returns {Promise<string>} JSON-stringified result
 */
export async function executeOpenspecCli(args, resolveCtx, caps) {
  let workdir = resolveWorkdir(args, resolveCtx)
  const parsed = parseCommand(args.command)
  if (!parsed.ok) return JSON.stringify({ error: parsed.error, reason: parsed.reason, exitCode: null })

  const timeoutMs = args.timeout ?? DEFAULT_TIMEOUT_MS
  if (!isValidTimeout(timeoutMs)) {
    return JSON.stringify({
      error: `timeout must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} ms`,
      reason: 'invalid-timeout',
      exitCode: null,
    })
  }

  const classification = classifyCommand(parsed)
  const { blocked, destructive } = classification
  let readOnly = classification.readOnly
  if (blocked) {
    return JSON.stringify({
      cancelled: true,
      reason: blocked,
      error: `Refused: \`${parsed.verb}${parsed.subverb ? ' ' + parsed.subverb : ''}\` (${blocked})`,
      hint: BLOCKED_HINT,
    })
  }

  let argv = parsed.argv
  if (caps.runtime === 'v2') {
    const intent = createPermissionIntent(parsed, workdir)
    if (!intent.ok) return JSON.stringify(intent.refusal)
    ;({ workdir, argv, readOnly } = intent)
    if (!readOnly) {
      if (typeof caps.authorize !== 'function') {
        return JSON.stringify(permissionUnavailable('Native authorization capability is unavailable'))
      }
      const refusal = await caps.authorize(intent, resolveCtx)
      if (refusal) return JSON.stringify(refusal)
    }
  } else if (destructive && caps.confirm) {
    try {
      await caps.confirm(args.command)
    } catch {
      return JSON.stringify({ cancelled: true })
    }
  }

  let result
  try {
    result = await runOpenspec(caps.exec, workdir, argv, timeoutMs)
  } catch (err) {
    caps.log('error', 'openspec_cli spawn failed', err)
    return JSON.stringify({ error: err?.message ?? String(err), reason: 'spawn-failed', exitCode: null })
  }

  if (!readOnly) await populateCache(caps.cacheByDir, caps.exec, caps.log, workdir)

  if (result.timedOut) return JSON.stringify(timeoutResult(result, timeoutMs))
  const { stderr, exitCode } = result
  try {
    return JSON.stringify({ data: JSON.parse(result.stdout), stderr, exitCode })
  } catch {
    return JSON.stringify({ stdout: result.stdout, stderr, exitCode })
  }
}

const failure = (result) => ({ error: result.stderr || result.stdout, exitCode: result.exitCode })

/** The directory for a glob output path (`specs/**\/*.md` -> `specs`), else the path itself. */
const outputDir = (path) => path.replace(/[\\/][^\\/]*\*.*$/, '')

const artifactOutputPath = (status, artifact) =>
  outputDir(status.artifactPaths?.[artifact.id]?.resolvedOutputPath ?? `${status.changeRoot}/${artifact.outputPath}`)

/**
 * @param {{ change: string, workdir?: string }} args
 * @param {ResolveCtx} resolveCtx
 * @param {Caps} caps
 * @returns {Promise<string>} JSON-stringified result
 */
export async function executeOpenspecStatus(args, resolveCtx, caps) {
  const workdir = resolveWorkdir(args, resolveCtx)
  refreshIfStale(caps, workdir)
  try {
    const [result, apply, validation] = await Promise.all([
      runOpenspec(caps.exec, workdir, ['status', '--change', args.change, '--json']),
      runJson(caps.exec, workdir, ['instructions', 'apply', '--change', args.change, '--json'], INTERNAL_TIMEOUT_MS),
      runValidation(caps.exec, workdir, args.change),
    ])
    if (result.timedOut) return JSON.stringify(timeoutResult(result, INTERNAL_TIMEOUT_MS))
    if (result.exitCode !== 0) return JSON.stringify(failure(result))
    let raw
    try {
      raw = JSON.parse(result.stdout)
    } catch (err) {
      return JSON.stringify({ error: `Failed to parse openspec output: ${err?.message}`, exitCode: null })
    }
    return JSON.stringify({
      change: raw.changeName ?? args.change,
      schema: raw.schemaName,
      isPlanningComplete: raw.isPlanningComplete ?? false,
      artifacts: (raw.artifacts ?? []).map(a => ({
        id: a.id,
        status: a.status,
        requires: a.requires ?? [],
        missingDeps: a.missingDeps ?? [],
        outputPath: artifactOutputPath(raw, a),
      })),
      applyRequires: raw.applyRequires ?? [],
      nextSteps: raw.nextSteps ?? [],
      apply: apply ? { state: apply.state, progress: apply.progress, tasks: apply.tasks ?? [] } : null,
      validation,
    })
  } catch (err) {
    caps.log('error', 'openspec_status failed', err)
    return JSON.stringify({ error: err?.message ?? String(err), exitCode: null })
  }
}

/**
 * Text of a dependency's existing files; a dependency that is a glob (several
 * files) marks each with its path relative to the change directory. Only
 * files inside the change directory are read (`caps.readFile` also resolves
 * symlinks), reading stops once the cap is passed, and an unreadable file
 * contributes nothing.
 */
async function readDependency(caps, changeDir, files, marked) {
  const parts = []
  let length = 0
  for (const file of files) {
    if (length > MAX_DEPENDENCY_CHARS) break
    const relative = file.startsWith(changeDir) ? file.slice(changeDir.length) : ''
    if (!/^[\\/]/.test(relative) || relative.split(/[\\/]/).includes('..')) continue
    try {
      const text = await caps.readFile(changeDir, file, MAX_DEPENDENCY_CHARS * 4 + 4)
      const part = marked ? `<!-- file: ${relative.slice(1)} -->\n${text}` : text
      parts.push(part)
      length += part.length
    } catch {
      // a file that cannot be read is left out
    }
  }
  const content = parts.join('\n')
  return content.length > MAX_DEPENDENCY_CHARS
    ? { content: content.slice(0, MAX_DEPENDENCY_CHARS), truncated: true }
    : { content, truncated: false }
}

/**
 * @param {{ artifact: string, change: string, workdir?: string }} args
 * @param {ResolveCtx} resolveCtx
 * @param {Caps} caps
 * @returns {Promise<string>} JSON-stringified result
 */
export async function executeOpenspecInstructions(args, resolveCtx, caps) {
  if (args.artifact === 'apply') {
    return JSON.stringify({
      error: '`apply` is not an artifact: task progress is in the `apply` field of openspec_status',
      reason: 'unsupported-artifact',
      exitCode: null,
    })
  }
  const workdir = resolveWorkdir(args, resolveCtx)
  refreshIfStale(caps, workdir)
  try {
    const [result, status] = await Promise.all([
      runOpenspec(caps.exec, workdir, ['instructions', args.artifact, '--change', args.change, '--json']),
      runJson(caps.exec, workdir, ['status', '--change', args.change, '--json'], INTERNAL_TIMEOUT_MS),
    ])
    if (result.timedOut) return JSON.stringify(timeoutResult(result, INTERNAL_TIMEOUT_MS))
    if (result.exitCode !== 0) return JSON.stringify(failure(result))
    let raw
    try {
      raw = JSON.parse(result.stdout)
    } catch (err) {
      return JSON.stringify({ error: `Failed to parse openspec output: ${err?.message}`, exitCode: null })
    }
    const dependencies = await Promise.all(
      (raw.dependencies ?? []).map(async d => ({
        id: d.id,
        path: d.path,
        ...(await readDependency(caps, raw.changeDir, status?.artifactPaths?.[d.id]?.existingOutputPaths ?? [], d.path?.includes('*') ?? false)),
      })),
    )
    return JSON.stringify({
      change: raw.changeName ?? args.change,
      artifact: raw.artifactId ?? args.artifact,
      schema: raw.schemaName,
      template: raw.template ?? '',
      instruction: raw.instruction ?? '',
      outputPath: outputDir(raw.resolvedOutputPath ?? ''),
      existingOutputPaths: raw.existingOutputPaths ?? [],
      unlocks: raw.unlocks ?? [],
      dependencies,
    })
  } catch (err) {
    caps.log('error', 'openspec_instructions failed', err)
    return JSON.stringify({ error: err?.message ?? String(err), exitCode: null })
  }
}

// ---------------------------------------------------------------------------
// Artifact writing
// ---------------------------------------------------------------------------

const MAX_ARTIFACT_BYTES = 1024 * 1024
const SUPPORTED_SCHEMA = 'spec-driven'
const WRITE_ACTION = 'openspec.write-artifact'
const WRITE_REASONS = new Set(['outside-change', 'not-regular-file', 'exists'])

const WRITERS = {
  proposal: { tool: 'openspec_write_proposal', render: renderProposal, file: () => 'proposal.md' },
  spec: { tool: 'openspec_write_spec', render: renderSpec, file: (args) => `specs/${args.capability}/spec.md` },
  design: { tool: 'openspec_write_design', render: renderDesign, file: () => 'design.md' },
  tasks: { tool: 'openspec_write_tasks', render: renderTasks, file: () => 'tasks.md' },
}

const invalidInput = (error) => JSON.stringify({ error, reason: 'invalid-input', exitCode: null })

/** The change's directory, or a ready response when the change cannot be written to. */
async function lookupChange(caps, workdir, change) {
  const result = await runOpenspec(caps.exec, workdir, ['status', '--change', change, '--json'])
  if (result.timedOut) return { response: timeoutResult(result, INTERNAL_TIMEOUT_MS) }
  if (result.exitCode !== 0) return { response: failure(result) }
  let raw
  try {
    raw = JSON.parse(result.stdout)
  } catch (err) {
    return { response: { error: `Failed to parse openspec output: ${err?.message}`, exitCode: null } }
  }
  if (raw.schemaName !== SUPPORTED_SCHEMA) {
    return {
      response: {
        error: `Writing artifacts is supported for the ${SUPPORTED_SCHEMA} schema only; this change uses ${raw.schemaName}. Use openspec_cli and a file tool.`,
        reason: 'unsupported-schema', schema: raw.schemaName, exitCode: null,
      },
    }
  }
  const absolute = (p) => typeof p === 'string' && /^(?:[A-Za-z]:)?[\\/]/.test(p)
  if (!absolute(raw.changeRoot) || !absolute(raw.planningHome?.changesDir) || !absolute(raw.planningHome?.root)) {
    return { response: { error: 'openspec status did not report the change directory', reason: 'write-failed', exitCode: null } }
  }
  return { root: raw.changeRoot, within: raw.planningHome.changesDir, bound: raw.planningHome.root }
}

/**
 * The whole text of a file of the change, or null when it does not exist.
 * A file over the cap is refused (`too-large`) rather than silently cut.
 */
async function readArtifact(caps, root, path) {
  let text
  try {
    text = await caps.readFile(root, path, MAX_ARTIFACT_BYTES + 1)
  } catch (err) {
    if (err?.code === 'ENOENT') return null
    throw err
  }
  if (Buffer.byteLength(text) > MAX_ARTIFACT_BYTES) {
    throw Object.assign(new Error(`${path} is larger than ${MAX_ARTIFACT_BYTES} bytes`), { reason: 'too-large' })
  }
  return text
}

const existsRefusal = (path) => ({ cancelled: true, reason: 'exists', path, hint: 'Pass overwrite: true to replace it' })

/**
 * V2 asserts the write natively; V1 asks when the call replaces a file
 * (`overwrite`). A host decline propagates (V2) or cancels (V1); an unknown
 * runtime is refused. Returns a refusal object, or null to proceed.
 */
async function authorizeWrite(caps, resolveCtx, { tool, workdir, root, relatives, overwrite }) {
  if (caps.runtime === 'v2') {
    if (typeof caps.authorize !== 'function') return permissionUnavailable('Native authorization capability is unavailable')
    const refusal = await caps.authorize({
      action: WRITE_ACTION, operation: 'write-artifact', workdir, argv: [tool, ...relatives],
      resource: JSON.stringify([root, ...relatives]),
    }, resolveCtx)
    return refusal ?? null
  }
  if (caps.runtime !== 'v1') return permissionUnavailable('Unknown runtime: writes are not authorized')
  if (overwrite) {
    if (typeof caps.confirm !== 'function') return permissionUnavailable('Confirmation capability is unavailable')
    try {
      await caps.confirm(`${tool} ${relatives[0]}`)
    } catch {
      return { cancelled: true }
    }
  }
  return null
}

/**
 * Writes the files last to first (the primary file is `files[0]`, so a
 * failure leaves nothing that blocks a retry), then returns the result with
 * the change's validation.
 */
async function commitWrite(caps, workdir, change, { root, within, bound }, files, extra = {}) {
  let current = files[0]
  try {
    for (current of [...files].reverse()) {
      await caps.writeFile(root, `${root}/${current.relative}`, current.content, { overwrite: current.overwrite, within, bound })
    }
  } catch (err) {
    const path = `${root}/${current.relative}`
    if (err?.reason === 'exists') return JSON.stringify(existsRefusal(path))
    const reason = WRITE_REASONS.has(err?.reason) ? err.reason : 'write-failed'
    return JSON.stringify({ error: err?.message ?? String(err), reason, path, exitCode: null })
  }
  await populateCache(caps.cacheByDir, caps.exec, caps.log, workdir)
  const validation = await runValidation(caps.exec, workdir, change)
  return JSON.stringify({ path: `${root}/${files[0].relative}`, ...extra, validation })
}

/** `.openspec.yaml` with `skip_specs: true`, set in place or appended. */
async function withSkipSpecs(caps, root) {
  const text = (await readArtifact(caps, root, `${root}/.openspec.yaml`)) ?? ''
  if (/^skip_specs:/m.test(text)) return text.replace(/^skip_specs:.*$/m, 'skip_specs: true').replace(/\n*$/, '\n')
  return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}skip_specs: true\n`
}

/**
 * Renders and writes one spec-driven artifact (`kind`: proposal, spec,
 * design or tasks). Native authorization stays outside error conversion so
 * a host decline keeps its control flow.
 *
 * @param {'proposal'|'spec'|'design'|'tasks'} kind
 * @param {object} args
 * @param {ResolveCtx} resolveCtx
 * @param {Caps} caps
 * @returns {Promise<string>} JSON-stringified result
 */
export async function executeWriteArtifact(kind, args, resolveCtx, caps) {
  const writer = WRITERS[kind]
  const rendered = writer.render(args)
  if (rendered.error) return invalidInput(rendered.error)
  const workdir = resolveWorkdir(args, resolveCtx)
  const relative = writer.file(args)
  let plan
  try {
    const found = await lookupChange(caps, workdir, args.change)
    if (found.response) return JSON.stringify(found.response)
    const target = `${found.root}/${relative}`
    const exists = await caps.pathExists(target)
    if (exists && args.overwrite !== true) return JSON.stringify(existsRefusal(target))
    const files = [{ relative, content: rendered.content, overwrite: args.overwrite === true }]
    if (kind === 'proposal' && args.skipSpecs === true) {
      files.push({ relative: '.openspec.yaml', content: await withSkipSpecs(caps, found.root), overwrite: true })
    }
    plan = { root: found.root, within: found.within, bound: found.bound, files }
  } catch (err) {
    caps.log('error', `${writer.tool} failed`, err)
    return JSON.stringify({ error: err?.message ?? String(err), ...(err?.reason && { reason: err.reason }), exitCode: null })
  }
  const refusal = await authorizeWrite(caps, resolveCtx, {
    tool: writer.tool, workdir, root: plan.root, relatives: plan.files.map(f => f.relative), overwrite: args.overwrite === true,
  })
  if (refusal) return JSON.stringify(refusal)
  const extra = plan.files.length > 1 ? { extraPaths: plan.files.slice(1).map(f => `${plan.root}/${f.relative}`) } : {}
  return commitWrite(caps, workdir, args.change, plan, plan.files, extra)
}

/**
 * Ticks or unticks numbered tasks in `tasks.md`, all or nothing.
 *
 * @param {{ change: string, tasks: string[], done?: boolean, workdir?: string }} args
 * @param {ResolveCtx} resolveCtx
 * @param {Caps} caps
 * @returns {Promise<string>} JSON-stringified result
 */
export async function executeCompleteTasks(args, resolveCtx, caps) {
  if (!Array.isArray(args.tasks) || args.tasks.length === 0 || !args.tasks.every(t => typeof t === 'string' && t.trim() !== '')) {
    return invalidInput('tasks needs at least one task number such as "1.1"')
  }
  const workdir = resolveWorkdir(args, resolveCtx)
  const done = args.done !== false
  let plan
  try {
    const found = await lookupChange(caps, workdir, args.change)
    if (found.response) return JSON.stringify(found.response)
    const path = `${found.root}/tasks.md`
    const text = await readArtifact(caps, found.root, path)
    if (text === null) {
      return JSON.stringify({ error: 'tasks.md does not exist', reason: 'not-found', path, exitCode: null })
    }
    const toggled = toggleTasks(text, args.tasks, done)
    if (toggled.error) return JSON.stringify({ error: toggled.error, reason: toggled.reason, exitCode: null })
    if (toggled.changed.length === 0) {
      const validation = await runValidation(caps.exec, workdir, args.change)
      return JSON.stringify({ path, changed: [], unchanged: toggled.unchanged, validation })
    }
    plan = { root: found.root, within: found.within, bound: found.bound, path, text, toggled }
  } catch (err) {
    caps.log('error', 'openspec_complete_tasks failed', err)
    return JSON.stringify({ error: err?.message ?? String(err), ...(err?.reason && { reason: err.reason }), exitCode: null })
  }
  const refusal = await authorizeWrite(caps, resolveCtx, {
    tool: 'openspec_complete_tasks', workdir, root: plan.root, relatives: ['tasks.md'], overwrite: true,
  })
  if (refusal) return JSON.stringify(refusal)
  // Authorization may have waited on a person: refuse rather than overwrite an edit made meanwhile.
  try {
    if ((await readArtifact(caps, plan.root, plan.path)) !== plan.text) {
      return JSON.stringify({ error: 'tasks.md changed while waiting for authorization; call again', reason: 'conflict', path: plan.path, exitCode: null })
    }
  } catch (err) {
    return JSON.stringify({ error: err?.message ?? String(err), exitCode: null })
  }
  const { toggled } = plan
  return commitWrite(caps, workdir, args.change, plan, [{ relative: 'tasks.md', content: toggled.text, overwrite: true }],
    { changed: toggled.changed, unchanged: toggled.unchanged })
}

/** Every tool's executor, by tool name: `(args, resolveCtx, caps) => Promise<string>`. */
export const TOOL_EXECUTORS = {
  openspec_cli: executeOpenspecCli,
  openspec_status: executeOpenspecStatus,
  openspec_instructions: executeOpenspecInstructions,
  openspec_write_proposal: (args, ctx, caps) => executeWriteArtifact('proposal', args, ctx, caps),
  openspec_write_spec: (args, ctx, caps) => executeWriteArtifact('spec', args, ctx, caps),
  openspec_write_design: (args, ctx, caps) => executeWriteArtifact('design', args, ctx, caps),
  openspec_write_tasks: (args, ctx, caps) => executeWriteArtifact('tasks', args, ctx, caps),
  openspec_complete_tasks: executeCompleteTasks,
}

// ---------------------------------------------------------------------------
// Tool argument schemas (design.md: V2 tools are always JSON Schema)
// ---------------------------------------------------------------------------

// JSON Schema building blocks for the write tools.
const str = (description) => ({ type: 'string', description })
const bool = (description) => ({ type: 'boolean', description })
const obj = (properties, required) => ({ type: 'object', properties, required })
const list = (description, items, minItems) => ({ type: 'array', items, description, ...(minItems && { minItems }) })
const strings = (description, minItems) => list(description, { type: 'string' }, minItems)
const lines = (description) => ({ anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }], description })
const capabilities = (description) =>
  list(description, obj({ name: str('Capability name'), description: str('What it covers') }, ['name', 'description']))
const requirements = (description) => list(description, obj({
  name: str('Requirement name'),
  text: str('Requirement statement; must contain SHALL or MUST'),
  scenarios: list('At least one scenario', obj({
    name: str('Scenario name'),
    when: lines('WHEN condition (a string, or a list: the first is WHEN, the rest AND)'),
    then: lines('THEN outcome (a string, or a list: the first is THEN, the rest AND)'),
  }, ['name', 'when', 'then']), 1),
}, ['name', 'text', 'scenarios']))
const writeSchema = (properties, required) => ({
  type: 'object',
  properties: {
    change: str('The change name'),
    ...properties,
    overwrite: bool('Replace the file if it already exists (default false: an existing file is refused)'),
    workdir: str('Working directory for openspec'),
  },
  required: ['change', ...required],
})

export const TOOL_SCHEMAS = {
  openspec_cli: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description: 'Full openspec subcommand and flags, e.g. "list --json" or "new change my-feature"; quotes group arguments',
      },
      workdir: {
        type: 'string',
        description: 'Working directory for openspec; defaults to session worktree or directory',
      },
      timeout: {
        type: 'integer',
        minimum: MIN_TIMEOUT_MS,
        maximum: MAX_TIMEOUT_MS,
        description: `Kill the command after this many milliseconds (default ${DEFAULT_TIMEOUT_MS})`,
      },
    },
    required: ['command'],
  },
  openspec_status: {
    type: 'object',
    properties: {
      change: { type: 'string', description: 'The change name (e.g. "my-feature")' },
      workdir: { type: 'string', description: 'Working directory for openspec' },
    },
    required: ['change'],
  },
  openspec_instructions: {
    type: 'object',
    properties: {
      artifact: {
        type: 'string',
        description: 'Artifact id of the change\'s schema (e.g. "proposal", "specs", "design", "tasks")',
      },
      change: { type: 'string', description: 'The change name' },
      workdir: { type: 'string', description: 'Working directory for openspec' },
    },
    required: ['artifact', 'change'],
  },
  openspec_write_proposal: writeSchema({
    why: str('Why the change is needed: the problem or opportunity (1-2 sentences)'),
    changes: strings('What changes, one item per bullet; mark breaking changes with **BREAKING**', 1),
    newCapabilities: capabilities('Capabilities introduced; each gets a specs/<name>/spec.md'),
    modifiedCapabilities: capabilities('Existing capabilities whose requirements change (exact name under openspec/specs/)'),
    impact: str('Affected code, APIs, dependencies, systems'),
    productIntent: str('Optional product brief: actors, job to be done, must-keep capabilities, trust model'),
    skipSpecs: bool('Set skip_specs: true in .openspec.yaml for a change with no spec deltas (pure refactor, tooling, docs)'),
  }, ['why', 'changes', 'impact']),
  openspec_write_spec: writeSchema({
    capability: str('Capability name: a single kebab-case segment such as "user-auth"; the file is specs/<capability>/spec.md'),
    purpose: str('One or two sentences (50+ characters) on what a NEW capability is for; omit for an existing capability'),
    added: requirements('New requirements'),
    modified: requirements('Changed requirements: give the full new text and EVERY scenario of the existing requirement'),
    removed: list('Removed requirements', obj({ name: str('Requirement name'), reason: str('Why it is removed') }, ['name', 'reason'])),
    renamed: list('Renamed requirements', obj({ from: str('Old requirement name'), to: str('New requirement name') }, ['from', 'to'])),
  }, ['capability']),
  openspec_write_design: writeSchema({
    context: str('Current state and constraints that shape the approach'),
    goals: lines('Goals: a non-empty list, or one "none: <reason>" string'),
    nonGoals: lines('Non-goals: a non-empty list, or one "none: <reason>" string'),
    decisions: list('Key decisions', obj({
      title: str('Decision title'), rationale: str('Why this was chosen'), alternatives: str('Alternatives considered and why rejected'),
    }, ['title', 'rationale'])),
    risks: strings('Risks and trade-offs'),
  }, ['context', 'goals', 'nonGoals']),
  openspec_write_tasks: writeSchema({
    groups: list('Task groups; groups and tasks are numbered by the tool (1.1, 1.2, 2.1, ...)', obj({
      title: str('Group title'), tasks: strings('Task descriptions', 1),
    }, ['title', 'tasks']), 1),
  }, ['groups']),
  openspec_complete_tasks: {
    type: 'object',
    properties: {
      change: str('The change name'),
      tasks: strings('Task numbers to update, e.g. ["1.1", "2.3"]; all must exist or nothing is written', 1),
      done: bool('true (default) ticks the tasks, false unticks them'),
      workdir: str('Working directory for openspec'),
    },
    required: ['change', 'tasks'],
  },
}

const WRITE_COMMON =
  'Returns { path, validation: { valid, issues } | null } (the artifact is written even when validation fails) and refuses ' +
  'an existing file unless overwrite is true ({ cancelled: true, reason: "exists" }). Writes stay inside the change ' +
  'directory. Only the spec-driven schema is supported (reason unsupported-schema). Bad input returns reason ' +
  'invalid-input naming the field. V2 authorizes every write natively (action openspec.write-artifact); V1 asks for ' +
  'confirmation only when replacing a file.'

export const TOOL_DESCRIPTIONS = {
  openspec_cli:
    'Run any openspec subcommand. Provide the full subcommand and flags as a single string ' +
    '(e.g. "list --json", "new change my-change", "validate my-change", "archive my-change --yes"). ' +
    'Single/double quotes and backslashes group arguments; no shell expansion, pipes or redirects. ' +
    'Commands run non-interactively with stdin closed and are killed after `timeout` ms (default 120000). ' +
    'Returns { data, stderr, exitCode } when stdout is JSON (already parsed), else { stdout, stderr, exitCode }; ' +
    'a non-zero exitCode is a normal result, inspect stderr. ' +
    'Failures return { error, reason, exitCode: null } (parse-error, invalid-timeout, spawn-failed) or ' +
    '{ timedOut: true, reason: "timeout" }. Refused without running ({ cancelled: true, reason, hint }): ' +
    'config edit, workset open (interactive), completion install|uninstall, feedback (outside the project). ' +
    'V1 asks before destructive verbs. V2 accepts audited OpenSpec 1.14.1 forms only; unaudited forms ' +
    'return reason "unaudited-command". V2 mutations await native operation-specific permission assertions ' +
    '(allow may proceed without prompting; ask waits; denial/rejection propagates before spawning). ' +
    'Missing permission.assert or session identity refuses mutations with reason "permission-unavailable". ' +
    'V2 requires separate option/value tokens; --flag=value, -- terminators and short-flag bundles are refused.',
  openspec_status:
    'Get the status of a change in one call. Returns { change, schema, isPlanningComplete, ' +
    'artifacts: [{ id, status (ready|blocked|done), requires, missingDeps, outputPath }], applyRequires, ' +
    'nextSteps, apply: { state, progress: { total, complete, remaining }, tasks: [{ id, description, done }] } | null, ' +
    'validation: { valid, issues: [{ level, path, message }] } | null }. Artifacts follow the change\'s schema; ' +
    'outputPath is absolute (the specs/ directory for specs). Read-only.',
  openspec_instructions:
    'Get authoring guidance for one artifact of the change\'s schema. Returns { change, artifact, schema, ' +
    'template, instruction, outputPath, existingOutputPaths, unlocks, dependencies: [{ id, path, content, ' +
    'truncated }] }. outputPath is the absolute path to write (the specs/ directory for specs: write ' +
    'specs/<capability>/spec.md inside it); dependencies carry the text of the artifacts this one builds on ' +
    '(capped at 20000 characters each). For task progress use openspec_status.',
  openspec_write_proposal:
    'Write proposal.md of a spec-driven change from structured input; the tool owns the markup. ' + WRITE_COMMON,
  openspec_write_spec:
    'Write specs/<capability>/spec.md (a delta spec) of a spec-driven change from structured requirements ' +
    '(added, modified, removed, renamed) with WHEN/THEN scenarios. Requirement text must contain SHALL or MUST; ' +
    'a modified requirement needs its full text and every scenario. ' + WRITE_COMMON,
  openspec_write_design:
    'Write design.md of a spec-driven change from structured input (context, goals, nonGoals, decisions, risks). ' +
    'goals and nonGoals are required: each is a non-empty list, or one "none: <reason>" string. The rendered file is capped at ' +
    `${DESIGN_WORD_CAP} words (whitespace-separated tokens); a longer design is rejected with invalid-input and nothing is written. ` +
    WRITE_COMMON,
  openspec_write_tasks:
    'Write tasks.md of a spec-driven change from task groups; the tool numbers groups and tasks (1.1, 1.2, 2.1, ...) ' +
    'and renders unchecked checkboxes. ' + WRITE_COMMON,
  openspec_complete_tasks:
    'Tick (or untick with done: false) tasks of a spec-driven change by number, e.g. ["1.1", "2.3"]; only the checkbox of ' +
    'those lines in tasks.md changes. All numbers must match exactly one task or nothing is written ' +
    '(reason unknown-task or ambiguous-task). Returns { path, changed, unchanged, validation }. ' +
    'V2 authorizes the write natively; V1 asks for confirmation.',
}
