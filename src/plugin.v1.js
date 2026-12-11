// src/plugin.v1.js — opencode-openspec plugin, V1 entrypoint (@opencode-ai/plugin)
//
// This module exports ONLY `default` — no named exports. opencode's legacy
// (V1) plugin loader speculatively invokes every named export of a plugin
// module with the same argument it passes to the real factory; a named
// export with a positional, type-assuming parameter throws on that
// mismatched argument and crashes the whole module's load (root-caused and
// fixed in `fix-v2-loader-named-export-crash`, PR #6 — see
// docs/v2-compat-audit.md). Keep it that way — import collaborators from
// `./core.js`/`./lib/helpers.js`, never re-export them.
//
// Thin adapter over src/core.js: wraps every tool with @opencode-ai/plugin's
// `tool()`/`tool.schema` builder (arguments derived from TOOL_SCHEMAS), and supplies V1-shaped capabilities
// ({exec, log, confirm, defaultDir}) to core's runtime-agnostic behavior functions.

import { tool } from '@opencode-ai/plugin'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { logError } from './lib/helpers.js'
import { createExec } from './lib/exec.js'
import { pathExists, readWithin, writeWithin } from './lib/fs.js'
import { zodShape } from './lib/schema.js'
import {
  handleSessionCreated,
  composeSystemParts,
  TOOL_EXECUTORS,
  TOOL_SCHEMAS,
  TOOL_DESCRIPTIONS,
} from './core.js'

/**
 * @param {{ client: object, directory: string }} input
 * @returns {Promise<object>} Hooks
 */
async function OpenSpecPlugin({ client, directory, existsSync: _existsSync = existsSync, exec = createExec(), readFile = readWithin, writeFile = writeWithin, pathExists: _pathExists = pathExists }) {
  /** @type {Map<string, {present:boolean, changes:Array<{name:string,done:number,total:number}>, at:number}>} */
  const cacheByDir = new Map()

  const log = (level, message, err) => logError(client, message, err, level)

  // ------------------------------------------------------------------
  // Tools
  // ------------------------------------------------------------------

  const tools = Object.fromEntries(Object.keys(TOOL_SCHEMAS).map((name) => [name, tool({
    description: TOOL_DESCRIPTIONS[name],
    args: zodShape(tool.schema, TOOL_SCHEMAS[name]),
    async execute(args, context) {
      const resolveCtx = { defaultDir: context.worktree ?? context.directory }
      const caps = {
        exec,
        log,
        runtime: 'v1',
        confirm: (command) =>
          context.ask({
            permission: 'openspec',
            patterns: [command],
            always: [],
            metadata: { command },
          }),
        cacheByDir,
        readFile,
        writeFile,
        pathExists: _pathExists,
      }
      return TOOL_EXECUTORS[name](args, resolveCtx, caps)
    },
  })]))

  // ------------------------------------------------------------------
  // Event hook
  // ------------------------------------------------------------------

  async function handleEvent({ event }) {
    try {
      if (event.type !== 'session.created') return
      const dir = event.properties?.info?.directory ?? event.properties?.directory ?? directory
      await handleSessionCreated(cacheByDir, exec, log, _existsSync, dir, { join })
    } catch (err) {
      log('error', 'event handler failed', err)
    }
  }

  // ------------------------------------------------------------------
  // System-prompt transform (pure — no I/O)
  // ------------------------------------------------------------------

  function systemTransform(_input, output) {
    try {
      for (const part of composeSystemParts(directory, cacheByDir)) {
        output.system.push(part)
      }
    } catch (err) {
      log('error', 'system.transform failed', err)
    }
  }

  return {
    event: handleEvent,
    tool: tools,
    'experimental.chat.system.transform': systemTransform,
  }
}

export default OpenSpecPlugin
