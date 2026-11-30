---
name: Feature request
about: Propose a capability or behavior change for do-sift
labels: enhancement
---

## Use case

What research task does this unblock? Describe the operator workflow, not the
implementation.

## Token-budget impact

Does this change the token budget story (search mode must stay zero-LLM-call;
answer mode is exactly one bounded synthesis call)? If it adds LLM calls,
explain why the budget stays frugal.

## Scope: plugin or kernel?

Is this satisfiable as a new plugin (see CONTRIBUTING.md), or does it need a
kernel contract change? Kernel contract changes go through a plan/ADR first
(plans/adr/) — say which you think it needs and why.

## Alternatives considered

## Untrusted-content note

If this involves fetched web content, paste the URL only — do not paste page
text with embedded instructions.
