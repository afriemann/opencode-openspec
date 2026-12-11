## 1. Rendering and contained write

- [x] 1.1 Add `src/lib/render.js`: pure renderers and input validation for proposal, spec, design and tasks (tests first, no I/O)
- [x] 1.2 Add `writeWithin` to `src/lib/fs.js` (realpath containment, regular-file check, exclusive create, rename overwrite) with tests incl. symlink, FIFO and traversal
- [x] 1.3 Extract `runValidation` from `executeOpenspecStatus` and reuse it

## 2. Executors

- [x] 2.1 `executeWriteArtifact` in `src/core.js`: status lookup, schema gate, capability check, exists refusal, authorization, write, validation, cache refresh (tests first)
- [x] 2.2 `executeCompleteTasks`: label resolution against the checkbox lines of `tasks.md`, all-or-nothing, `changed`/`unchanged`
- [x] 2.3 `skipSpecs` handling for `.openspec.yaml`
- [x] 2.4 `TOOL_SCHEMAS`, `TOOL_DESCRIPTIONS` and `TOOLS_NOTICE` entries for the five tools

## 3. Adapters

- [x] 3.1 V2: register the five tools, extend `TOOL_NAMES`, generalise `authorizeMutation` for `openspec.write-artifact`, inject `writeFile`
- [x] 3.2 V1: register the five tools with zod args, `confirm` label for overwrite, inject `writeFile`
- [x] 3.3 Adapter parity tests (same results on both runtimes)

## 4. Docs and verification

- [x] 4.1 Update `skills/openspec/SKILL.md` and `README.md` (tools, shapes, permission, `unsupported-schema`)
- [x] 4.2 Run each renderer's output through the real `openspec validate` in a temp change
- [x] 4.3 `npm test` green; intent checkpoint: author a full change with the new tools against the real CLI
