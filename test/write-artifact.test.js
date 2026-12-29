// spec: openspec/specs/artifact-writing/spec.md
// Scenarios of the requirements on write results, schema support, overwrite, confinement,
// authorization, and the five tools' rendering and task ticking.

import { jest } from '@jest/globals'
import { executeWriteArtifact, executeCompleteTasks } from '../src/core.js'
import { createMockExec } from './support/mock-exec.js'

const ROOT = '/project/openspec/changes/c'
const PROJECT = '/project'
const CHANGES = '/project/openspec/changes'
const STATUS = { changeName: 'c', schemaName: 'spec-driven', changeRoot: ROOT, planningHome: { changesDir: CHANGES, root: PROJECT } }
const resolveCtx = { defaultDir: '/project', sessionID: 'ses_1' }
const json = (value, exitCode = 0) => ({ stdout: JSON.stringify(value), stderr: '', exitCode })
const VALIDATE = { items: [{ id: 'c', valid: false, issues: [{ level: 'ERROR', path: 'specs', message: 'missing', line: 1 }] }] }

function cli(overrides = {}) {
  return (argv) => {
    const key = argv[0]
    if (key in overrides) return overrides[key]
    if (key === 'status') return json(STATUS)
    if (key === 'validate') return json(VALIDATE, 1)
    if (key === 'list') return json({ changes: [] })
    return { stdout: '', stderr: 'unexpected', exitCode: 1 }
  }
}

function makeCaps(runtime, { overrides, exists = false, files = {}, ...extra } = {}) {
  const exec = createMockExec(cli(overrides))
  const caps = {
    exec, runtime, log: jest.fn(), cacheByDir: new Map(),
    pathExists: jest.fn(async () => exists),
    writeFile: jest.fn(async () => {}),
    readFile: jest.fn(async (_root, file) => {
      if (!(file in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return files[file]
    }),
    ...(runtime === 'v2' ? { authorize: jest.fn(async () => undefined) } : { confirm: jest.fn(async () => {}) }),
    ...extra,
  }
  return { exec, caps }
}

const DESIGN = { change: 'c', context: 'Ctx.', goals: ['G'], nonGoals: ['N'], decisions: [{ title: 'D', rationale: 'R' }] }
const write = async (kind, args, caps) => JSON.parse(await executeWriteArtifact(kind, args, resolveCtx, caps))

describe.each(['v1', 'v2'])('executeWriteArtifact (%s)', (runtime) => {
  it('writes the rendering inside the change directory and returns path and validation', async () => {
    const { exec, caps } = makeCaps(runtime)
    const result = await write('design', DESIGN, caps)
    expect(caps.writeFile).toHaveBeenCalledWith(ROOT, `${ROOT}/design.md`, expect.stringContaining('# Design'), { overwrite: false, within: CHANGES, bound: PROJECT })
    expect(result).toEqual({
      path: `${ROOT}/design.md`,
      validation: { valid: false, issues: [{ level: 'ERROR', path: 'specs', message: 'missing' }] },
    })
    expect(exec.calls).toContain('openspec validate c --type change --json')
  })

  it.each([
    ['proposal', { change: 'c', why: 'w', changes: ['x'], impact: 'i' }, 'proposal.md'],
    ['tasks', { change: 'c', groups: [{ title: 'A', tasks: ['a'] }] }, 'tasks.md'],
    ['spec', { change: 'c', capability: 'my-cap', added: [{ name: 'R', text: 'It SHALL.', scenarios: [{ name: 's', when: 'w', then: 't' }] }] }, 'specs/my-cap/spec.md'],
  ])('writes the %s to its fixed path', async (kind, args, relative) => {
    const { caps } = makeCaps(runtime)
    expect((await write(kind, args, caps)).path).toBe(`${ROOT}/${relative}`)
  })

  it('returns the error of a failing status call and writes nothing', async () => {
    const { caps } = makeCaps(runtime, { overrides: { status: { stderr: 'Change not found', exitCode: 1 } } })
    expect(await write('design', DESIGN, caps)).toEqual({ error: 'Change not found', exitCode: 1 })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('refuses a change that does not use the spec-driven schema', async () => {
    const { caps } = makeCaps(runtime, { overrides: { status: json({ ...STATUS, schemaName: 'other' }) } })
    expect(await write('design', DESIGN, caps)).toMatchObject({ reason: 'unsupported-schema', schema: 'other', exitCode: null })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('rejects invalid input before running anything', async () => {
    const { exec, caps } = makeCaps(runtime)
    expect(await write('design', { change: 'c', decisions: [] }, caps)).toMatchObject({ reason: 'invalid-input', exitCode: null })
    expect(exec.calls).toEqual([])
  })

  it('Non-goals missing', async () => {
    const { caps } = makeCaps(runtime)
    const { nonGoals, ...withoutNonGoals } = DESIGN
    expect(await write('design', withoutNonGoals, caps)).toMatchObject({ reason: 'invalid-input', error: expect.stringContaining('nonGoals') })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('Design over the word cap rejected', async () => {
    const { caps } = makeCaps(runtime)
    const context = Array.from({ length: 900 }, () => 'w').join(' ')
    expect(await write('design', { ...DESIGN, context }, caps)).toMatchObject({ reason: 'invalid-input', error: expect.stringMatching(/^design\.md is \d+ words; cap is 800$/) })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it.each(['../x', 'a/b', '/etc/passwd'])('rejects capability %p', async (capability) => {
    const { exec, caps } = makeCaps(runtime)
    const added = [{ name: 'R', text: 'It SHALL.', scenarios: [{ name: 's', when: 'w', then: 't' }] }]
    expect(await write('spec', { change: 'c', capability, added }, caps)).toMatchObject({ reason: 'invalid-input' })
    expect(exec.calls).toEqual([])
  })

  it('refuses an existing file without overwrite, before any authorization', async () => {
    const { caps } = makeCaps(runtime, { exists: true })
    expect(await write('design', DESIGN, caps)).toEqual({
      cancelled: true, reason: 'exists', path: `${ROOT}/design.md`, hint: 'Pass overwrite: true to replace it',
    })
    expect(caps.writeFile).not.toHaveBeenCalled()
    expect((caps.authorize ?? caps.confirm)).not.toHaveBeenCalled()
  })

  it('replaces an existing file with overwrite', async () => {
    const { caps } = makeCaps(runtime, { exists: true })
    await write('design', { ...DESIGN, overwrite: true }, caps)
    expect(caps.writeFile).toHaveBeenCalledWith(ROOT, `${ROOT}/design.md`, expect.any(String), { overwrite: true, within: CHANGES, bound: PROJECT })
  })

  it.each([['outside-change'], ['not-regular-file'], ['exists']])('maps a %s refusal of the writer', async (reason) => {
    const { caps } = makeCaps(runtime, { writeFile: jest.fn(async () => { throw Object.assign(new Error('nope'), { reason }) }) })
    expect(await write('design', DESIGN, caps)).toMatchObject({ reason: reason === 'exists' ? 'exists' : reason })
  })

  it('reports an unexpected write failure as write-failed', async () => {
    const { caps } = makeCaps(runtime, { writeFile: jest.fn(async () => { throw new Error('disk full') }) })
    expect(await write('design', DESIGN, caps)).toMatchObject({ error: 'disk full', reason: 'write-failed', exitCode: null })
  })

  it('yields null validation when validate fails', async () => {
    const { caps } = makeCaps(runtime, { overrides: { validate: { stderr: 'boom', exitCode: 2 } } })
    expect((await write('design', DESIGN, caps)).validation).toBeNull()
  })

  it('repopulates the injection cache after a write', async () => {
    const { exec, caps } = makeCaps(runtime)
    await write('design', DESIGN, caps)
    expect(exec.calls).toContain('openspec list --json')
    expect(caps.cacheByDir.get('/project')).toMatchObject({ present: true })
  })

  it('sets skip_specs in .openspec.yaml for a proposal with skipSpecs', async () => {
    const yaml = `${ROOT}/.openspec.yaml`
    const { caps } = makeCaps(runtime, { files: { [yaml]: 'schema: spec-driven\ncreated: 2026-01-01\n' } })
    const result = await write('proposal', { change: 'c', why: 'w', changes: ['x'], impact: 'i', skipSpecs: true }, caps)
    expect(caps.writeFile).toHaveBeenCalledWith(ROOT, yaml, 'schema: spec-driven\ncreated: 2026-01-01\nskip_specs: true\n', { overwrite: true, within: CHANGES, bound: PROJECT })
    expect(result.extraPaths).toEqual([yaml])
  })

  it('writes .openspec.yaml before proposal.md so a failure leaves nothing that blocks a retry', async () => {
    const { caps } = makeCaps(runtime, { files: { [`${ROOT}/.openspec.yaml`]: 'schema: spec-driven\n' } })
    const order = []
    caps.writeFile.mockImplementation(async (_root, file) => { order.push(file) })
    const result = await write('proposal', { change: 'c', why: 'w', changes: ['x'], impact: 'i', skipSpecs: true }, caps)
    expect(order).toEqual([`${ROOT}/.openspec.yaml`, `${ROOT}/proposal.md`])
    expect(result.path).toBe(`${ROOT}/proposal.md`)
  })

  it('names the file that failed to write', async () => {
    const { caps } = makeCaps(runtime, { files: { [`${ROOT}/.openspec.yaml`]: 'schema: spec-driven\n' } })
    caps.writeFile.mockRejectedValue(new Error('disk full'))
    const result = await write('proposal', { change: 'c', why: 'w', changes: ['x'], impact: 'i', skipSpecs: true }, caps)
    expect(result).toMatchObject({ reason: 'write-failed', path: `${ROOT}/.openspec.yaml` })
  })

  it.each([
    ['unreadable', Object.assign(new Error('denied'), { code: 'EACCES' })],
  ])('does not replace an %s .openspec.yaml with a minimal one', async (_name, error) => {
    const { caps } = makeCaps(runtime, { readFile: jest.fn(async () => { throw error }) })
    expect(await write('proposal', { change: 'c', why: 'w', changes: ['x'], impact: 'i', skipSpecs: true }, caps)).toMatchObject({ error: 'denied', exitCode: null })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('refuses an .openspec.yaml over the size cap instead of truncating it', async () => {
    const { caps } = makeCaps(runtime, { readFile: jest.fn(async () => 'x'.repeat(1024 * 1024 + 1)) })
    expect(await write('proposal', { change: 'c', why: 'w', changes: ['x'], impact: 'i', skipSpecs: true }, caps)).toMatchObject({ reason: 'too-large' })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('rewrites an existing skip_specs value', async () => {
    const yaml = `${ROOT}/.openspec.yaml`
    const { caps } = makeCaps(runtime, { files: { [yaml]: 'skip_specs: false\nx: 1' } })
    await write('proposal', { change: 'c', why: 'w', changes: ['x'], impact: 'i', skipSpecs: true }, caps)
    expect(caps.writeFile).toHaveBeenCalledWith(ROOT, yaml, 'skip_specs: true\nx: 1\n', { overwrite: true, within: CHANGES, bound: PROJECT })
  })
})

describe('change directory reported by the CLI', () => {
  it.each([
    ['no changeRoot', { ...STATUS, changeRoot: undefined }],
    ['a relative changeRoot', { ...STATUS, changeRoot: 'openspec/changes/c' }],
    ['no changesDir', { ...STATUS, planningHome: { root: PROJECT } }],
    ['no planning root', { ...STATUS, planningHome: { changesDir: CHANGES } }],
  ])('refuses %s and writes nothing', async (_name, status) => {
    const { caps } = makeCaps('v2', { overrides: { status: json(status) } })
    expect(await write('design', DESIGN, caps)).toMatchObject({ reason: 'write-failed', exitCode: null })
    expect(caps.writeFile).not.toHaveBeenCalled()
    expect(caps.authorize).not.toHaveBeenCalled()
  })
})

describe('write authorization', () => {
  it('V2 asserts openspec.write-artifact with the change directory and target before writing', async () => {
    const { caps } = makeCaps('v2')
    const order = []
    caps.authorize.mockImplementation(async () => { order.push('authorize') })
    caps.writeFile.mockImplementation(async () => { order.push('write') })
    await write('design', DESIGN, caps)
    expect(order).toEqual(['authorize', 'write'])
    expect(caps.authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'openspec.write-artifact', operation: 'write-artifact', workdir: '/project',
        argv: ['openspec_write_design', 'design.md'], resource: JSON.stringify([ROOT, 'design.md']),
      }),
      resolveCtx,
    )
  })

  it('V2 without an authorization capability is refused and writes nothing', async () => {
    const { caps } = makeCaps('v2', { authorize: undefined })
    expect(await write('design', DESIGN, caps)).toMatchObject({ cancelled: true, reason: 'permission-unavailable' })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('V2 returns a refusal from authorization and writes nothing', async () => {
    const { caps } = makeCaps('v2')
    caps.authorize.mockResolvedValue({ cancelled: true, reason: 'permission-unavailable', error: 'e', hint: 'h' })
    expect(await write('design', DESIGN, caps)).toMatchObject({ reason: 'permission-unavailable' })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('V2 lets a host rejection propagate', async () => {
    const { caps } = makeCaps('v2')
    caps.authorize.mockRejectedValue(new Error('denied'))
    await expect(executeWriteArtifact('design', DESIGN, resolveCtx, caps)).rejects.toThrow('denied')
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('V1 asks only when the call asks to overwrite', async () => {
    const created = makeCaps('v1')
    await write('design', DESIGN, created.caps)
    expect(created.caps.confirm).not.toHaveBeenCalled()
    const replaced = makeCaps('v1', { exists: true })
    await write('design', { ...DESIGN, overwrite: true }, replaced.caps)
    expect(replaced.caps.confirm).toHaveBeenCalledTimes(1)
  })

  it('refuses to write under an unknown runtime', async () => {
    const { caps } = makeCaps('v1', { runtime: undefined })
    expect(await write('design', DESIGN, caps)).toMatchObject({ cancelled: true, reason: 'permission-unavailable' })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('V1 refuses an overwrite when no confirmation capability exists', async () => {
    const { caps } = makeCaps('v1')
    caps.confirm = null
    expect(await write('design', { ...DESIGN, overwrite: true }, caps)).toMatchObject({ reason: 'permission-unavailable' })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('V1 writes nothing when the confirmation is declined', async () => {
    const { caps } = makeCaps('v1', { exists: true })
    caps.confirm.mockRejectedValue(new Error('declined'))
    expect(await write('design', { ...DESIGN, overwrite: true }, caps)).toEqual({ cancelled: true })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })
})

const TASKS = `${ROOT}/tasks.md`
const TASKS_TEXT = '# Tasks\n\n## 1. A\n\n- [ ] 1.1 One\n- [x] 1.2 Two\n'
const complete = async (args, caps) => JSON.parse(await executeCompleteTasks(args, resolveCtx, caps))

describe.each(['v1', 'v2'])('executeCompleteTasks (%s)', (runtime) => {
  it('ticks the numbered tasks in place and reports changed and unchanged', async () => {
    const { caps } = makeCaps(runtime, { files: { [TASKS]: TASKS_TEXT } })
    const result = await complete({ change: 'c', tasks: ['1.1', '1.2'] }, caps)
    expect(caps.writeFile).toHaveBeenCalledWith(ROOT, TASKS, TASKS_TEXT.replace('[ ] 1.1', '[x] 1.1'), { overwrite: true, within: CHANGES, bound: PROJECT })
    expect(result).toMatchObject({ path: TASKS, changed: ['1.1'], unchanged: ['1.2'], validation: { valid: false } })
  })

  it('unticks with done: false', async () => {
    const { caps } = makeCaps(runtime, { files: { [TASKS]: TASKS_TEXT } })
    await complete({ change: 'c', tasks: ['1.2'], done: false }, caps)
    expect(caps.writeFile).toHaveBeenCalledWith(ROOT, TASKS, TASKS_TEXT.replace('[x] 1.2', '[ ] 1.2'), { overwrite: true, within: CHANGES, bound: PROJECT })
  })

  it('rejects the whole call on an unknown number and writes nothing', async () => {
    const { caps } = makeCaps(runtime, { files: { [TASKS]: TASKS_TEXT } })
    expect(await complete({ change: 'c', tasks: ['1.1', '3.1'] }, caps)).toMatchObject({ reason: 'unknown-task', exitCode: null })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('writes and authorizes nothing when every task is already in the target state', async () => {
    const { caps } = makeCaps(runtime, { files: { [TASKS]: TASKS_TEXT } })
    const result = await complete({ change: 'c', tasks: ['1.2'] }, caps)
    expect(result).toMatchObject({ changed: [], unchanged: ['1.2'] })
    expect(caps.writeFile).not.toHaveBeenCalled()
    expect((caps.authorize ?? caps.confirm)).not.toHaveBeenCalled()
  })

  it('refuses a tasks.md over the size cap instead of cutting it', async () => {
    const { caps } = makeCaps(runtime, { readFile: jest.fn(async () => '- [ ] 1.1 x\n'.repeat(100000)) })
    expect(await complete({ change: 'c', tasks: ['1.1'] }, caps)).toMatchObject({ reason: 'too-large', exitCode: null })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('writes nothing when tasks.md changed while waiting for authorization', async () => {
    const reads = [TASKS_TEXT, TASKS_TEXT + '- [ ] 1.3 added meanwhile\n']
    const { caps } = makeCaps(runtime, { readFile: jest.fn(async () => reads.shift()) })
    expect(await complete({ change: 'c', tasks: ['1.1'] }, caps)).toMatchObject({ reason: 'conflict', exitCode: null })
    expect(caps.writeFile).not.toHaveBeenCalled()
  })

  it('reports a missing tasks.md', async () => {
    const { caps } = makeCaps(runtime)
    expect(await complete({ change: 'c', tasks: ['1.1'] }, caps)).toMatchObject({ reason: 'not-found', exitCode: null })
  })

  it.each([[{ change: 'c', tasks: [] }], [{ change: 'c' }], [{ change: 'c', tasks: [1] }]])('rejects %j', async (args) => {
    const { exec, caps } = makeCaps(runtime)
    expect(await complete(args, caps)).toMatchObject({ reason: 'invalid-input' })
    expect(exec.calls).toEqual([])
  })

  it('refuses an unsupported schema', async () => {
    const { caps } = makeCaps(runtime, { overrides: { status: json({ ...STATUS, schemaName: 'other' }) } })
    expect(await complete({ change: 'c', tasks: ['1.1'] }, caps)).toMatchObject({ reason: 'unsupported-schema' })
  })

  it('asks on V1 and asserts on V2 when changing tasks.md', async () => {
    const { caps } = makeCaps(runtime, { files: { [TASKS]: TASKS_TEXT } })
    await complete({ change: 'c', tasks: ['1.1'] }, caps)
    expect(runtime === 'v2' ? caps.authorize : caps.confirm).toHaveBeenCalledTimes(1)
  })
})
