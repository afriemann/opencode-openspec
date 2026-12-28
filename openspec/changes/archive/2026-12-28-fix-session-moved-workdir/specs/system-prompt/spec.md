# Spec Delta

## MODIFIED Requirements

### Requirement: Injection cache is populated on session start

When a `session.created` or `session.moved` event fires, the plugin SHALL check whether the session's project
directory contains an `openspec/` subdirectory. If present, it SHALL run `openspec list --json`
in that directory, derive a next step for each of the first 5 changes from
`openspec status --change <name> --json` (plus `openspec instructions apply --change <name> --json`
once planning is complete), and store the result in the injection cache keyed by the project
directory. The `existsSync` check for presence SHALL be performed once per project directory and
cached — it SHALL NOT be re-evaluated on subsequent calls or inside the transform hook. The population SHALL NOT block handling of later events, and a failure SHALL be logged without stopping event handling. After a session moves, the injection hook SHALL use the cache entry of the session's new directory.

#### Scenario: Cache is populated when openspec is present

- **WHEN** a `session.created` event fires for a project directory that contains `openspec/`
- **THEN** the plugin runs `openspec list --json` in that directory
- **AND** stores `{ present: true, changes: [...], at: <timestamp> }` in the cache keyed by the project directory

#### Scenario: Cache marks absence when openspec is not present

- **WHEN** a `session.created` event fires for a project directory that does NOT contain `openspec/`
- **THEN** the plugin stores `{ present: false }` in the cache for that directory
- **AND** does NOT attempt to run `openspec list`

#### Scenario: Next step is derived per change

- **WHEN** the cache is populated for a change whose planning is incomplete, one whose planning is complete with unchecked tasks, and one with all tasks done
- **THEN** their next steps are respectively the first artifact ready to write, the first unchecked task, and "ready to archive"
- **AND** a change whose status lookup fails or exceeds 5 seconds is cached without a next step

#### Scenario: Injection follows a moved session

- **WHEN** a session is created in directory A and moved to directory B
- **AND** the system-prompt injection hook runs for that session
- **THEN** the injected content comes from the cache entry for B

#### Scenario: Pending refresh does not block a later move

- **WHEN** the cache population for a first move is still pending
- **AND** a second move arrives for the same session
- **THEN** tool calls without `workdir` use the second directory
