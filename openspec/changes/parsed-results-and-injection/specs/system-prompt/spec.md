## MODIFIED Requirements

### Requirement: Injection cache is populated on session start

When a `session.created` event fires, the plugin SHALL check whether the session's project
directory contains an `openspec/` subdirectory. If present, it SHALL run `openspec list --json`
in that directory, derive a next step for each of the first 5 changes from
`openspec status --change <name> --json` (plus `openspec instructions apply --change <name> --json`
once planning is complete), and store the result in the injection cache keyed by the project
directory. The `existsSync` check for presence SHALL be performed once per project directory and
cached — it SHALL NOT be re-evaluated on subsequent calls or inside the transform hook.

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

### Requirement: Injection includes tools notice and active changes list when openspec is present

When the injection cache contains a `{ present: true }` entry for the calling session's project
directory, the system-prompt injection hook SHALL add two pieces of content to the system
prompt: (1) a single-line static notice naming the three tools (`openspec_cli`, `openspec_status`,
`openspec_instructions`) and directing the agent to use them instead of raw CLI commands; and
(2) a one-line summary of each of the first 5 active changes in the cached list showing its name,
task-completion counts, and next step when known, followed by a line giving the number of
changes omitted when more than 5 exist.

#### Scenario: Injection includes static tools notice

- **WHEN** openspec is present in the project and the cache has been populated
- **THEN** the transform hook adds a single line containing the names of the three tools to the system prompt

#### Scenario: Injection includes active changes summary

- **WHEN** the cache contains a list of active changes
- **THEN** the transform hook adds content summarising those changes (name, completion counts, and next step) to the system prompt
- **AND** only the first 5 are listed, with a final line giving how many were omitted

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
