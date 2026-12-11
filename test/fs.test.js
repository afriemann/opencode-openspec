// spec: openspec/specs/tools/spec.md
// Scenario: Dependency content is capped (bounded, contained read)

import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readWithin } from '../src/lib/fs.js'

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
