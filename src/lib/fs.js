// src/lib/fs.js
// Bounded, contained file read for the `readFile` capability. Not exported
// from the plugin entrypoints (the loader invokes every named export).

import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { sep } from 'node:path'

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
