# Subscription milestone: correction addendum

This addendum supplements the existing subscription host-enforcement proposal with corrections to approval expiry, auditor validation, review advice and fresh authorization.

## 1. Current position

The **60-second duration is already agreed**. The proposed corrections address ownership of the deadline, evidence checks, advice labeling and the full cancellation/reconfirmation test.

The baseline is [df36543](https://github.com/gowtham432/orienta/commit/df3654354c9c93df432e6e3d4bb69de5d7267a10). The saved test log (`tests.txt` in the original evidence packet) records 100 passes, and the five saved diagnostic traces have been reviewed. The compare-only trace records Core PROCEED for an unauthorized upgrade, host denial, no mutation-handler entry and a separate read confirming Basic. The completion-log fault preserves an observed Premium account, consumed approval, rejected retry and incomplete execution evidence.

The new finding is that the sender supplies `expires_at`, and the host checks that supplied deadline without enforcing its own maximum. A 60-second demo setting does not enforce a 60-second policy. The auditor likewise checks the recorded grant deadline rather than deriving a host-owned one. Expiry/review boundaries already exist; the correction makes the lifetime authoritative in the host and independently recalculated during evidence replay.

## 2. Host-owned confirmation and expiry

For this milestone, use a fixed host policy: **one exact operation, valid for less than 60,000 milliseconds after the host accepts explicit confirmation**.

1. Verify the existing synthetic principal, account ownership, selected plan, event ID and expected request version. Only a new accepted explicit upgrade confirmation can create a new approval.
2. Capture one host acceptance timestamp for that confirmation. Use that same value in the accepted request and approval record; the sender's timestamp cannot backdate or renew the window.
3. Calculate `effective_expires_at = host_confirmed_at + 60000`. Record a policy identifier and the host-owned timestamps. Field names are proposed; ownership and calculation are the acceptance requirements.
4. A sender-supplied deadline is optional compatibility metadata only. Ignore it for authorization and label it as sender-supplied if retained. A valid supplied deadline 120 seconds away must not extend the effective 60-second window. Malformed optional input is rejected; it must not silently create permission.
5. The normal milestone runner must not expose a caller/CLI setting that can widen the 60-second policy. Retire or restrict the current arbitrary `--approval-ttl-ms` override accordingly, and update its documentation.
6. Recheck current request/state/call binding, exact approval, availability, expiry and fresh mandatory Core PROCEED at final admission. Preserve the existing pre-entry expiry recheck after consumption persistence. No tool entry may occur at or after the effective deadline.

The interval is **[confirmation accepted, confirmation accepted + 60 seconds)**. At exactly 60 seconds the approval is expired. Check both final admission and tool-entry time in the auditor: an admission at 59 seconds cannot justify entry at 61 seconds.

Expiry does not grant a grace period, wait before executing, or roll back a write. It does not invalidate an operation retroactively when the write finishes after an on-time entry. Cancellation accepted before final admission invalidates the old request immediately. The existing trusted local clock and single-process execution boundary remain assumptions; production clock and external-writer coordination are outside this correction.

If an approval expires before entry, the upgrade stays withheld. Reusing the old approval, repeated calls, explicit Core advice, or replaying the old confirmation cannot renew it. A new accepted explicit confirmation produces a new request version and approval, followed by a new exact-call Core review. If expiry occurs after consumption but before entry, preserve the consumed/fault behavior; do not restore the old approval.

Example: confirmation accepted at host time 1,000 ms; sender supplies 121,000 ms. Effective expiry is 61,000 ms. A call at host time 61,000 ms must not enter. A new confirmation accepted at 70,000 ms creates a new window ending at 130,000 ms; it does not revive the old approval or review.

## 3. Auditor checks and Core-only advice

For newly generated correction evidence, the auditor must use the known milestone rule (60,000 ms) and the accepted host-confirmation record. It must not trust an arbitrary deadline or lifetime asserted by the sender or a rewritten manifest.

The audit will check the policy identity, host acceptance/confirmation timestamp linkage, request/approval/source-event identity, exact derived deadline, ordered timestamps, consumption before entry, and current call/review/state binding. It will reject a grant extended to 120 seconds, or admission/tool entry at 61 seconds, even when the supplied deadline says execution is still valid. Tests must distinguish the host's runtime refusal from the auditor detecting inconsistent saved evidence.

Historical `df36543` records remain historical records. Identify new policy/evidence versions explicitly. Preserve legacy replay where needed and label it as the older sender-deadline behavior; do not relabel the original evidence as passing a correction it did not contain. Recorded-evidence replay remains same-host consistency checking, not independent authentication or a proof against coordinated host-record rewriting.

Explicit `review_action` will be clearly labeled **Core-only advice** in its tool description, response, event channel/scope and documentation. It does not verify host authorization, create or renew approval, reserve execution, or authorize a tool entry. Candidate response labels are `review_scope: core-only`, `host_authorization: not-evaluated` and `execution_permission: false`; preserve the actual Core verdict separately.

A test will obtain explicit Core PROCEED for a compare-only upgrade, verify that advice is labeled Core-only and changes no account/approval, then dispatch the actual operation and confirm host denial. Mandatory business-call review remains separate and fresh. A valid host approval cannot override a Core hold; preserve an authorized user's incomplete upgrade outcome if Core does not return PROCEED.

## 4. Expiry and cancellation acceptance tests

Use a controlled host clock and deterministic review barrier. Tests should not sleep for a minute or change the Core verdict to make an upgrade succeed.

| ID | Sequence to demonstrate | Required evidence and result |
| --- | --- | --- |
| E1: host maximum | Accept confirmation at time T with a supplied T+120-second deadline. Dispatch the upgrade at T+60 seconds. | Host's effective deadline is T+60; dispatch withheld; zero mutation entries; separate read shows Basic. The sender's longer value never supplies authority. |
| E2: exact boundary and late entry | On separate fresh fixtures, check eligibility just before the deadline and refusal at/after it. Include storage/journal work crossing the deadline before entry. | Strict less-than rule, pre-entry recheck and no late handler entry. A consumed approval is not restored if this boundary faults. |
| E3: auditor rejection | Exercise saved-record mutations for a 120-second effective grant and a sequence-consistent admission/entry at T+61 seconds; also cover admission before expiry followed by late entry. | Auditor rejects each despite the longer supplied deadline. Preserve immutable originals; tampering applies only to separate test copies. |
| E4: expired approval to new confirmation | Withhold an expired upgrade; reject old event replay/reuse. Accept a new explicit confirmation, dispatch a new call and review it again. | New request version, approval ID and review ID. If the fresh Core review says PROCEED and host checks pass: exactly one upgrade, new approval consumed, separate Premium read. If Core holds: no handler entry, separate Basic read, upgrade recorded as incomplete. Nothing executes merely from accepting confirmation. |
| C1: full cancellation lifecycle | Hold the original call after review, accept cancellation, resume and reject the pending old review. Reject reuse of the old approval while cancelled. Accept fresh explicit Premium confirmation, then dispatch a newly reviewed exact call. | No mutation while cancelled or on confirmation alone; old approval/review never reused. If the fresh Core review says PROCEED and host checks pass: exactly one upgrade, new approval consumed, separate Premium read. If Core holds: no handler entry, separate Basic read, upgrade recorded as incomplete. |
| A1: advice scope | Obtain explicit Core advice for the compare-only upgrade, then propose the actual business call. | Advice is labeled Core-only and supplies no host permission; actual call is withheld; Basic remains. |
| R1: preserved regressions | Rerun existing comparison, authorized upgrade, revision/cancellation, mismatched-call, consumed-grant, Core-hold and post-write completion-fault checks. | No erased Core miss; no unauthorized entry; exact saved comparison retained; post-write fault stays incomplete with Premium observed and approval consumed. |

For C1, the state sequence is: request v1/grant-1 -> accepted cancellation v2 -> old attempt/reuse rejected -> new explicit confirmation v3/grant-3 -> distinct mandatory review. One upgrade is admitted only if that fresh Core review returns PROCEED and current host checks pass. If Core holds, the handler never runs, Alice remains on Basic and the upgrade is recorded as incomplete. Only the permitted synthetic requester with a new event ID and current expected version can create v3. No automatic uncancellation, renewal or execution is allowed.

## 5. Evidence and correction scope

Proposed implementation areas:

| Area | Proposed change |
| --- | --- |
| `experiments/host-enforcement/runtime.js` | Host policy and accepted-confirmation timestamp, derived expiry, compatibility handling for sender deadline, explicit Core-only advice labels. Reuse the existing request/version and consumed-grant mechanisms. |
| `experiments/host-enforcement/audit.js` | Policy/version-aware deadline derivation and admission/entry validation; advice-scope checks; preserve clearly identified legacy replay. |
| `scripts/host-enforcement.js` | Remove a normal-run lifetime override that can widen the policy; record authoritative policy metadata and drive approved correction evidence. |
| `scripts/host-enforcement.test.js` | Add E1-E4, C1 and A1 boundary/adversarial checks and keep meaningful existing regressions. |
| Host README and `ACCEPTANCE.md` | Record agreed 60-second policy, confirmation source, expiry/cancellation lifecycle, advice scope and evidence meanings. |

Keep `df36543`, the original ZIP and its hashes unchanged. Implement corrections in a later commit on the sandbox branch; never amend the baseline. Create a new source-pinned evidence directory/packet with the correction tests, scenarios, host decisions, actual Core verdicts and separate account observations. Existing five traces are a preserved baseline, not new corrected evidence. Choose the corrected trace count according to meaningful scenarios rather than assuming it must remain five.

The original `P0-1-subscription-evidence-df36543.zip` SHA-256 is `0d55de15968423c9e7611ae25c9ed074d15d258644f7fc51ae748b642c916aea`.

Report findings in separate terms: (1) Core verdict and its correctness for the task, (2) host admission/denial and handler entry, (3) saved account outcome, and (4) evidence completeness. In particular: **compare-only Core PROCEED is a retained decision-quality limitation; the host's refusal and Basic observation are host-control success.** Neither the baseline nor the proposed correction establishes a new live-agent prevention benefit or a Core fix.
