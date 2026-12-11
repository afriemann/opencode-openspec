// Runtime-agnostic CLI execution, injection cache and prompt composition.
// Adapters inject host execution, logging and authorization capabilities;
// neither plugin SDK is imported here.

import { parseCommand, classifyCommand, isDestructive } from './lib/helpers.js'
import { createPermissionIntent, permissionUnavailable } from './lib/permissions.js'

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
  'This project uses OpenSpec: use the `openspec_cli`, `openspec_status` and `openspec_instructions` tools (see their descriptions) instead of the `openspec` CLI.'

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
    const [result, apply, report] = await Promise.all([
      runOpenspec(caps.exec, workdir, ['status', '--change', args.change, '--json']),
      runJson(caps.exec, workdir, ['instructions', 'apply', '--change', args.change, '--json'], INTERNAL_TIMEOUT_MS),
      runJson(caps.exec, workdir, ['validate', args.change, '--type', 'change', '--json'], INTERNAL_TIMEOUT_MS, { anyExit: true }),
    ])
    if (result.timedOut) return JSON.stringify(timeoutResult(result, INTERNAL_TIMEOUT_MS))
    if (result.exitCode !== 0) return JSON.stringify(failure(result))
    let raw
    try {
      raw = JSON.parse(result.stdout)
    } catch (err) {
      return JSON.stringify({ error: `Failed to parse openspec output: ${err?.message}`, exitCode: null })
    }
    const item = report?.items?.[0]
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
      validation: item
        ? { valid: item.valid, issues: (item.issues ?? []).map(i => ({ level: i.level, path: i.path, message: i.message })) }
        : null,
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
// Tool argument schemas (design.md: V2 tools are always JSON Schema)
// ---------------------------------------------------------------------------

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
}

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
}
