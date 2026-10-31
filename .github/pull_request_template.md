## What and why
<!-- One or two sentences. Link the issue / change request. -->

## Area
- [ ] apps/web  - [ ] apps/mobile  - [ ] services/api  - [ ] services/agents
- [ ] services/ocr  - [ ] services/office-viewer  - [ ] infra / CI  - [ ] docs

## Checklist
- [ ] Tests added or updated, and run locally for the area I changed
- [ ] If an API or agents endpoint changed: contract updated (`contracts/`) and the other side told
- [ ] New or changed feature is behind a flag, or safe to ship on its own
- [ ] DB / schema change is backward compatible (old code keeps working)
- [ ] No secrets, customer data or real tenant IDs in the diff
- [ ] Docs / runbook updated if behaviour or operations changed

## How to test
<!-- Steps a reviewer can follow, tenant used, expected result. -->

## Rollback
<!-- "Revert this PR" is enough if nothing else is needed. Otherwise say what. -->
