// src/lib/render.js
// Pure rendering and input validation for the spec-driven artifacts written by
// the openspec_write_* tools. Every exported function returns either
// `{ content, ... }` or `{ error }` (plus `reason` where noted); none throws.

const CAPABILITY = /^[a-z0-9]+(-[a-z0-9]+)*$/
const NORMATIVE = /\b(?:SHALL|MUST)\b/
const TASK_LINE = /^(\s*- \[)([ xX])(\] )(\d+(?:\.\d+)*)\b/
const MIN_PURPOSE_CHARS = 50
export const DESIGN_WORD_CAP = 800

class InputError extends Error {}

const fail = (message) => { throw new InputError(message) }

const LINE_BREAK = /[\r\n]/
// A line that would start a markdown heading inside free text and so open a section of its own.
const HEADING_LINE = /^ {0,3}(#{1,6}(\s|$)|=+\s*$|-{2,}\s*$)/m

/** A non-empty string; free text may span lines but no line may start a heading, other fields are one line. */
function required(value, field, { text = false } = {}) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${field} is required`)
  const trimmed = value.trim()
  if (!text && LINE_BREAK.test(trimmed)) fail(`${field} must be a single line`)
  if (text && HEADING_LINE.test(trimmed)) fail(`${field} must not contain a line starting with # or a === or --- underline`)
  return trimmed
}

function list(value, field, { min = 0 } = {}) {
  const items = value ?? []
  if (!Array.isArray(items)) fail(`${field} must be a list`)
  if (items.length < min) fail(`${field} needs at least ${min === 1 ? 'one item' : `${min} items`}`)
  return items
}

const bullets = (items, field) => list(items, field).map((item, i) => `- ${required(item, `${field}[${i}]`)}`).join('\n')

/**
 * Goals and non-goals: a non-empty list of items, or one `none: <reason>` string
 * that renders as a single bullet for a section with nothing to list.
 */
function scopeBullets(value, field) {
  if (value == null) fail(`${field} is required`)
  if (typeof value === 'string') {
    const text = required(value, field)
    if (!/^none: +\S/.test(text)) fail(`${field} must be a non-empty list or a "none: <reason>" string`)
    return `- ${text}`
  }
  return bullets(list(value, field, { min: 1 }), field)
}

/** WHEN/THEN lines: the first condition keyword, then AND for each further one. */
function steps(keyword, value, field) {
  const parts = (Array.isArray(value) ? value : [value]).map((part, i) => required(part, `${field}[${i}]`))
  return parts.map((part, i) => `- **${i === 0 ? keyword : 'AND'}** ${part}`).join('\n')
}

function scenario(item, field) {
  const name = required(item?.name, `${field}.name`)
  const when = item.when === undefined || (Array.isArray(item.when) && item.when.length === 0)
    ? fail(`${field}.when is required`) : steps('WHEN', item.when, `${field}.when`)
  const then = item.then === undefined || (Array.isArray(item.then) && item.then.length === 0)
    ? fail(`${field}.then is required`) : steps('THEN', item.then, `${field}.then`)
  return `#### Scenario: ${name}\n\n${when}\n${then}`
}

function requirement(item, field) {
  const name = required(item?.name, `${field}.name`)
  const text = required(item.text, `${field}.text`, { text: true })
  if (!NORMATIVE.test(text)) fail(`${field}.text must contain SHALL or MUST`)
  const scenarios = list(item.scenarios, `${field}.scenarios`, { min: 1 })
  return [`### Requirement: ${name}`, text, ...scenarios.map((s, i) => scenario(s, `${field}.scenarios[${i}]`))].join('\n\n')
}

function guard(render) {
  try {
    return render()
  } catch (err) {
    if (err instanceof InputError) return { error: err.message, reason: 'invalid-input' }
    throw err
  }
}

function capabilityItems(items, field) {
  return list(items, field).map((c, i) => `- \`${required(c?.name, `${field}[${i}].name`)}\`: ${required(c.description, `${field}[${i}].description`)}`)
}

export function renderProposal(input) {
  return guard(() => {
    const sections = [
      '# Proposal',
      `## Why\n\n${required(input.why, 'why', { text: true })}`,
      `## What Changes\n\n${list(input.changes, 'changes', { min: 1 }).map((c, i) => `- ${required(c, `changes[${i}]`)}`).join('\n')}`,
      '## Capabilities',
      ['### New Capabilities', ...capabilityItems(input.newCapabilities, 'newCapabilities')].join('\n'),
      ['### Modified Capabilities', ...capabilityItems(input.modifiedCapabilities, 'modifiedCapabilities')].join('\n'),
      `## Impact\n\n${required(input.impact, 'impact', { text: true })}`,
    ]
    if (input.productIntent !== undefined) sections.push(`## Product intent\n\n${required(input.productIntent, 'productIntent', { text: true })}`)
    return { content: `${sections.join('\n\n')}\n` }
  })
}

export function isCapabilityPath(value) {
  return typeof value === 'string' && CAPABILITY.test(value)
}

export function renderSpec(input) {
  return guard(() => {
    if (!isCapabilityPath(input.capability)) fail('capability must be a single kebab-case segment (e.g. "user-auth")')
    const added = list(input.added, 'added')
    const modified = list(input.modified, 'modified')
    const removed = list(input.removed, 'removed')
    const renamed = list(input.renamed, 'renamed')
    if (!added.length && !modified.length && !removed.length && !renamed.length) {
      fail('at least one of added, modified, removed or renamed is required')
    }
    const sections = ['# Spec Delta']
    if (input.purpose !== undefined) {
      const purpose = required(input.purpose, 'purpose', { text: true })
      if (purpose.length < MIN_PURPOSE_CHARS) fail(`purpose needs at least ${MIN_PURPOSE_CHARS} characters`)
      sections.push(`## Purpose\n\n${purpose}`)
    }
    const block = (title, body) => body.length && sections.push(`## ${title} Requirements\n\n${body.join('\n\n')}`)
    block('ADDED', added.map((r, i) => requirement(r, `added[${i}]`)))
    block('MODIFIED', modified.map((r, i) => requirement(r, `modified[${i}]`)))
    block('REMOVED', removed.map((r, i) =>
      `### Requirement: ${required(r?.name, `removed[${i}].name`)}\n\n**Reason**: ${required(r.reason, `removed[${i}].reason`, { text: true })}`))
    block('RENAMED', [renamed.map((r, i) =>
      `- FROM: \`### Requirement: ${required(r?.from, `renamed[${i}].from`)}\`\n- TO: \`### Requirement: ${required(r.to, `renamed[${i}].to`)}\``).join('\n')].filter(Boolean))
    return { content: `${sections.join('\n\n')}\n` }
  })
}

export function renderDesign(input) {
  return guard(() => {
    const decisions = list(input.decisions, 'decisions').map((d, i) => {
      const title = required(d?.title, `decisions[${i}].title`)
      const rationale = required(d.rationale, `decisions[${i}].rationale`, { text: true })
      const alternatives = d.alternatives === undefined ? '' : `\n\nAlternatives considered: ${required(d.alternatives, `decisions[${i}].alternatives`, { text: true })}`
      return `### ${title}\n\n${rationale}${alternatives}`
    })
    const sections = [
      '# Design',
      `## Context\n\n${required(input.context, 'context', { text: true })}`,
      `## Goals / Non-Goals\n\n**Goals:**\n${scopeBullets(input.goals, 'goals')}\n\n**Non-Goals:**\n${scopeBullets(input.nonGoals, 'nonGoals')}`,
      `## Decisions\n\n${decisions.join('\n\n')}`,
      `## Risks / Trade-offs\n\n${bullets(input.risks, 'risks')}`,
    ]
    const content = `${sections.join('\n\n').replace(/\n+$/, '')}\n`
    const words = content.split(/\s+/).filter(Boolean).length
    if (words > DESIGN_WORD_CAP) fail(`design.md is ${words} words; cap is ${DESIGN_WORD_CAP}`)
    return { content }
  })
}

export function renderTasks(input) {
  return guard(() => {
    const groups = list(input.groups, 'groups', { min: 1 }).map((g, i) => {
      const tasks = list(g?.tasks, `groups[${i}].tasks`, { min: 1 })
      const lines = tasks.map((t, j) => `- [ ] ${i + 1}.${j + 1} ${required(t, `groups[${i}].tasks[${j}]`)}`)
      return `## ${i + 1}. ${required(g.title, `groups[${i}].title`)}\n\n${lines.join('\n')}`
    })
    return { content: `# Tasks\n\n${groups.join('\n\n')}\n` }
  })
}

/**
 * Sets the checkbox of the numbered task lines in `text`; every other
 * character is left as is. All numbers must match exactly one line, else
 * nothing changes.
 *
 * @param {string} text
 * @param {string[]} numbers
 * @param {boolean} done
 */
export function toggleTasks(text, numbers, done) {
  const lines = text.split('\n')
  const byNumber = new Map()
  lines.forEach((line, index) => {
    const match = TASK_LINE.exec(line)
    if (match) byNumber.set(match[4], [...(byNumber.get(match[4]) ?? []), index])
  })
  const wanted = [...new Set(numbers.map((n) => String(n).trim()))]
  const unknown = wanted.filter((n) => !byNumber.has(n))
  if (unknown.length) return { error: `unknown task number(s): ${unknown.join(', ')}`, reason: 'unknown-task' }
  const ambiguous = wanted.filter((n) => byNumber.get(n).length > 1)
  if (ambiguous.length) return { error: `ambiguous task number(s): ${ambiguous.join(', ')}`, reason: 'ambiguous-task' }
  const mark = done ? 'x' : ' '
  const changed = []
  const unchanged = []
  for (const number of wanted) {
    const index = byNumber.get(number)[0]
    const match = TASK_LINE.exec(lines[index])
    if (match[2].toLowerCase() === mark) {
      unchanged.push(number)
    } else {
      lines[index] = `${match[1]}${mark}${lines[index].slice(match[1].length + 1)}`
      changed.push(number)
    }
  }
  return { text: lines.join('\n'), changed, unchanged }
}
