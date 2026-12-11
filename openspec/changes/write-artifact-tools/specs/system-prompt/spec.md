# Spec Delta

## MODIFIED Requirements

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
