# Tasks

## 1. Implementation

- [x] 1.1 Add failing tests in test/plugin.v2.test.js for scenarios: Moved session uses its new directory, Malformed move is ignored, Injection follows a moved session, Pending refresh does not block a later move; plus explicit workdir wins after a move
- [x] 1.2 Handle session.moved in src/plugin.v2.js: validate, set sessionDirs immediately, run handleSessionCreated unawaited with logged errors
- [x] 1.3 Update skills/openspec/SKILL.md via agent-engineer (overwrite rule, workdir behaviour)
- [ ] 1.4 Run npm test, code-reviewer, live V2 check
