// spec: openspec/changes/write-artifact-tools/specs/artifact-writing/spec.md
// Authors a whole change with the write tools against the real OpenSpec CLI, so the
// rendered markup cannot drift from what `openspec validate` accepts. Skipped
// when the CLI is not installed.

import { jest } from '@jest/globals'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TOOL_EXECUTORS } from '../src/core.js'
import { createExec } from '../src/lib/exec.js'
import { pathExists, readWithin, writeWithin } from '../src/lib/fs.js'

jest.setTimeout(60000)

const hasCli = spawnSync('openspec', ['--version']).status === 0

;(hasCli ? describe : describe.skip)('write tools against the real OpenSpec CLI', () => {
  let dir
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'opencode-openspec-real-'))
    spawnSync('openspec', ['init', '--tools', 'none'], { cwd: dir })
    spawnSync('openspec', ['new', 'change', 'c'], { cwd: dir })
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const caps = () => ({
    exec: createExec(), runtime: 'v2', log: jest.fn(), cacheByDir: new Map(),
    readFile: readWithin, writeFile: writeWithin, pathExists, authorize: jest.fn(async () => undefined),
  })
  const call = async (name, args) => JSON.parse(await TOOL_EXECUTORS[name]({ change: 'c', workdir: dir, ...args }, { defaultDir: dir }, caps()))

  it('produces a valid change and ticks tasks', async () => {
    const scenario = { name: 'It works', when: ['the tool runs', 'with input'], then: 'it succeeds' }
    await call('openspec_write_proposal', {
      why: 'Because.', changes: ['Add the thing'], newCapabilities: [{ name: 'thing', description: 'the thing' }], impact: 'src/',
    })
    await call('openspec_write_design', { context: 'Ctx.', goals: ['G'], decisions: [{ title: 'D', rationale: 'R', alternatives: 'A' }], risks: ['R'] })
    await call('openspec_write_spec', {
      capability: 'thing', purpose: 'Describes what the thing does so that agents can rely on it.',
      added: [{ name: 'Thing works', text: 'The thing SHALL work.', scenarios: [scenario] }],
    })
    const tasks = await call('openspec_write_tasks', { groups: [{ title: 'Build', tasks: ['One', 'Two'] }] })
    expect(tasks.validation).toEqual({ valid: true, issues: [] })

    const ticked = await call('openspec_complete_tasks', { tasks: ['1.1'] })
    expect(ticked).toMatchObject({ changed: ['1.1'], unchanged: [], validation: { valid: true } })
    expect(readFileSync(join(dir, 'openspec/changes/c/tasks.md'), 'utf8')).toContain('- [x] 1.1 One\n- [ ] 1.2 Two')

    const status = await TOOL_EXECUTORS.openspec_status({ change: 'c', workdir: dir }, { defaultDir: dir }, caps())
    expect(JSON.parse(status).apply.progress).toEqual({ total: 2, complete: 1, remaining: 1 })
  })

  it('renders modified, removed and renamed requirements the validator accepts', async () => {
    const result = await call('openspec_write_spec', {
      capability: 'tools', overwrite: false,
      modified: [{ name: 'Some requirement', text: 'It SHALL change.', scenarios: [{ name: 's', when: 'w', then: 't' }] }],
      removed: [{ name: 'Old requirement', reason: 'obsolete' }],
      renamed: [{ from: 'Before', to: 'After' }],
    })
    expect(result.path).toMatch(/specs\/tools\/spec\.md$/)
    const text = readFileSync(result.path, 'utf8')
    expect(text).toContain('## MODIFIED Requirements')
    expect(text).toContain('## RENAMED Requirements')
  })

  it('marks a change without capabilities as skipping specs', async () => {
    spawnSync('openspec', ['new', 'change', 'refactor'], { cwd: dir })
    const result = await call('openspec_write_proposal', { change: 'refactor', why: 'w', changes: ['x'], impact: 'i', skipSpecs: true })
    expect(readFileSync(join(dir, 'openspec/changes/refactor/.openspec.yaml'), 'utf8')).toMatch(/^skip_specs: true$/m)
    expect(result.validation.valid).toBe(true)
  })
})
