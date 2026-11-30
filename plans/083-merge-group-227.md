# Plan 083 — merge_group trigger + merge queue (issue #227)

| ID    | Task                                                           | Status | Evidence                                                                                                                                                                                      |
| ----- | -------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MQ-01 | Add the `merge_group` trigger to `ci.yml`                      | done   | `on: merge_group:` — `verify-gate` reports on merge-group branches; without it the queue blocks forever                                                                                       |
| MQ-02 | Update the hardening doc with the queue decision + owner steps | done   | `docs/github-hardening.md`: "Merge queue (enabled — issue #227)" replaces the earlier defer note; enabling the queue on the `main` ruleset is an owner settings action (queue method `merge`) |

Rationale: the strict up-to-date required-check policy (issue #182) plus the
aggregate `verify-gate` context means every merge to main staled every open
PR. The merge queue runs the same checks against the predicted future state
of main. The contract test pins the gate shape, so the queue cannot silently
lose a job; the trigger addition is invisible to `scripts/ci-contract.ts`
(jobs parser only), verified by run.

## Evidence

- Files: `.github/workflows/ci.yml`, `docs/github-hardening.md`, this plan, `plans/README.md`.
- Commands: `npx tsx scripts/ci-contract.ts` → PASS; `npx vitest run scripts/test/ci-contract.test.ts` → PASS.
- Risks/open questions: enabling the merge queue is a repository-settings owner action (docs/github-hardening.md); if the queue is ever disabled, remove the trigger in the same change (recorded in the doc).
- Status: done (workflow side; settings side owner action).
