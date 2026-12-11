// spec: openspec/changes/write-artifact-tools/specs/artifact-writing/spec.md
// The V1 argument shapes are derived from TOOL_SCHEMAS (one source for both runtimes).

import { tool } from '@opencode-ai/plugin'
import { zodShape } from '../src/lib/schema.js'
import { TOOL_SCHEMAS } from '../src/core.js'

const shapeOf = (name) => tool.schema.object(zodShape(tool.schema, TOOL_SCHEMAS[name]))

describe('zodShape', () => {
  it('requires the required properties and bounds integers', () => {
    const cli = shapeOf('openspec_cli')
    expect(cli.safeParse({ command: 'list' }).success).toBe(true)
    expect(cli.safeParse({}).success).toBe(false)
    expect(cli.safeParse({ command: 'list', timeout: 5 }).success).toBe(false)
    expect(cli.safeParse({ command: 'list', timeout: 1.5 }).success).toBe(false)
  })

  it('accepts a spec with string or list WHEN/THEN and rejects a scenario-less requirement', () => {
    const spec = shapeOf('openspec_write_spec')
    const req = (scenarios) => ({ change: 'c', capability: 'x', added: [{ name: 'R', text: 'SHALL', scenarios }] })
    expect(spec.safeParse(req([{ name: 's', when: 'a', then: ['b', 'c'] }])).success).toBe(true)
    expect(spec.safeParse(req([])).success).toBe(false)
    expect(spec.safeParse(req([{ name: 's', when: 1, then: 'b' }])).success).toBe(false)
  })

  it('builds a shape for every tool', () => {
    for (const name of Object.keys(TOOL_SCHEMAS)) expect(() => shapeOf(name)).not.toThrow()
  })
})
