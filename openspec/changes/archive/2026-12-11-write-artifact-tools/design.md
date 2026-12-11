## Context

Executors in `src/core.js` run the CLI through injected `exec`; adapters inject capabilities (`exec`, `log`, `confirm`, `authorize`, `readFile`, `cacheByDir`). V2 authorises mutations through `authorizeMutation` (native `permission.assert`, no save patterns, fail-closed with `permission-unavailable`); V1 uses `context.ask`. `readWithin` is the only filesystem capability and is read-only. The validator needs SHALL/MUST in requirement text, MODIFIED blocks carrying all scenarios, a 50+ char `## Purpose` for a new capability, and `skip_specs: true` in `.openspec.yaml` for a change with no deltas.

## Goals / Non-Goals

- Goals: the tool owns markup, the agent supplies content; one code path for both runtimes; writes confined to the change directory.
- Non-goals: other schemas, editing individual sections of an existing artifact, creating changes (stays `openspec_cli new change`), markdown-body input.

## Decisions

### D1 Structured input, rendered by `src/lib/render.js`

Pure functions `(input) => string`, plus input validation returning `{ error }` (no throws). JSON Schema in `TOOL_SCHEMAS`; V1 builds zod from it field by field as today.

- `write_proposal`: `why`, `changes[]` (strings, rendered `- item`), `newCapabilities[]` and `modifiedCapabilities[]` (`{ name, description }`), `impact`, optional `productIntent`, optional `skipSpecs`.
- `write_spec`: `capability`, `purpose` (optional, min 50 chars when given; rendered as `## Purpose` for a new capability; the tool does not read the main specs, validation reports a missing one), `added[]`, `modified[]`, `removed[]`, `renamed[]`. Requirement = `{ name, text, scenarios[{ name, when, then }] }`. Removed = `{ name, reason }`; renamed = `{ from, to }`.
- `write_design`: `context`, `goals[]`, `nonGoals[]`, `decisions[{ title, rationale, alternatives? }]`, `risks[]`.
- `write_tasks`: `groups[{ title, tasks[] }]`; numbers are assigned by the tool (`1.1`, `1.2`, `2.1`), rendered `- [ ] 1.1 text`.

Tool-side checks before rendering (reject with `reason: 'invalid-input'` and a message naming the field): requirement `text` must contain SHALL or MUST; each scenario needs non-empty `when` and `then`; added/modified need at least one scenario; at least one delta per spec call; non-empty names. Rejected: markdown-body input (does not remove the format-error class the change targets); free-form template fill (same).

MODIFIED: the tool cannot see the old requirement, so the agent must pass every scenario. The tool does not read the main spec; the validation result surfaces a mismatch. Rejected: merging with the main spec (a second parser, brittle).

Proposal with no capabilities: `skipSpecs: true` appends `skip_specs: true` to the change's `.openspec.yaml` (text append if the key is absent, no YAML parser) through the same contained writer and permission. Without the flag and with no capabilities, the proposal is written and validation reports the missing deltas. Rejected: always setting it (silently hides a forgotten spec).

### D2 `openspec_complete_tasks`: label identifier, all-or-nothing

Input `{ change, tasks: string[], done?: boolean (default true) }`. A label is the leading number of a checkbox line of `tasks.md` (`/^(\s*- \[)([ xX])(\] )(\d+(?:\.\d+)*)\b/`), read through `readWithin`; no second CLI call. Resolution: unknown label, duplicate label in the change, or a task without a leading number rejects the whole call with `reason: 'unknown-task'` / `'ambiguous-task'` listing the bad labels; nothing is written. Already-in-target-state tasks are a no-op, reported in `unchanged`. The tool edits only the `[ ]`/`[x]` mark on the matching lines of the current `tasks.md` (replaced through `writeWithin` overwrite), so hand-edited text survives. Return `{ path, changed[], unchanged[], validation }`.

### D3 Path and containment

Shared helper `resolveWriteTarget(args, ctx, caps)`: runs `status --change X --json` (read-only, before authorisation). Failure maps as `openspec_status` does. `schemaName !== 'spec-driven'` returns `{ reason: 'unsupported-schema', schema }`. `changeRoot` and `planningHome.changesDir` must be absolute; `writeWithin` is given `within: changesDir` and refuses a root whose realpath is outside it (the CLI resolves a symlinked change directory, so the status value alone proves nothing). Targets are fixed relative to `changeRoot`: `proposal.md`, `design.md`, `tasks.md`, `specs/<capability>/spec.md`. `capability` must match `^[a-z0-9]+(-[a-z0-9]+)*$` (a single segment; nested paths rejected, so no `..`, no absolute paths).

New `writeWithin(root, file, content, { overwrite })` in `src/lib/fs.js`:
1. realpath of the root; realpath of the nearest existing parent of `file` must be inside it (`mkdir -p` of missing parents only after that check, inside the real root).
2. `lstat` the target: a symlink or non-regular file is refused; an existing file needs `overwrite`.
3. Create: `open(file, 'wx')`. Overwrite: write a temp file in the same directory (`wx`, random suffix) then `rename` over the target. The rename replaces a symlink swapped in after the lstat rather than following it.
4. Errors are thrown with a stable message; the executor maps them to `{ reason: 'outside-change' | 'exists' | 'not-regular-file' | 'write-failed' }`.

Refusal of an existing file without `overwrite` returns `{ cancelled: true, reason: 'exists', path, hint: 'Pass overwrite: true to replace it' }` before authorisation (no prompt for a call that will not write). Rejected: appending/merging (ambiguous, not format-safe).

### D4 Authorisation

Order: validate input, status lookup, existence check, authorise, write. V2: a write intent `{ action: 'openspec.write-artifact', operation: 'write-artifact', resource: JSON.stringify([changeRoot, relativeTarget]), workdir, argv: [tool, relativeTarget] }` goes through the existing `authorizeMutation` (generalised only in that `argv` is optional metadata); a missing `caps.authorize` returns `permissionUnavailable`. V1 (`caps.runtime === 'v1'`; any other runtime is refused): `caps.confirm` is given a label (`'write ' + relativeTarget`) and is called only when `overwrite` is true (the existence check can be stale, the flag cannot); a rejection returns `{ cancelled: true }`. `confirm` for the CLI keeps its command-string signature; both are the same `(label) => Promise<void>` capability. `complete_tasks` always overwrites `tasks.md`, so on V1 it asks, on V2 it authorises like any write. Rejected: a V1 prompt on every write (the agent is trusted to author inside the change directory).

### D5 Return shape and validation helper

`{ path, validation }` with `path` absolute. Extract `runValidation(caps, workdir, change)` from `executeOpenspecStatus` (the `validate ... --type change --json` call and the `{ valid, issues[] }` mapping) and use it from status and all writers. A write whose validation is invalid still succeeds (partial artifacts are normal mid-planning); the invalid state is data in the result. After a successful write call `populateCache` as `openspec_cli` does. `skipSpecs` returns also list the `.openspec.yaml` path in `extraPaths`.

### D6 Module layout

- `src/lib/render.js`: pure render and input validation, unit tested without I/O.
- `src/lib/fs.js`: `writeWithin` beside `readWithin`.
- `src/core.js`: `executeWriteArtifact(kind, args, resolveCtx, caps)` (one executor, `kind` selects the renderer and target), `executeCompleteTasks`, `runValidation`, new `TOOL_SCHEMAS`/`TOOL_DESCRIPTIONS` entries, updated `TOOLS_NOTICE`. New cap `writeFile` alongside `readFile`.
- Adapters: register five tools via the existing pattern; V2 adds the names to `TOOL_NAMES` (codemode check); V1 passes `confirm` and `writeFile` and takes no other divergence. `plugin.v1.js` keeps default-only exports.
- Skill, README and system-prompt spec updated in the implementing change.

Files read before being rewritten (`tasks.md`, `.openspec.yaml`) are read whole or refused (`too-large` over 1 MiB), and `complete_tasks` re-reads `tasks.md` after authorization and refuses with `conflict` if it changed. With `skipSpecs`, `.openspec.yaml` is written first so a failure never leaves `proposal.md` blocking a retry. Names, titles, list items and scenario steps must be single lines and free text may not start a line with `#` (`render.js`), so input cannot forge headers.

## Risks / Trade-offs

- A format drift between the CLI template and `render.js`: mitigated by Jest tests that render fixtures and run the real `validate` in a temp change (skipped when the CLI is absent).
- MODIFIED scenario completeness is the agent's duty: surfaced by validation, not prevented.
- Task labels depend on descriptions starting with the number; tasks written by hand without numbers are not tickable (`unknown-task`). Acceptable: the tool writes them with numbers.
- Overwrite via rename changes the inode; hard links and permissions of the old file are not preserved. Accepted for small markdown files.
- Appending `skip_specs: true` assumes `.openspec.yaml` is line-oriented; an unexpected shape returns `write-failed` rather than guessing.
- The permission resource names the file, not the content, so approval does not show what is written; consistent with `openspec_cli`.
