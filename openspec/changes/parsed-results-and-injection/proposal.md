# Proposal

## Why

`openspec_cli` returns JSON output as a string inside JSON, so agents parse twice. Injected change lines show counts only and go stale, costing calls to find the next step.

## What Changes

- **BREAKING**: `openspec_cli` returns `{ data, stderr, exitCode }` when stdout is JSON.
- Injected change lines show the next step (first 5 changes); notice shrinks to one line.
- Plugin tool calls refresh a cache entry older than 30 s in the background.

## Capabilities

### Modified Capabilities
- `tools`: JSON-aware `openspec_cli` result.
- `system-prompt`: next-step lines, short notice, stale refresh.

## Impact

`src/core.js`, `README.md`, tests.

## Product intent

LLM agents drive the OpenSpec workflow for a human, planning and tracking changes with few round-trips and no format errors. Keep: `openspec_cli` escape hatch, destructive-verb gating, native V2 permission checks. Agent is trusted to author content.
