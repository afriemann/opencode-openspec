# system-prompt Specification

## Purpose
Defines the behaviour of the plugin's system-prompt injection: how the plugin detects
OpenSpec presence in a project, caches the active changes list, and injects a tools-available
notice and changes summary into the LLM system prompt on every call without performing I/O in
the injection hot path.

## Requirements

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

### Requirement: System-prompt transform hook is pure

The system-prompt injection hook SHALL perform no filesystem access, no subprocess spawn, and
no network I/O. It SHALL only read from the in-memory injection cache and add content to the
system prompt being assembled for the LLM call, in whatever content shape the runtime requires.
This ensures the hook completes with negligible latency and does not block the LLM call.

#### Scenario: Transform reads cache and pushes strings only

- **WHEN** the system-prompt injection hook is invoked
- **THEN** it reads the cached entry for the calling session's project directory
- **AND** adds content to the system prompt being assembled
- **AND** calls no filesystem functions and spawns no subprocess

### Requirement: Injection includes tools notice and active changes list when openspec is present

When the injection cache contains a `{ present: true }` entry for the calling session's project
directory, the system-prompt injection hook SHALL add two pieces of content to the system
prompt: (1) a single-line static notice naming the plugin's tools (`openspec_cli`, `openspec_status`,
`openspec_instructions`, `openspec_write_proposal`, `openspec_write_spec`, `openspec_write_design`,
`openspec_write_tasks`, `openspec_complete_tasks`) and directing the agent to use them instead of raw CLI commands; and
(2) a one-line summary of each of the first 5 active changes in the cached list showing its name,
task-completion counts, and next step when known, followed by a line giving the number of
changes omitted when more than 5 exist.

#### Scenario: Injection includes static tools notice

- **WHEN** openspec is present in the project and the cache has been populated
- **THEN** the transform hook adds a single line containing the names of all eight tools to the system prompt

#### Scenario: Injection includes active changes summary

- **WHEN** the cache contains a list of active changes
- **THEN** the transform hook adds content summarising those changes (name, completion counts, and next step) to the system prompt
- **AND** only the first 5 are listed, with a final line giving how many were omitted

### Requirement: Injection degrades gracefully on cache miss or population failure

If the cache has no entry for the calling session's project directory (e.g. the transform fires
before the cache has been populated, or population failed), the plugin SHALL still inject the
static tools notice and omit the changes summary. If the project is not present in the cache at
all, the plugin SHALL inject nothing — neither the notice nor the changes list.

#### Scenario: Static notice is injected on cache miss

- **WHEN** the transform hook fires and the cache has no entry for the project directory
- **THEN** the plugin still adds the static tools notice to the system prompt
- **AND** no changes summary is added

#### Scenario: Nothing is injected in a non-openspec project

- **WHEN** the cache entry for the project directory has `present: false`
- **THEN** the transform hook adds nothing to the system prompt

### Requirement: Injection cache is refreshed after this plugin's own mutating tool calls

When `openspec_cli` completes a mutating command (`archive` or `new change`) successfully, the
plugin SHALL re-run the cache population for the project directory and update the cache entry.
When `openspec_status` or `openspec_instructions` is called while the cache entry is older than
30 seconds, the plugin SHALL serve the call without waiting and refresh the entry in the
background. The cache is NOT refreshed on a timer or by the injection hook. Changes created or
archived by external processes or by other sessions are NOT reflected until the next
`session.created` event for a new session or a stale-entry refresh.

#### Scenario: Cache reflects new change after creation via openspec_cli

- **WHEN** the agent calls `openspec_cli` with `"new change my-feature"` and the command succeeds
- **THEN** the cached changes list for the project directory is updated to include `my-feature`
- **AND** the next LLM call's injection includes the new change in the summary

#### Scenario: Stale entry is refreshed in the background

- **WHEN** the agent calls `openspec_status` and the cache entry for the project directory is older than 30 seconds
- **THEN** the tool result is returned without waiting for the refresh
- **AND** the cache entry is re-populated afterwards
- **AND** at most one background refresh runs at a time, a failed refresh is not retried until the entry is stale again, and an older refresh never overwrites a newer entry

### Requirement: Injection cache is keyed by the calling session's project directory

The plugin SHALL resolve which project directory's cache entry applies to a given system-prompt
injection using the calling session's own association with a directory, however the runtime
makes that association available — not a single directory fixed at plugin load time — so that a
runtime hosting multiple concurrent sessions in different directories injects the correct
per-session content for each.

#### Scenario: Two concurrent sessions in different directories each see their own project's content

- **WHEN** two sessions with different project directories are active concurrently, one with `openspec/` present and one without
- **THEN** the session in the `openspec/`-present directory receives the tools notice and any changes summary
- **AND** the other session receives no injected content
