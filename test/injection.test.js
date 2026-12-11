// test/injection.test.js
// spec: openspec/specs/system-prompt/spec.md

import { jest } from '@jest/globals'
import {
  populateCache,
  composeSystemParts,
  executeOpenspecStatus,
  executeOpenspecInstructions,
} from '../src/core.js'
import { createMockExec } from './support/mock-exec.js'

const log = jest.fn()
const json = (value) => ({ stdout: JSON.stringify(value) })

const LIST = (names) => json({ changes: names.map((name) => ({ name, completedTasks: 1, totalTasks: 3 })) })
const PLANNING_OPEN = json({
  isPlanningComplete: false,
  artifacts: [
    { id: 'proposal', status: 'done' },
    { id: 'specs', status: 'ready' },
    { id: 'tasks', status: 'blocked' },
  ],
})
const PLANNING_DONE = json({ isPlanningComplete: true, artifacts: [{ id: 'proposal', status: 'done' }] })
const APPLY_OPEN = json({
  state: 'ready',
  tasks: [
    { id: '1', description: 'first', done: true },
    { id: '2', description: 'second', done: false },
  ],
})
const APPLY_DONE = json({ state: 'all_done', tasks: [{ id: '1', description: 'first', done: true }] })

function responder(map) {
  return (argv) => {
    const key = argv[0] === 'instructions' ? `apply ${argv[3]}` : argv[0] === 'status' ? `status ${argv[2]}` : argv[0]
    return map[key] ?? { exitCode: 1 }
  }
}

describe('Injection cache next step', () => {
  it('Next step is derived per change', async () => {
    const exec = createMockExec(
      responder({
        list: LIST(['open', 'tasks', 'done']),
        'status open': PLANNING_OPEN,
        'status tasks': PLANNING_DONE,
        'apply tasks': APPLY_OPEN,
        'status done': PLANNING_DONE,
        'apply done': APPLY_DONE,
      }),
    )
    const cache = new Map()
    await populateCache(cache, exec, log, '/project')
    expect(cache.get('/project').changes.map((c) => c.next)).toEqual([
      'write specs',
      'task 2: second',
      'ready to archive',
    ])
  })

  it('Next step is derived per change: a failed or timed-out lookup leaves the next step out', async () => {
    const exec = createMockExec((argv) => {
      if (argv[0] === 'list') return LIST(['broken', 'slow'])
      return argv[2] === 'slow' ? { timedOut: true, exitCode: null } : { exitCode: 1 }
    })
    const cache = new Map()
    await populateCache(cache, exec, log, '/project')
    const { changes } = cache.get('/project')
    expect(changes.map((c) => c.name)).toEqual(['broken', 'slow'])
    expect(changes.every((c) => c.next === undefined)).toBe(true)
    expect(exec.records.find((r) => r.argv[0] === 'status').timeoutMs).toBe(5000)
  })

  it('Next step is derived per change: only the first 5 changes are looked up', async () => {
    const exec = createMockExec(responder({ list: LIST(['a', 'b', 'c', 'd', 'e', 'f', 'g']) }))
    const cache = new Map()
    await populateCache(cache, exec, log, '/project')
    expect(exec.calls.filter((c) => c.startsWith('openspec status'))).toHaveLength(5)
    expect(cache.get('/project').changes).toHaveLength(7)
  })
})

describe('composeSystemParts', () => {
  const entry = (changes) => new Map([['/p', { present: true, changes, at: Date.now() }]])

  it('Injection includes static tools notice: a single line naming all eight tools', () => {
    const [notice] = composeSystemParts('/p', entry([]))
    expect(notice).not.toMatch(/\n/)
    for (const name of ['openspec_cli', 'openspec_status', 'openspec_instructions', 'openspec_write_proposal', 'openspec_write_spec', 'openspec_write_design', 'openspec_write_tasks', 'openspec_complete_tasks']) {
      expect(notice).toContain(name)
    }
  })

  it('Injection includes active changes summary: counts and next step', () => {
    const parts = composeSystemParts(
      '/p',
      entry([
        { name: 'a', done: 1, total: 3, next: 'write specs' },
        { name: 'b', done: 0, total: 0 },
      ]),
    )
    expect(parts[1]).toContain('  - a (1/3 tasks done) - next: write specs')
    expect(parts[1]).toContain('  - b (0/0 tasks done)')
    expect(parts[1]).not.toMatch(/b \(0\/0 tasks done\) - next/)
  })

  it('Injection includes active changes summary: only the first 5 are listed', () => {
    const changes = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => ({ name, done: 0, total: 1 }))
    const [, summary] = composeSystemParts('/p', entry(changes))
    expect(summary).toContain('  - e (')
    expect(summary).not.toContain('  - f (')
    expect(summary).toContain('2 more')
  })
})

describe('Stale entry refresh', () => {
  const resolveCtx = { defaultDir: '/project' }

  function deferredExec() {
    const calls = []
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const exec = async (argv) => {
      calls.push(argv.join(' '))
      if (argv[0] === 'list') {
        await gate
        return { stdout: JSON.stringify({ changes: [{ name: 'fresh', completedTasks: 0, totalTasks: 1 }] }), stderr: '', exitCode: 0, timedOut: false }
      }
      return { stdout: '{}', stderr: '', exitCode: 0, timedOut: false }
    }
    return { exec, calls, release }
  }

  const staleEntry = () => ({ present: true, changes: [], at: Date.now() - 31000 })

  it.each([
    ['openspec_status', (caps) => executeOpenspecStatus({ change: 'x' }, resolveCtx, caps)],
    ['openspec_instructions', (caps) => executeOpenspecInstructions({ artifact: 'proposal', change: 'x' }, resolveCtx, caps)],
  ])('Stale entry is refreshed in the background by %s', async (_name, call) => {
    const { exec, calls, release } = deferredExec()
    const cacheByDir = new Map([['/project', staleEntry()]])
    await call({ exec, log, cacheByDir, runtime: 'v2' })
    expect(calls).toContain('list --json')
    expect(cacheByDir.get('/project').changes).toEqual([])
    release()
    await new Promise((resolve) => setImmediate(resolve))
    expect(cacheByDir.get('/project').changes.map((c) => c.name)).toEqual(['fresh'])
  })

  it('Stale entry is refreshed in the background: overlapping calls start one refresh', async () => {
    const { exec, calls, release } = deferredExec()
    const cacheByDir = new Map([['/project', staleEntry()]])
    const caps = { exec, log, cacheByDir, runtime: 'v2' }
    await executeOpenspecStatus({ change: 'x' }, resolveCtx, caps)
    await executeOpenspecStatus({ change: 'x' }, resolveCtx, caps)
    expect(calls.filter((c) => c === 'list --json')).toHaveLength(1)
    release()
    await new Promise((resolve) => setImmediate(resolve))
  })

  it('Stale entry is refreshed in the background: a failed refresh is not retried on the next call', async () => {
    const calls = []
    const exec = async (argv) => {
      calls.push(argv.join(' '))
      return { stdout: '', stderr: 'boom', exitCode: 1, timedOut: false }
    }
    const cacheByDir = new Map([['/project', staleEntry()]])
    const caps = { exec, log, cacheByDir, runtime: 'v2' }
    await executeOpenspecStatus({ change: 'x' }, resolveCtx, caps)
    await new Promise((resolve) => setImmediate(resolve))
    await executeOpenspecStatus({ change: 'x' }, resolveCtx, caps)
    expect(calls.filter((c) => c === 'list --json')).toHaveLength(1)
  })

  it('Stale entry is refreshed in the background: an older refresh never overwrites a newer entry', async () => {
    let releaseFirst
    const firstGate = new Promise((resolve) => { releaseFirst = resolve })
    let listCalls = 0
    const exec = async (argv) => {
      if (argv[0] !== 'list') return { stdout: '{}', stderr: '', exitCode: 0, timedOut: false }
      const mine = ++listCalls
      if (mine === 1) await firstGate
      const name = mine === 1 ? 'old' : 'new'
      return { stdout: JSON.stringify({ changes: [{ name, completedTasks: 0, totalTasks: 1 }] }), stderr: '', exitCode: 0, timedOut: false }
    }
    const cacheByDir = new Map([['/project', staleEntry()]])
    const caps = { exec, log, cacheByDir, runtime: 'v2' }
    await executeOpenspecStatus({ change: 'x' }, resolveCtx, caps)
    await populateCache(cacheByDir, exec, log, '/project')
    releaseFirst()
    await new Promise((resolve) => setImmediate(resolve))
    expect(cacheByDir.get('/project').changes.map((c) => c.name)).toEqual(['new'])
  })

  it('Stale entry is refreshed in the background: a fresh entry is left alone', async () => {
    const { exec, calls } = deferredExec()
    const cacheByDir = new Map([['/project', { present: true, changes: [], at: Date.now() - 1000 }]])
    await executeOpenspecStatus({ change: 'x' }, resolveCtx, { exec, log, cacheByDir, runtime: 'v2' })
    expect(calls).not.toContain('list --json')
  })
})
