// test/adapter-conformance.test.js
// Shared invocation/results remain equivalent; command grammar and authorization differ.

import { jest } from '@jest/globals'
import OpenSpecPluginV1 from '../src/plugin.v1.js'
import pluginV2 from '../src/plugin.v2.js'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMockExec } from './support/mock-exec.js'

function createMockV1Client() {
  return { logs: [], app: { log: (opts) => { return Promise.resolve() } } }
}

function makeV1Context(overrides = {}) {
  return {
    worktree: '/project',
    directory: '/project',
    ask: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

function createFakeV2Editor() {
  const descriptors = new Map()
  return {
    add: (d) => descriptors.set(d.name, d),
    get: (name) => descriptors.get(name),
    list: () => [...descriptors.values()],
  }
}

function createFakeV2Ctx({ directory = '/project', permission } = {}) {
  const editor = createFakeV2Editor()
  return {
    location: { directory },
    permission,
    tool: {
      async transform(cb) {
        await cb(editor)
        return { dispose: jest.fn().mockResolvedValue(undefined) }
      },
    },
    event: {
      subscribe() {
        return { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) }
      },
    },
    session: {
      async hook() {
        return { dispose: jest.fn().mockResolvedValue(undefined) }
      },
    },
    _editor: editor,
  }
}

// ---------------------------------------------------------------------------
// Same argv + cwd for read-only calls, all three tools
// ---------------------------------------------------------------------------

describe('adapter conformance — CLI invocation', () => {
  it('Read-only command returns stdout and exit code', async () => {
    const responseJson = { stdout: '{"changes":[]}', stderr: '', exitCode: 0 }

    const mockV1Exec = createMockExec(responseJson)
    const v1Plugin = await OpenSpecPluginV1({ client: createMockV1Client(), directory: '/project', exec: mockV1Exec })
    const v1Result = await v1Plugin.tool.openspec_cli.execute({ command: 'list --json' }, makeV1Context())

    const mockV2Exec = createMockExec(responseJson)
    const v2Ctx = createFakeV2Ctx({ directory: '/project' })
    await pluginV2.setup(v2Ctx, { exec: mockV2Exec })
    const v2Result = await v2Ctx._editor.get('openspec_cli').execute({ command: 'list --json' }, { sessionID: 's1' })

    const v1Call = mockV1Exec.records.find((c) => c.cmd.includes('list'))
    const v2Call = mockV2Exec.records.find((c) => c.cmd.includes('list'))
    expect(v1Call.cmd).toBe(v2Call.cmd)
    expect(v1Call.cwd).toBe(v2Call.cwd)
    expect(v1Call.cwd).toBe('/project')
    expect(JSON.parse(v1Result)).toEqual({ data: { changes: [] }, stderr: '', exitCode: 0 })
    expect(v2Result.content).toBe(v1Result)
  })

  it('openspec_write_design writes the same file and returns the same result on both adapters', async () => {
    const root = '/project/openspec/changes/my-change'
    const handler = (argv) => {
      if (argv[0] === 'status') return { stdout: JSON.stringify({ schemaName: 'spec-driven', changeRoot: root, planningHome: { changesDir: '/project/openspec/changes', root: '/project' } }), exitCode: 0 }
      if (argv[0] === 'validate') return { stdout: JSON.stringify({ items: [{ valid: true, issues: [] }] }), exitCode: 0 }
      return { stdout: '{"changes":[]}', exitCode: 0 }
    }
    const args = { change: 'my-change', context: 'Ctx.', goals: ['G'], nonGoals: ['N'], decisions: [{ title: 'D', rationale: 'R' }] }
    const io = () => ({ writeFile: jest.fn(async () => {}), pathExists: jest.fn(async () => false) })

    const v1Io = io()
    const v1Plugin = await OpenSpecPluginV1({ client: createMockV1Client(), directory: '/project', exec: createMockExec(handler), ...v1Io })
    const v1Context = makeV1Context()
    const v1Result = await v1Plugin.tool.openspec_write_design.execute(args, v1Context)

    const v2Io = io()
    const assert = jest.fn().mockResolvedValue(undefined)
    const v2Ctx = createFakeV2Ctx({ directory: '/project', permission: { assert } })
    await pluginV2.setup(v2Ctx, { exec: createMockExec(handler), ...v2Io })
    const v2Result = await v2Ctx._editor.get('openspec_write_design').execute(args, { sessionID: 's1' })

    expect(v1Io.writeFile.mock.calls).toEqual(v2Io.writeFile.mock.calls)
    expect(v1Io.writeFile.mock.calls[0][1]).toBe(`${root}/design.md`)
    expect(v2Result.content).toBe(v1Result)
    expect(JSON.parse(v1Result)).toEqual({ path: `${root}/design.md`, validation: { valid: true, issues: [] } })
    expect(v1Context.ask).not.toHaveBeenCalled()
    expect(assert).toHaveBeenCalledWith(expect.objectContaining({ sessionID: 's1', action: 'openspec.write-artifact' }))
  })

  it('openspec_status issues identical argv and cwd on both adapters', async () => {
    const responseJson = { stdout: '{"artifacts":[]}', stderr: '', exitCode: 0 }

    const mockV1Exec = createMockExec(responseJson)
    const v1Plugin = await OpenSpecPluginV1({ client: createMockV1Client(), directory: '/project', exec: mockV1Exec })
    await v1Plugin.tool.openspec_status.execute({ change: 'my-change' }, makeV1Context())

    const mockV2Exec = createMockExec(responseJson)
    const v2Ctx = createFakeV2Ctx({ directory: '/project' })
    await pluginV2.setup(v2Ctx, { exec: mockV2Exec })
    await v2Ctx._editor.get('openspec_status').execute({ change: 'my-change' }, { sessionID: 's1' })

    expect(mockV1Exec.records[0].cmd).toBe(mockV2Exec.records[0].cmd)
    expect(mockV1Exec.records[0].cwd).toBe(mockV2Exec.records[0].cwd)
  })

  it('openspec_instructions issues identical argv and cwd on both adapters', async () => {
    const responseJson = {
      stdout: JSON.stringify({ template: 't', instruction: 'i', resolvedOutputPath: '/project/x.md' }),
      stderr: '',
      exitCode: 0,
    }

    const mockV1Exec = createMockExec(responseJson)
    const v1Plugin = await OpenSpecPluginV1({ client: createMockV1Client(), directory: '/project', exec: mockV1Exec })
    await v1Plugin.tool.openspec_instructions.execute({ artifact: 'proposal', change: 'my-change' }, makeV1Context())

    const mockV2Exec = createMockExec(responseJson)
    const v2Ctx = createFakeV2Ctx({ directory: '/project' })
    await pluginV2.setup(v2Ctx, { exec: mockV2Exec })
    await v2Ctx._editor
      .get('openspec_instructions')
      .execute({ artifact: 'proposal', change: 'my-change' }, { sessionID: 's1' })

    expect(mockV1Exec.records[0].cmd).toBe(mockV2Exec.records[0].cmd)
    expect(mockV1Exec.records[0].cwd).toBe(mockV2Exec.records[0].cwd)
  })
})

// ---------------------------------------------------------------------------
// Identical returned content across success / non-zero exit / spawn failure /
// unparseable JSON
// ---------------------------------------------------------------------------

describe('adapter conformance — result parity', () => {
  const cases = [
    { name: 'success', response: { stdout: '{"changes":[]}', stderr: '', exitCode: 0 } },
    { name: 'non-zero exit', response: { stdout: '', stderr: 'boom', exitCode: 1 } },
    { name: 'spawn failure', response: new Error('spawn ENOENT') },
  ]

  for (const { name, response } of cases) {
    it(`openspec_cli returns identical content on ${name}`, async () => {
      const mockV1Exec = createMockExec(response)
      const v1Plugin = await OpenSpecPluginV1({ client: createMockV1Client(), directory: '/project', exec: mockV1Exec })
      const v1Result = await v1Plugin.tool.openspec_cli.execute({ command: 'list --json' }, makeV1Context())

      const mockV2Exec = createMockExec(response)
      const v2Ctx = createFakeV2Ctx({ directory: '/project' })
      await pluginV2.setup(v2Ctx, { exec: mockV2Exec })
      const v2Raw = await v2Ctx._editor.get('openspec_cli').execute({ command: 'list --json' }, { sessionID: 's1' })

      // Unwrap V2's {content} envelope for comparison.
      expect(v2Raw.content).toBe(v1Result)
    })
  }

  it('openspec_status returns identical content on unparseable JSON', async () => {
    const response = { stdout: 'not-json', stderr: '', exitCode: 0 }

    const mockV1Exec = createMockExec(response)
    const v1Plugin = await OpenSpecPluginV1({ client: createMockV1Client(), directory: '/project', exec: mockV1Exec })
    const v1Result = await v1Plugin.tool.openspec_status.execute({ change: 'my-change' }, makeV1Context())

    const mockV2Exec = createMockExec(response)
    const v2Ctx = createFakeV2Ctx({ directory: '/project' })
    await pluginV2.setup(v2Ctx, { exec: mockV2Exec })
    const v2Raw = await v2Ctx._editor.get('openspec_status').execute({ change: 'my-change' }, { sessionID: 's1' })

    expect(v2Raw.content).toBe(v1Result)
  })
})

// ---------------------------------------------------------------------------
// Identical cache population from a session.created-equivalent event
// ---------------------------------------------------------------------------

describe('adapter conformance — cache population and system-prompt injection', () => {
  function createTempProjectDir() {
    const dir = mkdtempSync(join(tmpdir(), 'opencode-openspec-conformance-'))
    mkdirSync(join(dir, 'openspec'))
    return dir
  }

  it('injects the same textual content (unwrapping the V2 envelope)', async () => {
    const projectDir = createTempProjectDir()
    const listResponse = {
      stdout: JSON.stringify({ changes: [{ name: 'my-feature', completedTasks: 2, totalTasks: 5 }] }),
      stderr: '',
      exitCode: 0,
    }

    // --- V1: event() then experimental.chat.system.transform ---
    const mockV1Exec = createMockExec(listResponse)
    const v1Plugin = await OpenSpecPluginV1({ client: createMockV1Client(), directory: projectDir, exec: mockV1Exec })
    await v1Plugin.event({ event: { type: 'session.created', properties: { directory: projectDir } } })
    const v1Output = { system: [] }
    await v1Plugin['experimental.chat.system.transform']({}, v1Output)

    // --- V2: push a session.created event through the subscribe loop, then the context hook ---
    const mockV2Exec = createMockExec(listResponse)
    let contextHook
    const v2Ctx = {
      location: { directory: projectDir },
      tool: {
        async transform(cb) {
          await cb(createFakeV2Editor())
          return { dispose: jest.fn().mockResolvedValue(undefined) }
        },
      },
      event: {
        subscribe() {
          return {
            [Symbol.asyncIterator]() {
              let delivered = false
              return {
                next() {
                  if (!delivered) {
                    delivered = true
                    return Promise.resolve({
                      value: { type: 'session.created', data: { sessionID: 's1', location: { directory: projectDir } } },
                      done: false,
                    })
                  }
                  return new Promise(() => {})
                },
              }
            },
          }
        },
      },
      session: {
        async hook(name, cb) {
          if (name === 'context') contextHook = cb
          return { dispose: jest.fn().mockResolvedValue(undefined) }
        },
      },
    }
    await pluginV2.setup(v2Ctx, { exec: mockV2Exec })
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))

    const v2Event = { sessionID: 's1', system: [] }
    contextHook(v2Event)
    const v2Texts = v2Event.system.map((part) => part.text)

    expect(v2Texts).toEqual(v1Output.system)

    rmSync(projectDir, { recursive: true, force: true })
  })
})

// ---------------------------------------------------------------------------
// spec: openspec/specs/tools/spec.md
// ---------------------------------------------------------------------------

describe('adapter conformance — destructive verb confirmation', () => {
  it('V1 asks via context.ask and does not spawn on denial', async () => {
    const mockV1Exec = createMockExec()
    const v1Plugin = await OpenSpecPluginV1({ client: createMockV1Client(), directory: '/project', exec: mockV1Exec })
    const v1Ctx = makeV1Context({ ask: jest.fn().mockRejectedValue(new Error('denied')) })
    const v1Result = JSON.parse(
      await v1Plugin.tool.openspec_cli.execute({ command: 'archive my-change --yes' }, v1Ctx),
    )
    expect(v1Ctx.ask).toHaveBeenCalledTimes(1)
    expect(v1Result).toEqual({ cancelled: true })
    expect(mockV1Exec.records).toHaveLength(0)
  })

  it('Destructive verb executes when no confirmation mechanism is available', async () => {
    const response = { stdout: 'archived', stderr: '', exitCode: 0 }
    const mockV1Exec = createMockExec(response)
    const v1Plugin = await OpenSpecPluginV1({ client: createMockV1Client(), directory: '/project', exec: mockV1Exec })
    const v1Result = JSON.parse(
      await v1Plugin.tool.openspec_cli.execute({ command: 'archive my-change --yes' }, makeV1Context()),
    )

    const mockV2Exec = createMockExec(response)
    const permission = { assert: jest.fn().mockResolvedValue(undefined) }
    const v2Ctx = createFakeV2Ctx({ directory: '/project', permission })
    await pluginV2.setup(v2Ctx, { exec: mockV2Exec })
    const v2Result = JSON.parse(
      (await v2Ctx._editor.get('openspec_cli').execute({ command: 'archive my-change --yes' }, { sessionID: 's1' })).content,
    )

    expect(v2Result).toEqual(v1Result)
    expect(permission.assert).toHaveBeenCalledTimes(1)
    expect(mockV2Exec.records.filter((r) => r.cmd.includes('archive'))).toEqual(
      mockV1Exec.records.filter((r) => r.cmd.includes('archive')),
    )
  })

  it.each(['future --option value', 'list --new-option', 'status --change=x', 'list ; rm -rf $HOME'])('V1 command support does not inherit V2 refusals: %s', async (command) => {
    const v1Exec = createMockExec()
    const v1 = await OpenSpecPluginV1({ client: createMockV1Client(), directory: '/project', exec: v1Exec })
    const ask = jest.fn().mockResolvedValue(undefined)
    const v1Result = JSON.parse(await v1.tool.openspec_cli.execute({ command }, makeV1Context({ ask })))
    expect(v1Result).toHaveProperty('exitCode', 0)
    expect(v1Exec.records.length).toBeGreaterThan(0)
    expect(ask).not.toHaveBeenCalled()

    const v2Exec = createMockExec()
    const permission = { assert: jest.fn().mockResolvedValue(undefined) }
    const ctx = createFakeV2Ctx({ permission })
    const cleanup = await pluginV2.setup(ctx, { exec: v2Exec })
    const result = JSON.parse((await ctx._editor.get('openspec_cli').execute({ command }, { sessionID: 's1' })).content)
    expect(result).toMatchObject({ reason: 'unaudited-command', cancelled: true })
    expect(v2Exec.records).toHaveLength(0)
    expect(permission.assert).not.toHaveBeenCalled()
    await cleanup()
  })
})
