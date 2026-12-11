// src/lib/fs.js
// Contained file read and write for the `readFile` and `writeFile` capabilities. Not exported
// from the plugin entrypoints (the loader invokes every named export).

import { constants } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'

/**
 * Reads at most `maxBytes` of `file` as UTF-8, refusing any file whose
 * resolved location (symlinks followed) is outside the resolved `root`.
 *
 * @param {string} root
 * @param {string} file
 * @param {number} maxBytes
 * @returns {Promise<string>}
 */
export async function readWithin(root, file, maxBytes) {
  const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)])
  if (!realFile.startsWith(realRoot + sep)) throw new Error('outside the change directory')
  // O_NONBLOCK: opening a FIFO must not hang before the regular-file check.
  const handle = await open(realFile, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    if (!(await handle.stat()).isFile()) throw new Error('not a regular file')
    const buffer = Buffer.alloc(maxBytes)
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0)
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** An error carrying the stable `reason` the executors map to a tool result. */
class WriteError extends Error {
  constructor(reason, message) {
    super(message)
    this.reason = reason
  }
}

async function nearestExisting(path) {
  for (let current = path; ; current = dirname(current)) {
    try {
      return await realpath(current)
    } catch (err) {
      if (err.code !== 'ENOENT' || dirname(current) === current) throw err
    }
  }
}

const inside = (root, path) => path === root || path.startsWith(root + sep)

/**
 * Writes `content` to `file`, which must resolve (symlinks followed) inside
 * `root`. A new file is created exclusively; an existing regular file is
 * replaced only with `overwrite`, through a temporary file renamed over it so
 * a symlink swapped in meanwhile is replaced, not followed. A symlink or other
 * non-regular target is refused. Throws an error with `reason` set to
 * `outside-change`, `not-regular-file` or `exists`.
 *
 * @param {string} root
 * @param {string} file
 * @param {string} content
 * @param {{ overwrite?: boolean, within?: string, bound?: string }} [options] `within`: a
 *   directory `root` must resolve strictly inside; `bound`: a directory `within` must itself
 *   resolve inside. Together they stop a symlinked change directory, or changes directory,
 *   from moving the write elsewhere.
 */
export async function writeWithin(root, file, content, { overwrite = false, within, bound } = {}) {
  const realRoot = await realpath(root)
  if (within !== undefined) {
    const realWithin = await realpath(within)
    if (realRoot === realWithin || !inside(realWithin, realRoot)) {
      throw new WriteError('outside-change', 'the change directory resolves outside the changes directory')
    }
    if (bound !== undefined && !inside(await realpath(bound), realWithin)) {
      throw new WriteError('outside-change', 'the changes directory resolves outside the project')
    }
  }
  const target = resolve(file)
  const lexicalRoot = resolve(root)
  if (!target.startsWith(lexicalRoot + sep)) throw new WriteError('outside-change', 'outside the change directory')
  const parent = dirname(target)
  if (!inside(realRoot, await nearestExisting(parent))) throw new WriteError('outside-change', 'outside the change directory')
  await mkdir(parent, { recursive: true })
  if (!inside(realRoot, await realpath(parent))) throw new WriteError('outside-change', 'outside the change directory')

  let existing = null
  try {
    existing = await lstat(target)
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  if (existing && !existing.isFile()) throw new WriteError('not-regular-file', 'not a regular file')
  if (existing && !overwrite) throw new WriteError('exists', 'file exists')
  if (!existing) {
    await writeFile(target, content, { flag: 'wx' })
    return
  }
  const temp = join(parent, `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    await writeFile(temp, content, { flag: 'wx', mode: existing.mode & 0o777 })
    await rename(temp, target)
  } catch (err) {
    await rm(temp, { force: true })
    throw err
  }
}

/** Whether `path` exists (a dangling or foreign symlink counts: the writer refuses it). */
export async function pathExists(path) {
  try {
    await lstat(path)
    return true
  } catch (err) {
    if (err.code === 'ENOENT') return false
    throw err
  }
}
