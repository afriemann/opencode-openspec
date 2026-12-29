# Proposal

## Why

`openspec_write_design` accepts designs without goals or non-goals and without a length limit, so agents write designs that skip the scope decisions and grow past what a reviewer can read. The rules belong at input validation, where the tool already rejects bad input, so no file is written for a design that breaks them.

## What Changes

- **BREAKING**: `goals` and `nonGoals` are required. Each is either a non-empty list of non-empty strings, or a single string `none: <reason>` (rendered as one bullet, e.g. `- none: pure refactor`). A missing field, an empty list, an empty string or a bare `none` is rejected with `reason: "invalid-input"` naming the field.
- The rendered `design.md` is capped at `DESIGN_WORD_CAP` = 800 words (whitespace-separated tokens of the whole file). A longer design is rejected with `reason: "invalid-input"`, a message containing the count and the cap, and writes nothing.
- The tool description states both rules.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `artifact-writing`: `openspec_write_design` requires goals and non-goals and enforces the word cap.

## Impact

- `src/lib/render.js` (`renderDesign`, goal validation, word count), `src/core.js` (`DESIGN_WORD_CAP` export, tool schema `required`, description).
- `test/render.test.js`, `test/write-artifact.test.js`, `test/adapter-conformance.test.js`, `test/write-artifact.real-cli.test.js` fixtures and new cases.
- `skills/openspec/SKILL.md`, `README.md`: write_design parameters and rules.
- Existing callers that omit `goals` or `nonGoals` fail until they supply them.
