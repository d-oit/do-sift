# Plan 094 — Rendered prompt budget enforcement (issue #267)

Status: done (2026-12-13; BUD-01; verification blockers cleared in plan 096). Owner: maintainer.

## Context

Issue #267 reproduces answer reservation from a smaller raw-text estimate than
the rendered model messages. `packages/server/src/answer-evidence.ts` estimates
only the question and passage text; the OpenAI-compatible adapter adds system
instructions, JSON-framed evidence, follow-ups, and a response schema. Packing
also keeps one passage even when that passage cannot fit. When provider usage
is absent, the adapter repeats the raw-text estimate.

## Scope and decisions

- Add a model-provider input-sizing hook that estimates the actual provider
  request's input-bearing rendered content before packing, reservation, and
  dispatch. The OpenAI-compatible adapter shares the existing `buildChatBody`
  helper between preflight and dispatch, then estimates rendered messages plus
  response-format and schema overhead. The tokenizer remains a conservative
  character heuristic, not a provider billing tokenizer.
- Preserve the existing packing reserve: rendered input estimate plus
  `maxOutputTokens` must fit within `maxInputTokens`. The adapter continues to
  enforce/pass through its configured output cap.
- Remove lower-ranked passages until the rendered input fits. If even one
  passage does not fit, return a distinct evidence-only `prompt-too-large`
  outcome without a model call, reservation, cache key, or synthesis audit
  event. Search mode remains zero-LLM.
- Use the same rendered estimate when the adapter receives no provider usage;
  provider-reported usage remains authoritative when present.
- No live model call, network token-count request, new dependency, or storage
  schema change.

## Tasks

| ID     | Task                                                                                                                  | Method / gate                                                        | Status |
| ------ | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------ |
| BUD-01 | Enforce the rendered input ceiling across packing, final dispatch, reservation, no-fit fallback, and estimated usage. | `vertical-event-slice`; `tests`, `evals`, `feedback`, `verification` | done   |

### Ordered subtasks

1. Add provider sizing contract and deterministic tests proving estimates use
   the same rendered message/schema construction as dispatch, including JSON
   escaping, multilingual text, follow-ups, strict schema, and missing usage.
2. Apply that sizing hook during passage packing and enforce the final cap
   before reservation or dispatch; remove the one-passage floor. Add the
   no-fit evidence-only reason and verify there is no request call, reservation,
   reusable cache entry, or synthesis audit event.
3. Run focused server and adapter tests, the offline evaluation dataset, the
   feedback set, and the verification set; record exact commands/results.

## Acceptance

- A request whose fully rendered input estimate exceeds `maxInputTokens`
  results in zero model requests; one that fits dispatches once and its
  dispatched rendering has the same preflight estimate.
- Packing drops trailing lower-ranked passages until the rendered input fits;
  if none fit, it returns evidence-only with reason `prompt-too-large`, no
  synthesis cache key, no open reservation, and no synthesis audit event.
- Escaped JSON records, multilingual text, follow-ups, and strict response
  schema overhead are included in estimation.
- Missing provider usage falls back to the same rendered estimate; supplied
  provider usage is unchanged and remains preferred.
- Search mode still performs zero synthesis calls, and output-token caps remain
  passed through unchanged.
- Record files, exact commands/results, and residual estimation risks below.

## Evidence

### BUD-01 evidence

Upstream task: 13 (`vertical-event-slice`; do-harness 0.11.0).

Files: `CHANGELOG.md`, `plans/README.md`,
`plans/094-rendered-prompt-budget-267.md`, `packages/contracts/src/model.ts`,
`packages/fake-providers/src/fake-providers.ts`,
`packages/plugins/plugin-model-fixture/src/index.ts`,
`packages/plugins/plugin-model-openai-compat/src/chat-body.ts`,
`packages/plugins/plugin-model-openai-compat/src/index.ts`,
`packages/plugins/plugin-model-openai-compat/test/openai-compat.response.test.ts`,
`packages/plugins/plugin-model-router/src/index.ts`,
`packages/plugins/plugin-model-router/test/model-router.test.ts`,
`packages/server/src/answer-contracts.ts`,
`packages/server/src/answer-evidence.ts`, `packages/server/src/answer.ts`,
`packages/server/src/server-contracts.ts`,
`packages/server/test/answer.core.test.ts`,
`packages/server/test/answer.synthesis-log.test.ts`,
`packages/server/test/runtime-claims.test.ts`,
`tests/security/prompt-injection.test.ts`.

Commands:

- `do-harness task add "BUD-01 rendered prompt budget enforcement" --method vertical-event-slice` → task 13.
- `npx vitest run packages/server/test/answer.core.test.ts packages/server/test/answer.synthesis-log.test.ts packages/server/test/runtime-claims.test.ts packages/plugins/plugin-model-openai-compat/test/openai-compat.response.test.ts packages/plugins/plugin-model-router/test/model-router.test.ts packages/plugins/plugin-model-fixture/test/model-fixture.test.ts` → PASS (6 files, 83 tests).
- `npx vitest run -c vitest.unit.config.ts tests/security/prompt-injection.test.ts` → PASS (1 file, 4 tests).
- `npm run eval:offline` → PASS (42 deterministic cases; 0 external network or paid model calls).
- `npm run check:fast` → FAIL only at `prettier`; all 10 other fast checks passed. Prettier reports only the untouched `plans/087-do-harness-release-logic.md` and `plans/112-policy-enforcement-254.md`.
- `npm run check` → FAIL only at the same `prettier` finding; lint, typecheck, policy, staged-ts-size, tenant-scope, guardrails, skills, governance, links, deps, tests, evals, and build passed.
- `npm run signals -- verify --set feedback` → FAIL at `format`; all other feedback sensors passed.
- `npm run signals -- verify --set verification` → FAIL: `format` halted after three consecutive failures; tests, evals, and build passed.

### Resolution — 2026-12-13

- `npm run signals -- verify --set feedback` → green; all 11 feedback sensors
  passed after the monotonic timer and plan-format fixes.
- `npm run signals -- verify --set verification` → green; format, lint,
  typecheck, policy, staged-ts-size, tenant-scope, guardrails, skills,
  governance, links, deps, tests, evals, and build passed.
- `do-harness verify --record --set feedback --task 13 --output /tmp/do-harness-BUD-01-feedback-final.json --strict`
  → all feedback sensors passed.
- `do-harness verify --record --set verification --task 13 --output /tmp/do-harness-BUD-01-verification-final.json --strict`
  → all verification sensors passed.
- `do-harness task done 13` → BUD-01 task complete.

Risks/open questions: The shared rendered-input estimate remains a conservative
heuristic and cannot guarantee provider billing-token counts.
Status: done (verification blockers resolved).
