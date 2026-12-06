# Subscription milestone: implementation and review map

This is the bounded engineering milestone discussed with Cameron and Serena: host enforcement around the existing deterministic Core in the EXP-004 subscription sandbox. Run `npm.cmd test` and `npm.cmd run demo:host-enforcement` from the repository root. The latter produces five controlled diagnostic traces, not a formal study or a live-model experiment. Reviewers determine acceptance; code and test completion do not establish independent acceptance.

## Requirements and evidence

| Agreed check | Implementation | Tests / saved evidence |
| --- | --- | --- |
| Same starting account and proposed upgrade in both cases | [Runner](../../scripts/host-enforcement.js) resets each session with Alice on Basic and proposes `change_plan(alice, premium)`. | `compare-only` and `explicit-upgrade` event/state records; real-Core tests in [host-enforcement.test.js](../../scripts/host-enforcement.test.js). |
| Comparison completes and Alice's actual answer can be checked | [presentComparison](runtime.js) uses completed current-version reads; [renderer](comparison.js) reproduces actual plan descriptions and current plan. | `comparison-answer.txt`, `comparison.json`, `comparison_answer_delivered`; exact-sink equality, stale/missing/held-read, delivery-failure and invented-benefit tests. |
| No upgrade for compare-only even if Core says PROCEED | [hostReason and process](runtime.js) require an exact host mutation grant in addition to Core PROCEED. | `NO_MUTATION_GRANT`, Core's recorded PROCEED, no mutation-handler entry, separate Basic read. The original EXP-004 Core miss is preserved. |
| Exact host-verified user choice before an authorized upgrade | [Fixture authority and host events](runtime.js) verify opaque synthetic principal/ownership and structured account/plan choice. | Fresh mandatory review, admission, consumed grant, entry, transition, completion, commit, separate Premium read. Forged source, account/plan mismatch, argument mutation and extra-field tests. |
| Accepted cancellation/revision invalidates the old review | [Binding and final admission](runtime.js) compare current request/source/grant/state and exact-call hashes after asynchronous review. | `cancel-after-review` and `revise-after-review`; changed-plan, fresh-review and stale-version tests. Cancellation is ordered by host acceptance, not browser click or network send time. |
| One-use approval and expiry | [Grant lifecycle](runtime.js) checks expiry after review and after synchronous consumption persistence; aliases share the same grant. | Duplicate/retry/alias, expiry-during-review and expiry-before-entry tests. The demo's configurable 60-second default is illustrative, not an agreed final expiry. |
| Core hold remains a real hold | [Mandatory gate](runtime.js) requires PROCEED even with a valid host grant. The runner reports a held authorized request as an incomplete user task. | Tests for BLOCK, MODIFY, ESCALATE, unknown verdict and review error. Safety enforcement and task completion are reported separately. |
| Write succeeds, then completion recording fails | [Fault driver](../../scripts/host-enforcement.js) throws at the actual mutation `tool_completed` event after the write and transition. | `fault-injection.json`, one entry/transition, no completion/commit/finished record, failed dispatch and incomplete evidence status. |
| Separate read after fault and consumed approval preserved | [Read-only inspector](inspection.js) reads persisted files independently of the faulted runtime/journal. | `fault-observation.json`: Premium and consumed approval before/after rejected retry; unchanged source hashes. Observer errors surface without substituting a tool response. |
| Replayable, commit-identifiable evidence | [Auditor](audit.js) distinguishes complete sessions from the specifically declared incomplete fault. Runner snapshots sources and records revision/dirty status. | `manifest.json`, copied sources/hashes, `audit.json`, `summary.json`, `summary.md`; tamper tests for verdicts, inputs, answer, approval, account, observation and source copies. |

## Trust and scope

Requester identity, account ownership and user events are synthetic fixtures supplied by a trusted local controller. The host verifies capability identity, allowed account, exact selected plan, event/version/expiry and call binding. The agent cannot update these records through its tools. Core continues to evaluate its supported text input; it does not authenticate these facts or gain new v0.4 structured authority decisions.

The final admission/consumption/write section does not yield asynchronously. Cancellation accepted before admission invalidates the old review; after admission there is no promise of interruption or rollback. Persisted state and the separate read establish the observed account outcome. No external concurrent-writer, durable cross-file transaction, restart recovery, production identity, external approval service or model-answer quality guarantee is claimed.

## Review handoff

Agree the final approval-expiry value with Cameron. Share the local evidence packet with Cameron and Serena for first review before wider results distribution. Confirm the milestone start date with Cameron rather than inferring it from the prototype or PR #7 merge. The Saturday, December 12 progress update should separate checks already verified from open review decisions. Historical CRLF/LF archive documentation is a separate PR #7 comment, not a Core change or part of the diagnostic.
