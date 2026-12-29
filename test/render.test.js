// spec: openspec/specs/artifact-writing/spec.md
// Scenarios: Proposal rendered, Delta spec rendered, Requirement without SHALL or MUST rejected,
// Short purpose rejected, Design rendered, Non-goals missing, Explicit none accepted, Bare none rejected,
// Empty goals rejected, Design over the word cap rejected, Design at the word cap written,
// Tasks numbered, Tick tasks, Already done is a no-op, Unknown number rejects the call, Untick

import { renderProposal, renderSpec, renderDesign, renderTasks, toggleTasks, DESIGN_WORD_CAP } from '../src/lib/render.js'

const REQ = { name: 'Thing works', text: 'The system SHALL work.', scenarios: [{ name: 'It works', when: 'used', then: 'it works' }] }

describe('renderProposal', () => {
  it('renders the sections with a capability item', () => {
    const out = renderProposal({
      why: 'Because.', changes: ['Do A', 'Do B'],
      newCapabilities: [{ name: 'cap-a', description: 'does a' }],
      modifiedCapabilities: [{ name: 'cap-b', description: 'changes b' }],
      impact: 'src/x.js', productIntent: 'Agents plan.',
    })
    expect(out.content).toBe(
      '# Proposal\n\n## Why\n\nBecause.\n\n## What Changes\n\n- Do A\n- Do B\n\n## Capabilities\n\n' +
      '### New Capabilities\n- `cap-a`: does a\n\n### Modified Capabilities\n- `cap-b`: changes b\n\n' +
      '## Impact\n\nsrc/x.js\n\n## Product intent\n\nAgents plan.\n',
    )
  })

  it('omits Product intent when not given and leaves empty capability lists empty', () => {
    const { content } = renderProposal({ why: 'w', changes: ['c'], impact: 'i' })
    expect(content).not.toContain('Product intent')
    expect(content).toContain('### New Capabilities\n\n### Modified Capabilities\n\n## Impact')
  })

  it.each([
    ['why', { why: '', changes: ['c'], impact: 'i' }],
    ['changes', { why: 'w', changes: [], impact: 'i' }],
    ['impact', { why: 'w', changes: ['c'] }],
    ['newCapabilities[0].name', { why: 'w', changes: ['c'], impact: 'i', newCapabilities: [{ name: ' ', description: 'd' }] }],
  ])('rejects a missing %s', (field, input) => {
    expect(renderProposal(input).error).toContain(field)
  })
})

describe('renderSpec', () => {
  it('renders an added requirement with WHEN and THEN lines', () => {
    const { content } = renderSpec({ capability: 'cap', added: [REQ] })
    expect(content).toBe(
      '# Spec Delta\n\n## ADDED Requirements\n\n### Requirement: Thing works\n\nThe system SHALL work.\n\n' +
      '#### Scenario: It works\n\n- **WHEN** used\n- **THEN** it works\n',
    )
  })

  it('renders purpose, list conditions, and all four sections in order', () => {
    const purpose = 'Describes the behaviour of the thing in sufficient detail.'
    const { content } = renderSpec({
      capability: 'cap', purpose,
      added: [{ ...REQ, scenarios: [{ name: 's', when: ['a', 'b'], then: ['c', 'd'] }] }],
      modified: [{ ...REQ, name: 'Mod' }],
      removed: [{ name: 'Gone', reason: 'obsolete' }],
      renamed: [{ from: 'Old', to: 'New' }],
    })
    expect(content.startsWith(`# Spec Delta\n\n## Purpose\n\n${purpose}\n\n## ADDED Requirements`)).toBe(true)
    expect(content).toContain('- **WHEN** a\n- **AND** b\n- **THEN** c\n- **AND** d')
    const order = ['## ADDED', '## MODIFIED', '## REMOVED', '## RENAMED'].map((h) => content.indexOf(h))
    expect([...order].sort((x, y) => x - y)).toEqual(order)
    expect(content).toContain('### Requirement: Gone\n\n**Reason**: obsolete')
    expect(content).toContain('- FROM: `### Requirement: Old`\n- TO: `### Requirement: New`')
  })

  it.each([
    ['capability', { added: [REQ] }],
    ['at least one', { capability: 'c' }],
    ['SHALL or MUST', { capability: 'c', added: [{ ...REQ, text: 'It works.' }] }],
    ['scenario', { capability: 'c', added: [{ ...REQ, scenarios: [] }] }],
    ['when', { capability: 'c', added: [{ ...REQ, scenarios: [{ name: 's', when: '', then: 't' }] }] }],
    ['then', { capability: 'c', modified: [{ ...REQ, scenarios: [{ name: 's', when: 'w', then: [] }] }] }],
    ['name', { capability: 'c', added: [{ ...REQ, name: '' }] }],
    ['purpose', { capability: 'c', purpose: 'too short', added: [REQ] }],
    ['removed[0].reason', { capability: 'c', removed: [{ name: 'x' }] }],
    ['renamed[0].to', { capability: 'c', renamed: [{ from: 'a', to: '' }] }],
  ])('rejects input failing %s', (field, input) => {
    expect(renderSpec(input).error).toContain(field)
  })

  it.each(['../x', 'a/b', '/etc', 'Upper', 'a_b', 'a--b-', ''])('rejects capability %p', (capability) => {
    expect(renderSpec({ capability, added: [REQ] }).error).toContain('capability')
  })
})

describe('format injection', () => {
  const inject = 'x\n## REMOVED Requirements'
  it.each([
    ['a requirement name', () => renderSpec({ capability: 'c', added: [{ ...REQ, name: inject }] }), 'added[0].name'],
    ['a scenario name', () => renderSpec({ capability: 'c', added: [{ ...REQ, scenarios: [{ name: inject, when: 'w', then: 't' }] }] }), 'name'],
    ['a when line', () => renderSpec({ capability: 'c', added: [{ ...REQ, scenarios: [{ name: 's', when: ['a\nb'], then: 't' }] }] }), 'when'],
    ['a rename target', () => renderSpec({ capability: 'c', renamed: [{ from: 'a', to: inject }] }), 'renamed[0].to'],
    ['a change item', () => renderProposal({ why: 'w', changes: [inject], impact: 'i' }), 'changes[0]'],
    ['a task', () => renderTasks({ groups: [{ title: 'A', tasks: [inject] }] }), 'tasks[0]'],
    ['a decision title', () => renderDesign({ context: 'c', decisions: [{ title: inject, rationale: 'r' }] }), 'decisions[0].title'],
  ])('rejects a line break in %s', (_n, run, field) => {
    expect(run().error).toContain(field)
    expect(run().error).toContain('single line')
  })

  it.each([
    ['requirement text', () => renderSpec({ capability: 'c', added: [{ ...REQ, text: 'It SHALL.\n#### Scenario: fake' }] })],
    ['why', () => renderProposal({ why: 'a\n## Capabilities', changes: ['c'], impact: 'i' })],
    ['a rationale', () => renderDesign({ context: 'c', decisions: [{ title: 't', rationale: '# h' }] })],
    ['a setext underline', () => renderSpec({ capability: 'c', added: [{ ...REQ, text: 'It SHALL.\nTitle\n---' }] })],
  ])('rejects a heading line in %s', (_n, run) => {
    expect(run().error).toContain('must not contain a line starting with #')
  })

  it('accepts multi-line free text without heading lines', () => {
    expect(renderSpec({ capability: 'c', added: [{ ...REQ, text: 'It SHALL work.\nSecond line with # inside.' }] }).content)
      .toContain('It SHALL work.\nSecond line with # inside.')
  })
})

describe('renderDesign', () => {
  it('renders context, goals, decisions and risks', () => {
    const { content } = renderDesign({
      context: 'Ctx.', goals: ['G1'], nonGoals: ['N1'],
      decisions: [{ title: 'D1', rationale: 'Because.', alternatives: 'Other.' }], risks: ['R1'],
    })
    expect(content).toBe(
      '# Design\n\n## Context\n\nCtx.\n\n## Goals / Non-Goals\n\n**Goals:**\n- G1\n\n**Non-Goals:**\n- N1\n\n' +
      '## Decisions\n\n### D1\n\nBecause.\n\nAlternatives considered: Other.\n\n## Risks / Trade-offs\n\n- R1\n',
    )
  })

  it('requires a context and a decision title', () => {
    expect(renderDesign({ decisions: [] }).error).toContain('context')
    expect(renderDesign({ context: 'c', decisions: [{ title: '', rationale: 'r' }] }).error).toContain('decisions[0].title')
  })
})

describe('renderDesign goals, non-goals and word cap', () => {
  const countWords = (text) => text.split(/\s+/).filter(Boolean).length
  const words = (n) => Array.from({ length: n }, () => 'w').join(' ')
  const design = (context, extra = {}) => renderDesign({ context, goals: ['G'], nonGoals: ['N'], ...extra })
  // Words in the rendered file other than the context, so the context length sets the total exactly.
  const baseline = countWords(design('w').content) - 1

  it.each([
    ['Non-goals missing', { goals: ['G'] }, 'nonGoals'],
    ['Non-goals missing', { goals: ['G'], nonGoals: null }, 'nonGoals'],
    ['Empty goals rejected', { nonGoals: ['N'] }, 'goals'],
    ['Empty goals rejected', { goals: null, nonGoals: ['N'] }, 'goals'],
    ['Empty goals rejected', { goals: [], nonGoals: ['N'] }, 'goals'],
    ['Empty goals rejected', { goals: '   ', nonGoals: ['N'] }, 'goals'],
    ['Empty goals rejected', { goals: [' '], nonGoals: ['N'] }, 'goals[0]'],
    ['Empty goals rejected', { goals: [1], nonGoals: ['N'] }, 'goals[0]'],
    ['Empty goals rejected', { goals: [null], nonGoals: ['N'] }, 'goals[0]'],
    ['Empty goals rejected', { goals: 5, nonGoals: ['N'] }, 'goals'],
    ['Empty goals rejected', { goals: ['G'], nonGoals: [] }, 'nonGoals'],
    ['Empty goals rejected', { goals: ['G'], nonGoals: '' }, 'nonGoals'],
    ['Bare none rejected', { goals: ['G'], nonGoals: 'none' }, 'nonGoals'],
    ['Bare none rejected', { goals: ['G'], nonGoals: 'none: ' }, 'nonGoals'],
    ['Bare none rejected', { goals: ['G'], nonGoals: 'none:   ' }, 'nonGoals'],
    ['Bare none rejected', { goals: ['G'], nonGoals: 'None: x' }, 'nonGoals'],
    ['Bare none rejected', { goals: ['G'], nonGoals: 'none:x' }, 'nonGoals'],
  ])('%s', (_title, extra, field) => {
    const result = renderDesign({ context: 'c', decisions: [], ...extra })
    expect(result).toMatchObject({ reason: 'invalid-input' })
    expect(result.error).toContain(field)
  })

  it.each([
    ['none: pure refactor', '- none: pure refactor'],
    ['none:  reason', '- none:  reason'],
  ])('Explicit none accepted (%p)', (value, bullet) => {
    expect(renderDesign({ context: 'c', goals: value, nonGoals: ['N'] }).content)
      .toContain(`**Goals:**\n${bullet}\n`)
  })

  it('Design over the word cap rejected', () => {
    const result = design(words(900 - baseline))
    expect(result.content).toBeUndefined()
    expect(result).toMatchObject({ reason: 'invalid-input' })
    expect(result.error).toBe(`design.md is 900 words; cap is ${DESIGN_WORD_CAP}`)
  })

  it('Design at the word cap written', () => {
    const { content } = design(words(DESIGN_WORD_CAP - baseline))
    expect(countWords(content)).toBe(DESIGN_WORD_CAP)
  })

  it('counts NBSP and unicode spaces as word separators', () => {
    const base = countWords(design('x').content)
    expect(countWords(design('a\u00a0b\u2003c\u3000d').content) - base).toBe(3)
  })
})

describe('renderTasks', () => {
  it('numbers groups and tasks from 1', () => {
    const { content } = renderTasks({ groups: [{ title: 'A', tasks: ['a1', 'a2'] }, { title: 'B', tasks: ['b1'] }] })
    expect(content).toBe('# Tasks\n\n## 1. A\n\n- [ ] 1.1 a1\n- [ ] 1.2 a2\n\n## 2. B\n\n- [ ] 2.1 b1\n')
  })

  it.each([[{ groups: [] }], [{ groups: [{ title: 'A', tasks: [] }] }], [{ groups: [{ title: '', tasks: ['x'] }] }]])(
    'rejects %j', (input) => expect(renderTasks(input).error).toContain('groups'))
})

describe('toggleTasks', () => {
  const FILE = '# Tasks\n\n## 1. A\n\n- [ ] 1.1 First, edited by hand\n- [x] 1.2 Second\n\n## 2. B\n\n- [ ] 2.1 Third\n'

  it('ticks only the mark of the matching lines', () => {
    const r = toggleTasks(FILE, ['1.1', '2.1'], true)
    expect(r.text).toBe(FILE.replace('- [ ] 1.1', '- [x] 1.1').replace('- [ ] 2.1', '- [x] 2.1'))
    expect(r).toMatchObject({ changed: ['1.1', '2.1'], unchanged: [] })
  })

  it('reports tasks already in the target state', () => {
    const r = toggleTasks(FILE, ['1.2'], true)
    expect(r).toMatchObject({ text: FILE, changed: [], unchanged: ['1.2'] })
  })

  it('unticks', () => {
    expect(toggleTasks(FILE, ['1.2'], false).text).toBe(FILE.replace('- [x] 1.2', '- [ ] 1.2'))
  })

  it('rejects the whole call on an unknown number', () => {
    expect(toggleTasks(FILE, ['1.1', '9.9'], true)).toEqual({ error: 'unknown task number(s): 9.9', reason: 'unknown-task' })
  })

  it('rejects a number shared by several tasks', () => {
    const dup = FILE + '- [ ] 2.1 Again\n'
    expect(toggleTasks(dup, ['2.1'], true)).toEqual({ error: 'ambiguous task number(s): 2.1', reason: 'ambiguous-task' })
  })

  it('matches 1.1 and not 1.10', () => {
    const f = '- [ ] 1.10 Ten\n- [ ] 1.1 One\n'
    expect(toggleTasks(f, ['1.1'], true).text).toBe('- [ ] 1.10 Ten\n- [x] 1.1 One\n')
  })
})
