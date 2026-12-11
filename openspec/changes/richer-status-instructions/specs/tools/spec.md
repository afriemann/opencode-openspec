## REMOVED Requirements

### Requirement: openspec_status returns structured artifact status in canonical order
**Reason**: The fixed four-artifact order and raw CLI echo are replaced by schema-driven status.
**Migration**: Read `artifacts` instead of `order`; `raw` fields are surfaced as top-level fields.

### Requirement: openspec_instructions returns template, instruction, and output path
**Reason**: Restricted to four artifact ids and three fields; replaced by guidance for any schema artifact with dependency content.
**Migration**: Read `outputPath` instead of `resolvedOutputPath`; for `specs` it is now the `specs/` directory.

## ADDED Requirements

### Requirement: openspec_status returns structured change status

The `openspec_status` tool SHALL accept a `change` name and an optional `workdir` string and return `{ change, schema, isPlanningComplete, artifacts, applyRequires, nextSteps, apply, validation }`. `artifacts` lists the schema's artifacts in the CLI's order, each as `{ id, status, requires, missingDeps, outputPath }`. `apply` is `{ state, progress, tasks }`; `validation` is `{ valid, issues }`. The legacy `isComplete` field SHALL NOT be surfaced.

#### Scenario: Artifacts come from the schema, not a fixed list

- **WHEN** the agent calls `openspec_status` with a valid change name
- **THEN** `artifacts` has one entry per artifact the CLI reports, in the CLI's order
- **AND** each entry has `id`, `status` (`ready`, `blocked` or `done`), `requires`, `missingDeps` (empty array when none) and an absolute `outputPath`

#### Scenario: Specs output path is the specs directory

- **WHEN** the CLI reports the `specs` artifact with a glob output path
- **THEN** its `outputPath` is the absolute `specs/` directory of the change

#### Scenario: Planning state and next steps are surfaced

- **WHEN** the agent calls `openspec_status` on a change
- **THEN** the result contains the CLI's `isPlanningComplete`, `applyRequires` and `nextSteps`
- **AND** does NOT contain `order`, `raw` or a top-level `isComplete`

#### Scenario: Task progress is included

- **WHEN** the agent calls `openspec_status` on a change that has a `tasks.md`
- **THEN** `apply.state`, `apply.progress` (`total`, `complete`, `remaining`) and `apply.tasks` (`id`, `description`, `done`) reflect the checkbox list

#### Scenario: Validation is included

- **WHEN** the agent calls `openspec_status` on a change whose artifacts fail validation
- **THEN** `validation` is `{ valid: false, issues: [{ level, path, message }] }` with the CLI's issues
- **AND** the tool does not return an error structure

#### Scenario: A same-named spec does not hide validation

- **WHEN** a spec and the change share a name
- **THEN** `validation` still reports the change

#### Scenario: Failed secondary call yields null

- **WHEN** the apply-instructions or validate CLI call fails or times out while the status call succeeds
- **THEN** the corresponding `apply` or `validation` field is `null` and the rest of the result is returned

#### Scenario: Unknown change is an error

- **WHEN** the status CLI call exits non-zero
- **THEN** the tool returns `{ error, exitCode }` with the CLI's message

### Requirement: openspec_instructions returns authoring guidance for any artifact

The `openspec_instructions` tool SHALL accept an `artifact` id of the change's schema, a `change` name, and an optional `workdir` string and return `{ change, artifact, schema, template, instruction, outputPath, existingOutputPaths, unlocks, dependencies }`. `outputPath` is the absolute path to write (for `specs`, the `specs/` directory). Each dependency is `{ id, path, content, truncated }`. An unknown artifact id SHALL return the CLI's error; `apply` SHALL be refused.

#### Scenario: Returns what is needed to write an artifact

- **WHEN** the agent calls `openspec_instructions` with `artifact: "design"` and a valid change name
- **THEN** the result has non-empty `template` and `instruction` strings and an absolute `outputPath` ending in `design.md`

#### Scenario: Specs output path is the specs directory

- **WHEN** the agent calls `openspec_instructions` with `artifact: "specs"`
- **THEN** `outputPath` is the absolute `specs/` directory of the change, not a glob

#### Scenario: Dependencies carry their content

- **WHEN** the agent calls `openspec_instructions` with `artifact: "tasks"` after `specs` and `design` exist
- **THEN** `dependencies` has an entry for `specs` and one for `design`, each with the CLI's relative `path` and the text of the existing files under the change directory as `content`
- **AND** the `specs` content joins every spec file, each preceded by a `<!-- file: <relative path> -->` line

#### Scenario: Dependency content is capped

- **WHEN** a dependency's files total more than 20,000 characters
- **THEN** its `content` is cut to 20,000 characters and `truncated` is `true`

#### Scenario: Files outside the change directory are never read

- **WHEN** a dependency file is outside the change directory, by path or through a symlink
- **THEN** it is not read and contributes no content

#### Scenario: Missing dependency has empty content

- **WHEN** a dependency has no file yet
- **THEN** its `content` is an empty string and `truncated` is `false`

#### Scenario: Unknown artifact returns the CLI error

- **WHEN** the agent calls `openspec_instructions` with an artifact id that is not in the schema
- **THEN** the tool returns `{ error, exitCode }` with the CLI's message listing the valid artifacts

#### Scenario: Apply is not an artifact

- **WHEN** the agent calls `openspec_instructions` with `artifact: "apply"`
- **THEN** the tool returns `reason: "unsupported-artifact"` without running the CLI
