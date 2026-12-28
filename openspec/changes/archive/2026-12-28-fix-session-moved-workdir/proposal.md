# Proposal

## Why

After an opencode V2 session moves to another directory, openspec tools called without workdir and the system-prompt hook still use the session's original directory, so changes seem missing or are written to the wrong checkout.

## What Changes

- V2 plugin tracks `session.moved` events and updates the session's directory immediately.
- Cache refresh for the new directory runs in the background and never blocks event handling.
- Malformed move events are ignored.

## Capabilities

### New Capabilities

### Modified Capabilities
- `tools`: Session directory follows the session's latest location.
- `system-prompt`: Injection uses the session's current directory after a move.

## Impact

`src/plugin.v2.js`, `test/plugin.v2.test.js`, `skills/openspec/SKILL.md`; specs `tools` and `system-prompt`.

## Product intent

Agents using openspec_* tools run each call against the checkout their session is currently in. Explicit workdir wins; unmoved sessions behave as before. Trust model unchanged.
