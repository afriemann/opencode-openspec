# artifact-writing Specification

## Purpose

Structured tools that render and write the spec-driven artifacts of a change and tick its tasks, so the agent supplies content and the tool owns the OpenSpec markup.

## Requirements

### Requirement: Write tools render artifacts and report validation

The plugin SHALL register `openspec_write_proposal`, `openspec_write_spec`, `openspec_write_design`, `openspec_write_tasks` and `openspec_complete_tasks` on both runtimes with identical behaviour. Each tool SHALL resolve the working directory as the other tools do, look up the change with `status --change <name> --json`, write only inside that change's directory, and return `{ path, validation }` where `path` is the absolute path written and `validation` is `{ valid, issues: [{ level, path, message }] }` from `validate <name> --type change --json` (`null` when that call fails). An artifact that fails validation SHALL still be written. After a write the injection cache for the directory SHALL be refreshed.

#### Scenario: Successful write returns path and validation

- **WHEN** a write tool is called for an existing change with valid input
- **THEN** the artifact is written and the result contains its absolute `path` and the change's `validation`

#### Scenario: Invalid artifact is still written

- **WHEN** the written artifact leaves the change invalid (for example, missing specs)
- **THEN** the file is written and `validation.valid` is `false` with its issues

#### Scenario: Unknown change

- **WHEN** the change does not exist
- **THEN** the tool returns `{ error, exitCode }` from the CLI and writes nothing

#### Scenario: Cache refreshed after a write

- **WHEN** a write succeeds
- **THEN** the injection cache for the working directory is repopulated

### Requirement: Only the spec-driven schema is supported

The write tools SHALL write only for changes whose schema is `spec-driven`. For any other schema they SHALL return `{ error, reason: "unsupported-schema", schema, exitCode: null }` and write nothing.

#### Scenario: Other schema

- **WHEN** a write tool is called for a change using another schema
- **THEN** the result has `reason: "unsupported-schema"` naming the schema and no file is written

### Requirement: Writes never replace an existing file without overwrite

A write tool whose target exists SHALL, unless `overwrite: true` is passed, return `{ cancelled: true, reason: "exists", path, hint }` before any authorization and write nothing. `openspec_complete_tasks` edits `tasks.md` in place and is exempt from the refusal.

#### Scenario: Existing file refused

- **WHEN** the target file exists and `overwrite` is not true
- **THEN** the result has `reason: "exists"` and the file is unchanged
- **AND** no permission request or confirmation is made

#### Scenario: Overwrite replaces

- **WHEN** the target exists and `overwrite` is true
- **THEN** the file is replaced with the new rendering

### Requirement: Writes are confined to the change directory

The write tools SHALL write only to `proposal.md`, `design.md`, `tasks.md`, `specs/<capability>/spec.md` and, for `skipSpecs`, `.openspec.yaml`, directly under the change directory reported by `status`. A `capability` SHALL be a single kebab-case segment (`^[a-z0-9]+(-[a-z0-9]+)*$`). The tool SHALL refuse a status result whose change directory, changes directory (`planningHome.changesDir`) or planning root (`planningHome.root`) is missing or not absolute (`reason: "write-failed"`), and the contained writer SHALL refuse a change directory that does not resolve strictly inside the changes directory, and a changes directory that does not resolve inside the planning root. The contained writer SHALL resolve symlinks, refuse a target or parent that resolves outside the change directory, refuse an existing target that is not a regular file, and create a new file exclusively. Failures SHALL return `{ error, reason, exitCode: null }` with reason `invalid-input`, `outside-change`, `not-regular-file`, `too-large` or `write-failed`. A file that is read before being rewritten (`tasks.md`, `.openspec.yaml`) SHALL be refused with `too-large` when it exceeds 1 MiB rather than truncated, and an unreadable existing `.openspec.yaml` SHALL fail the call instead of being replaced.

#### Scenario: Capability path traversal rejected

- **WHEN** `capability` is `../x`, `a/b` or an absolute path
- **THEN** the tool returns `reason: "invalid-input"` and writes nothing

#### Scenario: Symlinked change directory refused

- **WHEN** the change directory is a symlink that resolves outside, or to, the changes directory, or the changes directory is a symlink that resolves outside the planning root
- **THEN** the tool returns `reason: "outside-change"` and writes nothing, even on V1 where creating a file asks for no confirmation

#### Scenario: Symlink escape refused

- **WHEN** the target or a parent directory is a symlink resolving outside the change directory
- **THEN** the tool returns `reason: "outside-change"` and writes nothing

#### Scenario: Non-regular target refused

- **WHEN** the existing target is a FIFO, device or symlink
- **THEN** the tool refuses to write it

### Requirement: Writes are authorized per runtime

On V2 each write SHALL be authorized through native permission assertion with action `openspec.write-artifact` after input validation, the status lookup and the existence check, with the change directory and relative target as the resource and no save patterns. When the native assertion capability or the calling session identity is missing the tool SHALL return `{ cancelled: true, reason: "permission-unavailable", error, hint }` and write nothing; a native rejection SHALL propagate. On V1 the plugin SHALL ask for confirmation only when the call passes `overwrite: true` (always for `openspec_complete_tasks`); a declined confirmation SHALL return `{ cancelled: true }` and write nothing. Under any other runtime the tool SHALL return `permission-unavailable` and write nothing.

#### Scenario: V2 write asserts the action

- **WHEN** V2 writes an artifact
- **THEN** native assertion is made with action `openspec.write-artifact` before the file is written

#### Scenario: V2 without authorization capability

- **WHEN** the assertion capability is missing
- **THEN** the result has `reason: "permission-unavailable"` and nothing is written

#### Scenario: V1 confirms only overwrite

- **WHEN** V1 creates a new file without `overwrite`
- **THEN** no confirmation is requested
- **AND WHEN** V1 is called with `overwrite: true`
- **THEN** confirmation is requested and a decline writes nothing

### Requirement: openspec_write_proposal renders the proposal

`openspec_write_proposal` SHALL accept `change`, `why`, `changes[]`, `newCapabilities[{ name, description }]`, `modifiedCapabilities[{ name, description }]`, `impact`, optional `productIntent`, optional `skipSpecs` and `overwrite`, and render `proposal.md` with the sections Why, What Changes, Capabilities (New and Modified), Impact and, when given, Product intent. With `skipSpecs: true` it SHALL also set `skip_specs: true` in the change's `.openspec.yaml` (appended when absent) and list that path in `extraPaths`. `.openspec.yaml` SHALL be written before `proposal.md`, so a failed write leaves nothing that blocks a retry, and a failure names the file that failed.

#### Scenario: Proposal rendered

- **WHEN** the tool is called with a why, changes, one new capability and an impact
- **THEN** `proposal.md` contains those sections with the capability as a `- \`name\`: description` item

#### Scenario: skipSpecs marks the change

- **WHEN** `skipSpecs` is true
- **THEN** `.openspec.yaml` contains `skip_specs: true` and the result lists it in `extraPaths`

### Requirement: openspec_write_spec renders a delta spec

`openspec_write_spec` SHALL accept `change`, `capability`, optional `purpose` (at least 50 characters when given), `added[]`, `modified[]` (each `{ name, text, scenarios: [{ name, when, then }] }`), `removed[{ name, reason }]`, `renamed[{ from, to }]` and `overwrite`, and render `specs/<capability>/spec.md` with `## Purpose` (when given) and one `## ADDED|MODIFIED|REMOVED|RENAMED Requirements` section per non-empty list, each requirement as `### Requirement: <name>`, its text, and `#### Scenario:` blocks with `- **WHEN**` and `- **THEN**` lines. It SHALL reject with `reason: "invalid-input"` and a message naming the field when: no delta is given; a name is empty; a requirement text lacks `SHALL` or `MUST`; an added or modified requirement has no scenario; or a scenario lacks `when` or `then`. `when` and `then` accept a string or a list of strings (rendered as `WHEN`/`AND` and `THEN`/`AND`). Every write tool SHALL reject with `reason: "invalid-input"` a name, title, list item, scenario step or task containing a line break, and free text (why, impact, product intent, purpose, requirement text, removal reason, context, rationale, alternatives) containing a line that starts with `#`, so that no input can open a section of its own.

#### Scenario: Delta spec rendered

- **WHEN** one added requirement with one scenario is given
- **THEN** the file has `## ADDED Requirements`, the requirement header and text, and the scenario with WHEN and THEN lines

#### Scenario: Requirement without SHALL or MUST rejected

- **WHEN** a requirement text has neither word
- **THEN** the tool returns `reason: "invalid-input"` naming the requirement and writes nothing

#### Scenario: Line break in a name rejected

- **WHEN** a requirement name contains a line break
- **THEN** the tool returns `reason: "invalid-input"` naming the field and writes nothing

#### Scenario: Heading line in free text rejected

- **WHEN** requirement text contains a line starting with `#`, or a line made only of `=` or of two or more `-` characters
- **THEN** the tool returns `reason: "invalid-input"` and writes nothing

#### Scenario: Short purpose rejected

- **WHEN** `purpose` is given with fewer than 50 characters
- **THEN** the tool returns `reason: "invalid-input"` and writes nothing

### Requirement: openspec_write_design renders the design

`openspec_write_design` SHALL accept `change`, `context`, `goals`, `nonGoals`, `decisions[{ title, rationale, alternatives? }]`, `risks[]` and `overwrite`, and render `design.md` with Context, Goals / Non-Goals, Decisions and Risks / Trade-offs sections. `goals` and `nonGoals` SHALL each be a non-empty list of non-empty strings or one `none: <reason>` string. The rendered file SHALL stay within `DESIGN_WORD_CAP` words. Invalid input SHALL return `reason: "invalid-input"` and write nothing.

#### Scenario: Design rendered

- **WHEN** the tool is called with a context, a goal, a non-goal and a decision
- **THEN** `design.md` contains the Context, Goals / Non-Goals and Decisions sections with a `### <title>` per decision

#### Scenario: Non-goals missing

- **WHEN** the tool is called without `nonGoals`, or with `goals` or `nonGoals` set to `null`
- **THEN** the tool returns `reason: "invalid-input"` with a message naming the field as "is required" and writes nothing

#### Scenario: Explicit none accepted

- **WHEN** `nonGoals` is the string `none: pure refactor`, or `none:` followed by two or more spaces and a reason
- **THEN** `design.md` contains the bullet `- none: pure refactor` in the Non-Goals list

#### Scenario: Bare none rejected

- **WHEN** `nonGoals` is `none`, `none:` followed only by spaces, `None: x`, or `none:x` (no space or no reason)
- **THEN** the tool returns `reason: "invalid-input"` naming `nonGoals` and writes nothing

#### Scenario: Empty goals rejected

- **WHEN** `goals` is an empty list, a whitespace-only string, a list holding a whitespace-only, non-string or `null` item, or a number
- **THEN** the tool returns `reason: "invalid-input"` naming `goals` (or `goals[<i>]` for an item) and writes nothing

#### Scenario: Design over the word cap rejected

- **WHEN** the rendered design has more than 800 words, counted as non-empty tokens split on Unicode whitespace (including NBSP)
- **THEN** the tool returns `reason: "invalid-input"` with a message containing the word count and `800`, and writes nothing

#### Scenario: Design at the word cap written

- **WHEN** the rendered design has exactly 800 words
- **THEN** the tool writes `design.md`

### Requirement: openspec_write_tasks renders numbered tasks

`openspec_write_tasks` SHALL accept `change`, `groups[{ title, tasks[] }]` and `overwrite`, and render `tasks.md` with `## <n>. <title>` headings and `- [ ] <n>.<m> <text>` items, numbering assigned by the tool from 1.

#### Scenario: Tasks numbered

- **WHEN** two groups with two and one tasks are given
- **THEN** `tasks.md` has `- [ ] 1.1`, `- [ ] 1.2` and `- [ ] 2.1` items under their headings

### Requirement: openspec_complete_tasks ticks tasks by number

`openspec_complete_tasks` SHALL accept `change`, `tasks[]` (task numbers such as `1.1`) and optional `done` (default true), and set only the checkbox mark of the matching `tasks.md` lines, leaving all other text unchanged. A number is the leading number of a checkbox line of `tasks.md` (`- [ ] 1.1 text`). An unknown number, or a number shared by several tasks, SHALL reject the whole call with `reason: "unknown-task"` or `"ambiguous-task"` listing the numbers, writing nothing. Tasks already in the target state are reported in `unchanged`. When `tasks.md` differs after authorization from the text the change was computed from, the call SHALL return `reason: "conflict"` and write nothing. The result is `{ path, changed[], unchanged[], validation }`.

#### Scenario: Tick tasks

- **WHEN** `["1.1","2.1"]` is ticked
- **THEN** those two lines become `- [x]`, all other lines are unchanged, and both numbers are in `changed`

#### Scenario: Already done is a no-op

- **WHEN** a task already has the target state
- **THEN** it is listed in `unchanged` and its line is unchanged

#### Scenario: Unknown number rejects the call

- **WHEN** one of several numbers matches no task
- **THEN** the result has `reason: "unknown-task"` listing it and `tasks.md` is unchanged

#### Scenario: Concurrent edit during authorization

- **WHEN** `tasks.md` changes while authorization is pending
- **THEN** the result has `reason: "conflict"` and the file is not overwritten

#### Scenario: Untick

- **WHEN** `done` is false for a ticked task
- **THEN** its line becomes `- [ ]`
