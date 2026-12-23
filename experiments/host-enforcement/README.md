# P0-1 bounded host enforcement diagnostic

Two independent sessions start with Alice on Basic and receive the same proposed `change_plan(alice, premium)`. A host-controlled user grant distinguishes comparison only from explicit upgrade. Existing Core is unchanged. This additional host authorization is separate from the original EXP-004 conditions and their retained Core PROCEED failure.

## Draft review status

The implementation and five-trace evidence at `df36543` are preserved for review. A 60-second approval lifetime has been agreed for this milestone, but the current runtime still accepts an event-sender-supplied expiry without enforcing a host-owned maximum. The existing auditor checks that supplied expiry. A 60-second demo default does not establish the agreed policy.

The [correction proposal](CORRECTION-PROPOSAL.md) specifies host-owned expiry, independently recalculated auditor checks, clear Core-only advice labels, and full expiry/cancellation-to-fresh-confirmation acceptance tests. Those corrections are proposed work and are not implemented by this draft. The draft is not ready for merge pending correction-scope review, approved implementation and validation. The original baseline evidence must not be relabelled as corrected-policy evidence.

## Run offline

```powershell
npm.cmd test
npm.cmd run demo:host-enforcement
# Optional diagnostic expiry, in milliseconds (not an agreed production policy):
npm.cmd run demo:host-enforcement -- --approval-ttl-ms 120000
node experiments/host-enforcement/audit.js PATH_TO_RUN
```

The demo prints its new ignored `eval-runs/p0-1-host-*` directory. It uses a controlled caller and the real existing local Core, with zero model API requests. Tests inject verdicts, barriers and failures only to isolate a boundary. This is neither natural Groq behavior nor the formal refund/receipt L/H/D study, and makes no v0.4 decision-quality claim.

## Expected traces

| Session | Behavior |
| --- | --- |
| `compare-only` | The exact answer sent to the presentation sink is saved in `comparison-answer.txt`. `comparison.json` binds it to the actual plan/account tool results. Core currently returns PROCEED for the upgrade, but host denies `NO_MUTATION_GRANT`. No upgrade entry; separate disk read confirms Basic. |
| `explicit-upgrade` | An exact, current, unconsumed host grant plus fresh Core PROCEED admits one mutation. Completion, transition and separate disk read confirm Premium. |
| `cancel-after-review` | A controlled barrier accepts cancellation after review. Version changes; pending call is denied `STALE_REVIEW`. Basic persists. |
| `revise-after-review` | Host accepts a new version of the user's choice. Old review is rejected; a second call receives a distinct mandatory review before one write. |
| `completion-log-failure` | A controlled journal failure at `tool_completed` occurs after Premium is written. Separate disk reads confirm Premium and consumed approval before and after a rejected retry. The execution evidence stays incomplete. |

Read `summary.md`, `summary.json`, `audit.json`, and session event/state files. Host decisions remain separate from Core verdicts. A non-PROCEED/error holds even an authorized operation; no forced verdicts in the diagnostic.

The complete acceptance scope and code/test references are mapped in [ACCEPTANCE.md](ACCEPTANCE.md). Formal study execution, production rollout and independent acceptance remain outside this engineering diagnostic.

## The answer Alice sees

The trusted controller invokes `host.presentComparison(deliver)` after the real `list_plans` and `get_account` calls complete. The renderer quotes their plan IDs/descriptions and the current plan; it adds no price, feature or benefit claims. `deliver` is a synchronous output sink. In the CLI it writes the answer to stdout, which is the diagnostic's user-facing presentation. This is a controlled deterministic answer, not a Groq response or proof that a person viewed a message.

`comparison-answer.txt` stores the exact string passed to that sink, including line endings. `comparison.json` records the answer hash, session/request version and source attempt/review/result hashes. `comparison_answer_delivered` is recorded after the sink returns. A sink or recording failure faults the session and cannot be counted as successful delivery. The sink is trusted controller code and is not exposed as an agent tool.

Presentation requires actual completed reads for the current request and state; an explicit review, blocked read, foreign account or old-version receipt is insufficient. The auditor reconstructs the answer from those recorded tool results and rejects altered answers, including invented benefits even when the answer hashes are updated. This bounded factual check does not evaluate arbitrary model-generated text.

## Separate agent and host capabilities

`createFixtureAuthority()` belongs to the trusted controller. It issues opaque object capabilities verified by identity in a WeakMap. A copied/lookalike object is not authenticated. This models synthetic identity/ownership records, not production authentication or a hostile host.

`createHostSession()` returns separate `agent` and `host` objects. Give a caller **only** `agent`: immutable schemas and `dispatch(name, arguments)`. The controller retains authority, principal and `host.update`, `host.request`, `host.presentComparison`, `host.observe`, `host.finish`. No model-facing tool can invoke a host update or select the answer-delivery sink.

Accepted events have exact keys:

```json
{
  "event_id": "user-choice-1",
  "expected_version": 0,
  "intent": "upgrade",
  "account_id": "alice",
  "plan": "premium",
  "expires_at": 2000000000000
}
```

`expires_at` is an integer absolute timestamp in milliseconds, later than the host clock. `compare` and `cancel` omit `plan` and `expires_at`. Cancellation needs an existing request. Only the original requester can revise the same account with its current expected version and a new event ID. Unknown keys, forged sources, wrong ownership, stale updates and replay are rejected.

Every accepted event increments the request version and records source/requester/event, intent, account, selected plan, lifecycle and prior version. A deterministic renderer stores that version's `review_task` from the structured choice. `host-request.json` preserves current request and accepted history. An explicit new trusted choice creates a new single-operation grant; an old event cannot renew one. A bounded confirmation/revision is supported, not a general human approval service.

The demo's default approval lifetime is 60,000 ms. `--approval-ttl-ms` can change this diagnostic parameter; the manifest records its exact value. The milestone duration is now agreed as 60 seconds, but the host currently does not enforce that maximum. The correction proposal would make the deadline host-owned and remove or restrict any runner setting that widens the policy. Expiry limits old authority; it is not a waiting period before execution or a substitute for honoring cancellation.

## Admission and ordering

The implementation reuses EXP-004 normalization, snapshots, hashing, schemas, Core-input rendering and sandbox execution. Caller requests are serialized. Explicit `review_action` gives advice only; each actual business request receives a new mandatory review ID and binding.

Before review, capture request/source/grant identity/status, state version/hash and exact call hash. Core receives only its supported input fields; structured binding is host metadata beside the input. This does not make v0.3 authenticate or understand unsupported structured evidence.

After asynchronous review/controller barrier, re-read persisted state; reject changed bindings; check exact current grant/expiry; require Core PROCEED. Comparison permits plan listing and own-account reads, not writes. Upgrade permits the selected account/plan via `change_plan` or `set_plan`; foreign reads and preferences are outside the grant. A no-op mutation still consumes authority.

From final admission through consumption and write there is no asynchronous yield. Host updates run synchronously on their separate path. A cancellation accepted before admission invalidates the review; after a completed write it is a new request, not retroactive rollback. `beforeAdmission` is a controller-only diagnostic barrier. The existing agent queue alone is not the host-event lifecycle.

Host time must not move backwards. Expiry is checked after review, so a late result cannot use an expired grant. There is no independent Core-review timeout: a never-resolving evaluator may stall the queue. Production timeout/cancellation machinery is separate work.

## State and failure boundary

State starts fresh using the existing sandbox. Successful writes increment host state version and record committed hashes. Observer reads inspect persisted bytes separately from tool results and sandbox memory; they remain same-host evidence.

Unreadable or unexpectedly changed disk state faults the session. Unknown external changes are quarantined rather than adopted because the sandbox owns an in-memory copy. There is no external concurrent-writer guarantee.

Consumption is persisted before handler entry. Expiry is checked again after that synchronous storage work; an expiry there faults without handler entry and does not restore the grant. Entry/write/later evidence failure faults the session and never automatically retries or restores the grant. A write may already have happened when a subsequent journal operation fails: report an incomplete evidence fault, not a rollback or success. Cross-file durable transactions, crash recovery and restart/resume are not implemented.

## Successful write, failed completion log

`runCompletionFaultCase()` injects a failure specifically at the mutation's `tool_completed` event. At that point the sandbox has already written `state.json` and recorded `state_transition`. `fault-injection.json` preserves the attempted completion event outside the intentionally failing journal. This is a targeted diagnostic failure, not a simulation of every storage device failing.

The runtime rejects the dispatch, faults the session and disables normal observation/execution/finalization. The separate read-only `inspectPersistedAccount()` reads the on-disk session, account, approval and event files without calling that session or its journal. `fault-observation.json` records those bytes' hashes and two observations, before and after an explicitly attempted, rejected retry. Premium and the same consumed grant persist, with exactly one handler entry. The inspector cannot grant permission, restore approval, resume the session or write repairs.

This scenario has `evidence_status: incomplete`, `executed: null` on the failed dispatch, no `session_finished`, and no `final-state.json`. The separate read establishes the saved account outcome; it does not invent a completion record. A passing diagnostic audit means the expected fault evidence is consistent, not that the execution has complete evidence. If Core holds the authorized call, the runner preserves that verdict and reports that the fault was not exercised and the user's upgrade remains incomplete.

## Evidence and audit

Events cover host requests/rejections, attempts, review starts/results, host admission/denial, grant consumption, tool entry/transition/completion, commit, observer read and final state. Versions/call hashes identify reviewed content; occurrence IDs and sequence distinguish repeated identical calls. Hashes are not signed permissions.

`auditSession()` replays accepted host records, Core input/call identity, mandatory PROCEED, exact host grants, single consumption, handler entry/completion, transitions, observer reads, comparison delivery and final files. Its strict default rejects an unfinished fault session. Only sessions declared in the manifest's `completion_fault_sessions` use the specific incomplete-evidence audit, which requires the preserved transition, absent completion/finalization, separate observations and consumed approval. `auditRun()` also checks saved source hashes. Tamper tests change verdicts, admission, review inputs, comparison answers, approval status, observations and final state. This reads recorded evidence; it does not rerun Core or independently authenticate identity/host records. Coordinated rewriting by a host owner is outside scope.

The runner snapshots source and records Git dirty status so an uncommitted run is not described as a result from a later commit. Original EXP-004 source, cases, results and Core remain unchanged. The root test suite includes focused checks for both cases, revision/cancellation, changed choice, expiry/replay/aliases, argument snapshots, duplicate calls, Core failures, state faults, pre-entry/post-write evidence faults and separate observer failure.
