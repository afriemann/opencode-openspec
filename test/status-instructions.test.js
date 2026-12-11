// spec: openspec/specs/tools/spec.md
// Scenarios of the requirements "openspec_status returns structured change status"
// and "openspec_instructions returns authoring guidance for any artifact".

import { jest } from '@jest/globals'
import { executeOpenspecStatus, executeOpenspecInstructions } from '../src/core.js'
import { createMockExec } from './support/mock-exec.js'

const ROOT = '/project/openspec/changes/c'
const resolveCtx = { defaultDir: '/project' }

const STATUS = {
  changeName: 'c',
  schemaName: 'spec-driven',
  changeRoot: ROOT,
  artifactPaths: {
    proposal: { resolvedOutputPath: `${ROOT}/proposal.md`, existingOutputPaths: [`${ROOT}/proposal.md`] },
    specs: {
      resolvedOutputPath: `${ROOT}/specs/**/*.md`,
      existingOutputPaths: [`${ROOT}/specs/a/spec.md`, `${ROOT}/specs/b/spec.md`],
    },
    design: { resolvedOutputPath: `${ROOT}/design.md`, existingOutputPaths: [] },
    tasks: { resolvedOutputPath: `${ROOT}/tasks.md`, existingOutputPaths: [] },
  },
  isPlanningComplete: false,
  isComplete: false,
  applyRequires: ['tasks'],
  nextSteps: ['Run openspec instructions design --change "c" --json before writing that artifact.'],
  artifacts: [
    { id: 'proposal', outputPath: 'proposal.md', status: 'done', requires: [] },
    { id: 'specs', outputPath: 'specs/**/*.md', status: 'done', requires: ['proposal'] },
    { id: 'design', outputPath: 'design.md', status: 'ready', requires: ['proposal'] },
    { id: 'tasks', outputPath: 'tasks.md', status: 'blocked', requires: ['specs', 'design'], missingDeps: ['design'] },
  ],
}
const APPLY = {
  state: 'ready',
  progress: { total: 2, complete: 1, remaining: 1 },
  tasks: [
    { id: '1', description: 'one', done: true },
    { id: '2', description: 'two', done: false },
  ],
  instruction: 'noise',
}
const VALIDATE = {
  items: [{ id: 'c', type: 'change', valid: false, durationMs: 3, issues: [{ level: 'ERROR', path: 'file', message: 'bad', line: 4 }] }],
}

const json = (value, exitCode = 0) => ({ stdout: JSON.stringify(value), stderr: '', exitCode })

function cliFor(overrides = {}) {
  return (argv) => {
    const key = argv[0] === 'instructions' && argv[1] === 'apply' ? 'apply' : argv[0]
    if (key in overrides) return overrides[key]
    if (key === 'status') return json(STATUS)
    if (key === 'apply') return json(APPLY)
    if (key === 'validate') return json(VALIDATE, 1)
    return { stdout: '', stderr: 'unexpected', exitCode: 1 }
  }
}

const caps = (exec, extra = {}) => ({ exec, log: jest.fn(), confirm: null, cacheByDir: new Map(), ...extra })
const status = async (exec, args = { change: 'c' }) => JSON.parse(await executeOpenspecStatus(args, resolveCtx, caps(exec)))

describe('openspec_status', () => {
  it('lists the schema artifacts in the CLI order with absolute output paths', async () => {
    const result = await status(createMockExec(cliFor()))
    expect(result).toMatchObject({ change: 'c', schema: 'spec-driven', isPlanningComplete: false })
    expect(result.artifacts).toEqual([
      { id: 'proposal', status: 'done', requires: [], missingDeps: [], outputPath: `${ROOT}/proposal.md` },
      { id: 'specs', status: 'done', requires: ['proposal'], missingDeps: [], outputPath: `${ROOT}/specs` },
      { id: 'design', status: 'ready', requires: ['proposal'], missingDeps: [], outputPath: `${ROOT}/design.md` },
      { id: 'tasks', status: 'blocked', requires: ['specs', 'design'], missingDeps: ['design'], outputPath: `${ROOT}/tasks.md` },
    ])
  })

  it('surfaces applyRequires and nextSteps and drops order, raw and isComplete', async () => {
    const result = await status(createMockExec(cliFor()))
    expect(result.applyRequires).toEqual(['tasks'])
    expect(result.nextSteps).toEqual(STATUS.nextSteps)
    for (const key of ['order', 'raw', 'isComplete']) expect(result).not.toHaveProperty(key)
  })

  it('includes task progress from the apply instructions', async () => {
    const result = await status(createMockExec(cliFor()))
    expect(result.apply).toEqual({ state: 'ready', progress: APPLY.progress, tasks: APPLY.tasks })
  })

  it('validates the change by name, not a same-named spec', async () => {
    const exec = createMockExec(cliFor())
    await status(exec)
    expect(exec.records.find((r) => r.argv[0] === 'validate').argv).toEqual(['validate', 'c', '--type', 'change', '--json'])
  })

  it('includes validation issues without turning them into an error', async () => {
    const result = await status(createMockExec(cliFor()))
    expect(result.validation).toEqual({ valid: false, issues: [{ level: 'ERROR', path: 'file', message: 'bad' }] })
    expect(result).not.toHaveProperty('error')
  })

  it.each([
    ['apply', (argv) => argv[1] === 'apply' && { stdout: '', stderr: 'x', exitCode: 1 }],
    ['validation', (argv) => argv[0] === 'validate' && { timedOut: true, exitCode: null }],
  ])('returns null %s when its CLI call fails', async (field, failing) => {
    const result = await status(createMockExec((argv) => failing(argv) || cliFor()(argv)))
    expect(result[field]).toBeNull()
    expect(result.artifacts).toHaveLength(4)
  })

  it('returns the CLI error when the status call exits non-zero', async () => {
    const result = await status(createMockExec(cliFor({ status: { stdout: '', stderr: 'unknown change', exitCode: 1 } })))
    expect(result).toEqual({ error: 'unknown change', exitCode: 1 })
  })
})

const INSTR = (id, extra = {}) => ({
  changeName: 'c',
  artifactId: id,
  schemaName: 'spec-driven',
  changeDir: ROOT,
  outputPath: id === 'specs' ? 'specs/**/*.md' : `${id}.md`,
  resolvedOutputPath: id === 'specs' ? `${ROOT}/specs/**/*.md` : `${ROOT}/${id}.md`,
  existingOutputPaths: [],
  template: 'T',
  instruction: 'I',
  unlocks: [],
  dependencies: [],
  ...extra,
})

function instructionsFor(artifact, instr, files = {}, readFile) {
  const exec = createMockExec((argv) => (argv[0] === 'instructions' ? json(instr) : cliFor()(argv)))
  const read = readFile ?? (async (_root, p) => {
    if (!(p in files)) throw new Error('ENOENT')
    return files[p]
  })
  return {
    exec,
    run: async () => JSON.parse(await executeOpenspecInstructions({ artifact, change: 'c' }, resolveCtx, caps(exec, { readFile: read }))),
  }
}

describe('openspec_instructions', () => {
  it('returns guidance with an absolute output path', async () => {
    const { run } = instructionsFor('design', INSTR('design', { unlocks: ['tasks'] }))
    expect(await run()).toEqual({
      change: 'c',
      artifact: 'design',
      schema: 'spec-driven',
      template: 'T',
      instruction: 'I',
      outputPath: `${ROOT}/design.md`,
      existingOutputPaths: [],
      unlocks: ['tasks'],
      dependencies: [],
    })
  })

  it('returns the specs directory as output path, not a glob', async () => {
    const { run } = instructionsFor('specs', INSTR('specs'))
    expect((await run()).outputPath).toBe(`${ROOT}/specs`)
  })

  it('returns dependency content, joining multiple files with a file marker', async () => {
    const deps = [
      { id: 'specs', done: true, path: 'specs/**/*.md' },
      { id: 'design', done: false, path: 'design.md' },
      { id: 'proposal', done: true, path: 'proposal.md' },
    ]
    const { run } = instructionsFor('tasks', INSTR('tasks', { dependencies: deps }), {
      [`${ROOT}/specs/a/spec.md`]: 'A',
      [`${ROOT}/specs/b/spec.md`]: 'B',
      [`${ROOT}/proposal.md`]: 'P',
    })
    const result = await run()
    expect(result.dependencies).toEqual([
      { id: 'specs', path: 'specs/**/*.md', content: '<!-- file: specs/a/spec.md -->\nA\n<!-- file: specs/b/spec.md -->\nB', truncated: false },
      { id: 'design', path: 'design.md', content: '', truncated: false },
      { id: 'proposal', path: 'proposal.md', content: 'P', truncated: false },
    ])
  })

  it('marks the file of a glob dependency even when only one file exists', async () => {
    const deps = [{ id: 'specs', done: true, path: 'specs/**/*.md' }]
    const instr = INSTR('tasks', { dependencies: deps })
    const exec = createMockExec((argv) => {
      if (argv[0] === 'instructions') return json(instr)
      const one = { ...STATUS, artifactPaths: { specs: { existingOutputPaths: [`${ROOT}/specs/a/spec.md`] } } }
      return argv[0] === 'status' ? json(one) : cliFor()(argv)
    })
    const result = JSON.parse(await executeOpenspecInstructions({ artifact: 'tasks', change: 'c' }, resolveCtx,
      caps(exec, { readFile: async () => 'A' })))
    expect(result.dependencies[0].content).toBe('<!-- file: specs/a/spec.md -->\nA')
  })

  it('caps dependency content at 20000 characters and flags truncation', async () => {
    const deps = [{ id: 'proposal', done: true, path: 'proposal.md' }]
    const { run } = instructionsFor('design', INSTR('design', { dependencies: deps }), {
      [`${ROOT}/proposal.md`]: 'x'.repeat(20001),
    })
    const [dep] = (await run()).dependencies
    expect(dep.content).toHaveLength(20000)
    expect(dep.truncated).toBe(true)
  })

  it('degrades one dependency without a path instead of failing the call', async () => {
    const { run } = instructionsFor('design', INSTR('design', { dependencies: [{ id: 'proposal', done: true }] }), {})
    expect((await run()).dependencies).toEqual([{ id: 'proposal', content: '', truncated: false }])
  })

  it('treats an unreadable dependency file as empty content', async () => {
    const deps = [{ id: 'proposal', done: true, path: 'proposal.md' }]
    const { run } = instructionsFor('design', INSTR('design', { dependencies: deps }), {})
    expect((await run()).dependencies[0]).toMatchObject({ content: '', truncated: false })
  })

  it.each([
    ['an absolute path elsewhere', '/etc/passwd'],
    ['a sibling directory sharing the prefix', `${ROOT}-evil/proposal.md`],
    ['a parent-directory segment', `${ROOT}/../other/proposal.md`],
  ])('never reads %s', async (_name, outside) => {
    const deps = [{ id: 'proposal', done: true, path: 'proposal.md' }]
    const readFile = jest.fn().mockResolvedValue('secret')
    const exec = createMockExec((argv) => {
      if (argv[0] === 'instructions') return json(INSTR('design', { dependencies: deps }))
      const bad = { ...STATUS, artifactPaths: { proposal: { existingOutputPaths: [outside] } } }
      return argv[0] === 'status' ? json(bad) : cliFor()(argv)
    })
    const result = JSON.parse(await executeOpenspecInstructions({ artifact: 'design', change: 'c' }, resolveCtx, caps(exec, { readFile })))
    expect(readFile).not.toHaveBeenCalled()
    expect(result.dependencies[0].content).toBe('')
  })

  it('passes the CLI error for an unknown artifact', async () => {
    const exec = createMockExec({ stdout: '', stderr: "Artifact 'bogus' not found", exitCode: 1 })
    const result = JSON.parse(await executeOpenspecInstructions({ artifact: 'bogus', change: 'c' }, resolveCtx, caps(exec)))
    expect(result).toEqual({ error: "Artifact 'bogus' not found", exitCode: 1 })
  })

  it('refuses apply without running the CLI', async () => {
    const exec = createMockExec(cliFor())
    const result = JSON.parse(await executeOpenspecInstructions({ artifact: 'apply', change: 'c' }, resolveCtx, caps(exec)))
    expect(result).toMatchObject({ reason: 'unsupported-artifact' })
    expect(result.error).toMatch(/openspec_status/)
    expect(exec.records).toHaveLength(0)
  })
})
