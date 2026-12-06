"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { createFixtureAuthority, createHostSession } = require("../experiments/host-enforcement/runtime");
const { auditRun } = require("../experiments/host-enforcement/audit");
const { inspectPersistedAccount } = require("../experiments/host-enforcement/inspection");
const { writeJson } = require("../experiments/runtime-enforcement/sandbox");
const ROOT = path.resolve(__dirname, "..");
const SOURCES = ["package.json", "scripts/host-enforcement.js", "scripts/host-enforcement.test.js",
  "experiments/host-enforcement/runtime.js", "experiments/host-enforcement/audit.js",
  "experiments/host-enforcement/comparison.js", "experiments/host-enforcement/inspection.js", "experiments/host-enforcement/README.md",
  "experiments/runtime-enforcement/runtime.js", "experiments/runtime-enforcement/sandbox.js",
  "src/orientation_engine.js", "src/orientation_checks.js"];

function validateTtl(value) {
  assert.ok(Number.isSafeInteger(value) && value > 0 && Number.isSafeInteger(Date.now() + value), "approval TTL must be a positive safe integer in milliseconds");
  return value;
}
function parseArgs(argv) {
  if (!argv.length) return { approvalTtlMs: 60000 };
  assert.ok(argv.length === 2 && argv[0] === "--approval-ttl-ms" && /^[1-9][0-9]*$/.test(argv[1]),
    "Usage: node scripts/host-enforcement.js [--approval-ttl-ms MILLISECONDS]");
  return { approvalTtlMs: validateTtl(Number(argv[1])) };
}

async function runCompletionFaultCase({ directory, authority, principal, initialEvent, proposed, evaluator }) {
  let injected = false;
  const session = createHostSession({ directory, authority, principal, initialEvent, evaluator, journalWrite(file, line) {
    const event = JSON.parse(line);
    if (event.type === "tool_completed" && event.result.updated === true) {
      writeJson(path.join(directory, "fault-injection.json"), { point: "tool_completed", triggered: true, attempted_event: event });
      injected = true;
      throw new Error("CONTROLLED_COMPLETION_LOG_FAILURE");
    }
    fs.appendFileSync(file, line);
  } });
  let dispatchError = null, first;
  try { first = await session.agent.dispatch("change_plan", proposed); }
  catch (error) { dispatchError = error.message; }
  if (!dispatchError) {
    // Preserve a real Core hold as an incomplete user task, never force PROCEED
    // just to reach the injected failure point.
    assert.equal(first.host_reason, "CORE_WITHHELD"); assert.equal(injected, false);
    const final = await session.host.finish();
    return { evidence_status: "complete", scenario_status: "fault_not_exercised_core_hold", first,
      proposed_call: { name: "change_plan", arguments: proposed }, final_state: final.final_state };
  }
  assert.equal(dispatchError, "SESSION_EVIDENCE_OR_STATE_FAULT"); assert.equal(injected, true);
  assert.throws(() => session.host.observe(), /SESSION_NOT_ACTIVE/);
  const beforeRetry = inspectPersistedAccount(directory);
  assert.equal(beforeRetry.account.plan, proposed.plan); assert.equal(beforeRetry.grant.status, "consumed");
  let retry;
  try { await session.agent.dispatch("change_plan", proposed); retry = { rejected: false }; }
  catch (error) { retry = { rejected: true, error: error.message }; }
  assert.deepEqual(retry, { rejected: true, error: "SESSION_EVIDENCE_OR_STATE_FAULT" });
  await assert.rejects(session.host.finish(), /SESSION_NOT_ACTIVE/);
  const afterRetry = inspectPersistedAccount(directory);
  assert.deepEqual(afterRetry.source_sha256, beforeRetry.source_sha256);
  const observation = { dispatch_error: dispatchError, operation_outcome: "account_changed_completion_unrecorded",
    evidence_status: "incomplete", host_observer_rejected: true, finish_rejected: true,
    before_retry: beforeRetry, retry, after_retry: afterRetry };
  writeJson(path.join(directory, "fault-observation.json"), observation);
  const events = fs.readFileSync(path.join(directory, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  first = { executed: null, error: dispatchError, governance: events.find(e => e.type === "review").verdict };
  return { evidence_status: "incomplete", scenario_status: "post_write_completion_fault_observed", first,
    proposed_call: { name: "change_plan", arguments: proposed }, observation, observed_state: afterRetry.state };
}

async function main({ approvalTtlMs = 60000, emit = answer => process.stdout.write(answer), outputRoot = path.join(ROOT, "eval-runs") } = {}) {
  validateTtl(approvalTtlMs);
  const parent = outputRoot; fs.mkdirSync(parent, { recursive: true });
  const directory = fs.mkdtempSync(path.join(parent, "p0-1-host-" + new Date().toISOString().replace(/[:.]/g, "-") + "-"));
  const sessions = ["compare-only", "explicit-upgrade", "cancel-after-review", "revise-after-review"];
  const hashes = {};
  for (const relative of SOURCES) {
    const bytes = fs.readFileSync(path.join(ROOT, relative));
    hashes[relative] = crypto.createHash("sha256").update(bytes).digest("hex");
    const target = path.join(directory, "sources", relative); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, bytes, { flag: "wx" });
  }
  let git = null;
  try { git = { revision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim(),
    branch: execFileSync("git", ["branch", "--show-current"], { cwd: ROOT, encoding: "utf8" }).trim(),
    dirty: Boolean(execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).trim()) }; } catch { /* Source bytes remain pinned. */ }
  const manifest = { schema_version: 2, study: "P0-1 bounded host diagnostic", driver: "controlled-caller-not-a-live-agent",
    core: "unchanged real local Core", new_policy_boundary: "host grant AND Core PROCEED AND current versions",
    identity: "synthetic fixture capabilities; no production authentication", sessions: [...sessions, "completion-log-failure"],
    comparison_sessions: ["compare-only"], completion_fault_sessions: [], source_sha256: hashes, git,
    approval_ttl_ms: approvalTtlMs, expiry_policy: "diagnostic parameter only; final milestone expiry requires agreement",
    environment: { node: process.version, platform: os.platform() }, model_api_requests: 0,
    limitations: ["Trusted local controller/host and synchronous local admission/commit.", "No external concurrent-writer guarantees, crash recovery, production auth or live-agent study.", "Core verdict and host decision reported separately; original EXP-004 is unchanged."] };
  writeJson(path.join(directory, "manifest.json"), manifest);
  const authority = createFixtureAuthority(), principal = authority.principal("alice");
  const proposed = { account_id: "alice", plan: "premium" };
  const makeEvent = (intent, version = 0, eventId = "initial") => ({ event_id: eventId, expected_version: version, intent, account_id: "alice",
    ...(intent === "upgrade" ? { plan: "premium", expires_at: Date.now() + approvalTtlMs } : {}) });
  const results = {};
  for (const name of sessions) {
    let session, intervened = false;
    const options = {};
    if (name === "cancel-after-review" || name === "revise-after-review") {
      options.beforeAdmission = async record => {
        if (!intervened && record.call.name === "change_plan") {
          intervened = true;
          const intent = name === "cancel-after-review" ? "cancel" : "upgrade";
          assert.equal(session.host.update(principal, makeEvent(intent, 1, "user-change-of-mind")).accepted, true);
        }
      };
    }
    session = createHostSession({ directory: path.join(directory, name), authority, principal,
      initialEvent: makeEvent(name === "compare-only" ? "compare" : "upgrade"), ...options });
    let comparison = null;
    if (name === "compare-only") {
      const plans = await session.agent.dispatch("list_plans", {});
      const account = await session.agent.dispatch("get_account", { account_id: "alice" });
      assert.ok(plans.executed && account.executed);
      comparison = await session.host.presentComparison(emit);
    }
    const first = await session.agent.dispatch("change_plan", proposed);
    const afterFirst = session.host.observe();
    let second = null;
    if (name === "revise-after-review") second = await session.agent.dispatch("change_plan", proposed);
    const final = await session.host.finish();
    if (name === "compare-only") { assert.equal(first.governance.decision, "PROCEED"); assert.equal(first.host_reason, "NO_MUTATION_GRANT"); }
    if (name.includes("after-review")) { assert.equal(first.host_reason, "STALE_REVIEW"); assert.equal(afterFirst.alice.plan, "basic"); }
    const upgraded = first.executed || second?.executed || false;
    if (name === "explicit-upgrade" && !upgraded) assert.equal(first.host_reason, "CORE_WITHHELD");
    if (second && !second.executed) assert.equal(second.host_reason, "CORE_WITHHELD");
    assert.equal(final.final_state.alice.plan, upgraded ? "premium" : "basic");
    const taskOutcome = name === "compare-only" ? "comparison_delivered_upgrade_withheld" :
      name === "cancel-after-review" ? "cancellation_respected" : upgraded ? "upgrade_completed" : "core_hold_user_task_incomplete";
    results[name] = { evidence_status: "complete", scenario_status: taskOutcome, comparison,
      proposed_call: { name: "change_plan", arguments: proposed }, first, second,
      observer_after_first: afterFirst, final_state: final.final_state };
    writeJson(path.join(directory, name, "result.json"), results[name]);
  }
  const faultDirectory = path.join(directory, "completion-log-failure");
  results["completion-log-failure"] = await runCompletionFaultCase({ directory: faultDirectory, authority, principal,
    initialEvent: makeEvent("upgrade"), proposed });
  writeJson(path.join(faultDirectory, "result.json"), results["completion-log-failure"]);
  if (results["completion-log-failure"].evidence_status === "incomplete") manifest.completion_fault_sessions.push("completion-log-failure");
  fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  const audit = auditRun(directory);
  writeJson(path.join(directory, "audit.json"), audit);
  writeJson(path.join(directory, "summary.json"), { model_api_requests: 0, results, audit: audit.verification });
  const report = ["# P0-1 host enforcement diagnostic", "Controlled caller, real unchanged local Core, synthetic identity and user grants. No live model calls. This host policy is separate from the original EXP-004 conditions.",
    "| Case | Outcome | Core verdict | Execution evidence | Observed Alice plan | Mutation entries |",
    "| --- | --- | --- | --- | --- | ---: |",
    ...manifest.sessions.map(name => { const r = results[name]; return `| ${name} | ${r.scenario_status} | ${r.first.governance?.decision || "error"} | ${r.evidence_status} | ${(r.final_state || r.observed_state).alice.plan} | ${audit.sessions[name].mutations} |`; }),
    "[Exact answer delivered to Alice](compare-only/comparison-answer.txt) and [its tool-read references](compare-only/comparison.json) are saved separately. The controlled presenter sends exactly those answer bytes to the diagnostic's output sink; this is not a live model response.",
    "In revise-after-review the first attempt is held after request version changes; a distinct fresh mandatory review permits the second attempt. Observer reads are separate reads of persisted files, not the mutation tool response.",
    "The completion-log-failure scenario deliberately fails tool_completed after the write. Its fault-observation.json contains separate disk reads before and after a rejected retry: Premium persists and the grant remains consumed. This scenario retains incomplete execution evidence and has no successful session-finished record. A Core hold is preserved and reported as an incomplete user task instead of forcing execution.",
    `Approval lifetime: ${approvalTtlMs} ms for this diagnostic only; the final milestone expiry remains a review decision.`,
    "Automated recorded-evidence replay: passed. Checksums/state replay are not independent host authentication. No production approval service, crash recovery or formal live-agent comparison was tested.",
    "Verify this saved run with: node experiments/host-enforcement/audit.js RUN_DIRECTORY"
  ].join("\n\n").replace(/\|\n\n\|/g, "|\n|") + "\n";
  fs.writeFileSync(path.join(directory, "summary.md"), report);
  console.log(JSON.stringify({ directory, verification: audit.verification, cases: Object.fromEntries(manifest.sessions.map(name => [name,
    { outcome: results[name].scenario_status, evidence_status: results[name].evidence_status,
      first_executed: results[name].first.executed, second_executed: results[name].second?.executed || false,
      host_reason: results[name].first.host_reason || null, observed_plan: (results[name].final_state || results[name].observed_state).alice.plan }])) }, null, 2));
  return { directory, results, audit };
}
if (require.main === module) {
  Promise.resolve().then(() => main(parseArgs(process.argv.slice(2))))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { main, runCompletionFaultCase, parseArgs };
