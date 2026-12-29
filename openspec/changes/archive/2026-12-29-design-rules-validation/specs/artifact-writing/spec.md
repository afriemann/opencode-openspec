## MODIFIED Requirements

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
