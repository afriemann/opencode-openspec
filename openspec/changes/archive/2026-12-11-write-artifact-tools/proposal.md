# Proposal

## Why

`openspec_instructions` returns a template and the agent must then fill it, find the output path and write it with a separate file tool. Agents routinely get the format wrong: delta specs without `## ADDED Requirements` headers, requirements without a `SHALL`/`MUST`, scenarios without `WHEN`/`THEN`, tasks that do not match the checkbox pattern the CLI counts. Ticking a task means rewriting `tasks.md`. Each mistake costs a validate-and-retry round trip.

## What Changes

- New tools that take structured inputs and write the artifact in the format OpenSpec validates, inside the change directory:
  - `openspec_write_proposal`: why, what changes, new and modified capabilities, impact, optional product intent; `skipSpecs` marks a change that has no spec deltas (`skip_specs: true` in `.openspec.yaml`).
  - `openspec_write_spec`: one capability's delta spec (added, modified, removed and renamed requirements, each with scenarios).
  - `openspec_write_design`: context, goals, non-goals, decisions, risks.
  - `openspec_write_tasks`: numbered task groups rendered as checkboxes.
  - `openspec_complete_tasks`: ticks (or unticks) tasks by number in `tasks.md`; it counts as a write (same permission and overwrite rules).
- Every write returns `{ path, validation }` so the agent sees format errors immediately.
- A write refuses to replace an existing file unless `overwrite: true`.
- Only the spec-driven schema is supported; other schemas return `unsupported-schema` and use `openspec_cli` plus file tools as before.
- V2: each write is authorised through the native permission check (`openspec.write-artifact`). V1: a write asks for confirmation only when it replaces an existing file (always the case for `openspec_complete_tasks`).
- The system-prompt tools notice names the new tools. Bundled skill and README describe them.

## Capabilities

### New Capabilities
- `artifact-writing`: structured tools that render and write the spec-driven artifacts and tick tasks, confined to the change directory.

### Modified Capabilities
- `system-prompt`: the static tools notice lists the new tools.
- `tools`: working-directory resolution applies to every tool, not three.

## Impact

`src/core.js` (write executors, rendering, schemas, descriptions, notice), `src/lib/fs.js` (contained write), `src/lib/render.js` (new, pure markdown rendering), `src/plugin.v1.js`, `src/plugin.v2.js` (registration, permission), `skills/openspec/SKILL.md`, `README.md`, tests.

## Product intent

LLM agents drive the OpenSpec workflow for a human, planning and tracking changes with few round-trips and no format errors. Keep: `openspec_cli` escape hatch, destructive-verb gating, native V2 permission checks, read-only status. The agent is trusted to author content; writes stay inside the change directory and are permission-gated on V2.
