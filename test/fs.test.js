// spec: openspec/specs/tools/spec.md
// Scenario: Dependency content is capped (bounded, contained read)
// spec: openspec/changes/write-artifact-tools/specs/artifact-writing/spec.md
// Scenarios: Symlink escape refused, Non-regular target refused, Existing file refused, Overwrite replaces

import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readWithin, writeWithin } from '../src/lib/fs.js'

describe('readWithin', () => {
  let root
  let outside
  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), 'opencode-openspec-fs-'))
    root = join(base, 'change')
    outside = join(base, 'outside.md')
    mkdirSync(join(root, 'specs'), { recursive: true })
    writeFileSync(join(root, 'proposal.md'), 'hello')
    writeFileSync(join(root, 'big.md'), 'x'.repeat(100))
    writeFileSync(join(root, 'multibyte.md'), 'é'.repeat(100))
    execFileSync('mkfifo', [join(root, 'pipe.md')])
    writeFileSync(outside, 'secret')
    symlinkSync(outside, join(root, 'link.md'))
    symlinkSync(join(root, 'proposal.md'), join(root, 'specs', 'inside-link.md'))
  })
  afterAll(() => rmSync(join(root, '..'), { recursive: true, force: true }))

  it('reads a file inside the root', async () => {
    await expect(readWithin(root, join(root, 'proposal.md'), 1000)).resolves.toBe('hello')
  })

  it('follows a symlink that stays inside the root', async () => {
    await expect(readWithin(root, join(root, 'specs', 'inside-link.md'), 1000)).resolves.toBe('hello')
  })

  it('refuses a symlink that resolves outside the root', async () => {
    await expect(readWithin(root, join(root, 'link.md'), 1000)).rejects.toThrow(/outside/)
  })

  it('does not hang on or read a FIFO', async () => {
    await expect(readWithin(root, join(root, 'pipe.md'), 10)).rejects.toThrow(/regular file/)
  })

  it('reads at most maxBytes without splitting multibyte text into garbage mid-file', async () => {
    const text = await readWithin(root, join(root, 'multibyte.md'), 51)
    expect(text.replace(/\uFFFD$/, '')).toBe('é'.repeat(25))
  })

  it('reads at most maxBytes', async () => {
    await expect(readWithin(root, join(root, 'big.md'), 10)).resolves.toHaveLength(10)
  })
})

describe('writeWithin', () => {
  let base
  let root
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'opencode-openspec-write-'))
    root = join(base, 'change')
    mkdirSync(root)
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  const reason = async (promise) => promise.then(() => null, (err) => err.reason)

  it('creates a file and missing parent directories inside the root', async () => {
    await writeWithin(root, join(root, 'specs', 'cap', 'spec.md'), 'hi')
    expect(readFileSync(join(root, 'specs', 'cap', 'spec.md'), 'utf8')).toBe('hi')
  })

  it('refuses to replace an existing file without overwrite', async () => {
    writeFileSync(join(root, 'a.md'), 'old')
    expect(await reason(writeWithin(root, join(root, 'a.md'), 'new'))).toBe('exists')
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('old')
  })

  it('replaces an existing file with overwrite and leaves no temporary file', async () => {
    writeFileSync(join(root, 'a.md'), 'old')
    await writeWithin(root, join(root, 'a.md'), 'new', { overwrite: true })
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('new')
    expect(readdirSync(root)).toEqual(['a.md'])
  })

  it('refuses a path outside the root', async () => {
    expect(await reason(writeWithin(root, join(base, 'x.md'), 'x'))).toBe('outside-change')
    expect(await reason(writeWithin(root, join(root, '..', 'x.md'), 'x'))).toBe('outside-change')
    expect(existsSync(join(base, 'x.md'))).toBe(false)
  })

  it('refuses a parent directory that is a symlink out of the root', async () => {
    mkdirSync(join(base, 'elsewhere'))
    symlinkSync(join(base, 'elsewhere'), join(root, 'specs'))
    expect(await reason(writeWithin(root, join(root, 'specs', 'cap', 'spec.md'), 'x'))).toBe('outside-change')
    expect(readdirSync(join(base, 'elsewhere'))).toEqual([])
  })

  it('refuses a symlink target, even overwriting, and does not write through it', async () => {
    writeFileSync(join(base, 'secret.md'), 'secret')
    symlinkSync(join(base, 'secret.md'), join(root, 'link.md'))
    expect(await reason(writeWithin(root, join(root, 'link.md'), 'x', { overwrite: true }))).toBe('not-regular-file')
    expect(readFileSync(join(base, 'secret.md'), 'utf8')).toBe('secret')
  })

  it('refuses a root that is a symlink out of the directory it must be within', async () => {
    const changes = join(base, 'changes')
    const victim = join(base, 'victim')
    mkdirSync(changes)
    mkdirSync(victim)
    symlinkSync(victim, join(changes, 'evil'))
    expect(await reason(writeWithin(join(changes, 'evil'), join(changes, 'evil', 'proposal.md'), 'x', { within: changes }))).toBe('outside-change')
    expect(readdirSync(victim)).toEqual([])
    await writeWithin(root, join(root, 'ok.md'), 'x', { within: base })
    expect(readFileSync(join(root, 'ok.md'), 'utf8')).toBe('x')
  })

  it('refuses a root equal to the directory it must be within', async () => {
    const changes = join(base, 'changes2')
    mkdirSync(changes)
    symlinkSync(changes, join(changes, 'loop'))
    expect(await reason(writeWithin(join(changes, 'loop'), join(changes, 'loop', 'proposal.md'), 'x', { within: changes }))).toBe('outside-change')
    expect(readdirSync(changes)).toEqual(['loop'])
  })

  it('refuses a within directory that is a symlink out of the bound', async () => {
    const project = join(base, 'project')
    const victim = join(base, 'victim2')
    mkdirSync(join(project, 'openspec'), { recursive: true })
    mkdirSync(join(victim, 'foo'), { recursive: true })
    symlinkSync(victim, join(project, 'openspec', 'changes'))
    const change = join(project, 'openspec', 'changes', 'foo')
    expect(await reason(writeWithin(change, join(change, 'proposal.md'), 'x', { within: join(project, 'openspec', 'changes'), bound: project }))).toBe('outside-change')
    expect(readdirSync(join(victim, 'foo'))).toEqual([])
  })

  it('refuses a FIFO target', async () => {
    execFileSync('mkfifo', [join(root, 'pipe.md')])
    expect(await reason(writeWithin(root, join(root, 'pipe.md'), 'x', { overwrite: true }))).toBe('not-regular-file')
  })
})
