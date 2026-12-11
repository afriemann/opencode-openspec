# Proposal

## Why

`openspec_status` hides everything the CLI reports beyond a fixed four-artifact list (outputs, dependencies, next steps) and omits task progress and validation, so agents make extra calls. `openspec_instructions` accepts only four artifact ids and does not return the artifacts the requested one builds on, so agents re-read files by hand.

## What Changes

- **BREAKING**: `openspec_status` returns `{ change, schema, isPlanningComplete, artifacts, applyRequires, nextSteps, apply, validation }`; `order` and `raw` are removed and the hard-coded artifact order is dropped in favour of the schema's own.
- **BREAKING**: `openspec_instructions` accepts any artifact id of the change's schema, returns `outputPath` (replacing `resolvedOutputPath`) and `dependencies` with their content; for `specs` the output path is the `specs/` directory.
- A new read capability lets `openspec_instructions` read dependency files inside the change directory.

## Capabilities

### Modified Capabilities
- `tools`: richer `openspec_status` and `openspec_instructions` results.

## Impact

`src/core.js`, `src/plugin.v1.js`, `src/plugin.v2.js` (artifact enum, read capability), `skills/openspec/SKILL.md`, `README.md`, tests.

## Product intent

LLM agents drive the OpenSpec workflow for a human, planning and tracking changes with few round-trips and no format errors. Keep: `openspec_cli` escape hatch, destructive-verb gating, native V2 permission checks, read-only status. Agent is trusted to author content.
