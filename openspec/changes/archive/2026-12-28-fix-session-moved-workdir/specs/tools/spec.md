# Spec Delta

## MODIFIED Requirements

### Requirement: Tools resolve workdir from context when not explicitly provided

Every tool SHALL determine the working directory when `workdir` is not provided as an
argument using, in order: (1) `args.workdir` if provided and non-empty; (2) the directory
associated with the calling session, however the runtime makes that association available, which SHALL be the session's most recent directory, including after the session moves to another directory (any number of times, including back to an earlier directory); (3)
a runtime-wide default directory. A session-move notification with a missing or malformed session ID or directory SHALL be ignored and SHALL NOT alter the association. The resolved workdir is passed to the openspec CLI, which
locates the `openspec/` root by walking up the directory tree from that path.

#### Scenario: Tool uses worktree when no explicit cwd provided

- **WHEN** the agent calls `openspec_status` without a `workdir` argument
- **AND** the calling session has an associated directory
- **THEN** the tool runs openspec with that session's directory as the working directory

#### Scenario: Explicit cwd overrides context

- **WHEN** the agent calls `openspec_status` with `workdir: "/some/path"`
- **THEN** the tool runs openspec with `/some/path` as the working directory regardless of any session-scoped directory

#### Scenario: Moved session uses its new directory

- **WHEN** a session is created in directory A and then moved to directory B
- **AND** the agent calls `openspec_status` without a `workdir` argument
- **THEN** the tool runs openspec with B as the working directory, also after further moves and after moving back to A

#### Scenario: Malformed move is ignored

- **WHEN** a session has a valid associated directory
- **AND** a move notification without a valid session ID or directory arrives
- **THEN** the association is unchanged and later notifications are still processed
