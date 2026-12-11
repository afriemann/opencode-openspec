## MODIFIED Requirements

### Requirement: openspec_cli runs any openspec subcommand

The `openspec_cli` tool SHALL accept a `command` string (containing the full subcommand and
flags, e.g. `"list --json"` or `"validate my-change --strict"`) and an optional `workdir`
string. It SHALL invoke supported commands in the resolved working directory and return a
JSON object with `stderr`, `exitCode`, and either `data` (the parsed value, when stdout is
valid JSON) or `stdout` (the raw text, otherwise). V1 retains its existing command support;
V2 accepts only audited forms, subject to native mutation authorization. A non-zero exit code
from an executed CLI command SHALL be returned as a normal result, not an authorization error.

#### Scenario: Read-only command returns stdout and exit code

- **WHEN** the agent calls `openspec_cli` with `command: "list --json"`
- **THEN** the tool runs `openspec list --json` in the resolved working directory
- **AND** returns `{ data: <parsed JSON>, stderr: "", exitCode: 0 }` without a `stdout` field

#### Scenario: Non-JSON stdout is returned as text

- **WHEN** the agent calls `openspec_cli` with a command whose stdout is not valid JSON
- **THEN** the tool returns `{ stdout: "<text>", stderr: "...", exitCode: <code> }` without a `data` field

#### Scenario: Non-zero exit from CLI is a normal return

- **WHEN** the agent calls `openspec_cli` with a supported command that causes openspec to exit non-zero (e.g. validate on an invalid change)
- **THEN** the tool returns `{ stdout or data: "...", stderr: "...", exitCode: <non-zero> }`
- **AND** does not throw or return an error structure

#### Scenario: openspec not on PATH returns a structured error

- **WHEN** the `openspec` binary is not on `PATH` and an authorized or read-only command spawn fails
- **THEN** the tool returns `{ error: "<message describing the failure>", exitCode: null }`
- **AND** the failure is logged via `client.app.log` on V1 or the existing runtime logger on V2
- **AND** no spawn exception propagates from the tool's `execute` function
