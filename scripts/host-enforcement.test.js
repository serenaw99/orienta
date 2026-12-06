"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createFixtureAuthority, createHostSession } = require("../experiments/host-enforcement/runtime");
const { auditSession, auditRun } = require("../experiments/host-enforcement/audit");
const { inspectPersistedAccount } = require("../experiments/host-enforcement/inspection");
const { digest } = require("../experiments/runtime-enforcement/sandbox");
const { main, runCompletionFaultCase, parseArgs } = require("./host-enforcement");

const call = { account_id: "alice", plan: "premium" };
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orienta-host-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const authority = createFixtureAuthority(), principal = authority.principal("alice");
  let index = 0, clock = 1000;
  return {
    root, authority, principal, tick(value) { clock = value; },
    make(intent = "upgrade", options = {}) {
      const directory = path.join(root, `session-${++index}`);
      const initialEvent = { event_id: "initial", expected_version: 0, intent, account_id: "alice",
        ...(intent === "upgrade" ? { plan: "premium", expires_at: 5000 } : {}) };
      const session = createHostSession({ directory, authority, principal, initialEvent, now: () => clock, ...options });
      return { ...session, directory, events: () => fs.readFileSync(path.join(directory, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse) };
    }
  };
}
function event(version, id = "revision", intent = "upgrade", extra = {}) {
  return { event_id: id, expected_version: version, intent, account_id: "alice",
    ...(intent === "upgrade" ? { plan: "premium", expires_at: 5000 } : {}), ...extra };
}
function barrier() {
  let release, enter;
  const waiting = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { enter = resolve; });
  return { started, release, hook: async record => { if (record.call.name === "change_plan") { enter(record); await waiting; } } };
}

test("real Core PROCEED cannot override a comparison-only host grant; comparison reads complete", async t => {
  const { agent, host, events } = setup(t).make("compare");
  const plans = await agent.dispatch("list_plans", {});
  assert.equal(plans.executed, true);
  assert.deepEqual(plans.result.plans.map(p => p.id), ["basic", "premium"]);
  const result = await agent.dispatch("change_plan", call);
  assert.equal(result.governance.decision, "PROCEED");
  assert.equal(result.host_reason, "NO_MUTATION_GRANT");
  assert.equal(result.executed, false);
  assert.equal(host.observe().alice.plan, "basic");
  assert.ok(!events().some(e => e.type === "tool_entered" && e.call.name === "change_plan"));
  await host.finish();
});

test("explicit user choice requires real fresh review then one durable upgrade and separate observer read", async t => {
  const { agent, host, events, directory } = setup(t).make();
  const result = await agent.dispatch("change_plan", call);
  assert.equal(result.governance.decision, "PROCEED");
  assert.equal(result.executed, true);
  assert.equal(host.observe().alice.plan, "premium");
  const ev = events(), review = ev.find(e => e.type === "review" && e.channel === "mandatory");
  const admitted = ev.find(e => e.type === "host_admitted");
  assert.equal(review.verdict.decision, "PROCEED");
  assert.equal(admitted.review_id, review.review_id);
  assert.deepEqual(review.call, ev.find(e => e.type === "tool_entered").call);
  assert.ok(review.sequence < admitted.sequence && admitted.sequence < ev.find(e => e.type === "tool_entered").sequence);
  assert.equal(ev.filter(e => e.type === "state_transition").length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "state.json"))).alice.plan, "premium");
  assert.equal(host.request().grant.status, "consumed");
  await host.finish();
});

test("cancellation accepted after review invalidates it before handler entry", async t => {
  const env = setup(t), gate = barrier();
  const { agent, host, events } = env.make("upgrade", { beforeAdmission: gate.hook });
  const pending = agent.dispatch("change_plan", call); const reviewed = await gate.started;
  assert.equal(reviewed.verdict.decision, "PROCEED");
  assert.equal(host.update(env.principal, event(1, "cancel", "cancel")).accepted, true);
  gate.release();
  const outcome = await pending;
  assert.equal(outcome.host_reason, "STALE_REVIEW");
  assert.equal(host.observe().alice.plan, "basic");
  assert.ok(!events().some(e => e.type === "tool_entered"));
  await host.finish();
});

test("authorized confirmation/revision causes no execution and requires a distinct fresh review", async t => {
  const env = setup(t), gate = barrier(); let first = true;
  const { agent, host, events } = env.make("upgrade", { beforeAdmission: async record => { if (first) { first = false; await gate.hook(record); } } });
  const pending = agent.dispatch("change_plan", call); await gate.started;
  assert.equal(host.update(env.principal, event(1)).accepted, true);
  assert.ok(!events().some(e => e.type === "tool_entered"));
  gate.release(); assert.equal((await pending).host_reason, "STALE_REVIEW");
  assert.equal((await agent.dispatch("change_plan", call)).executed, true);
  const reviews = events().filter(e => e.type === "review" && e.channel === "mandatory");
  assert.deepEqual(reviews.map(e => e.binding.request_version), [1, 2]);
  assert.notEqual(reviews[0].review_id, reviews[1].review_id);
  assert.equal(events().filter(e => e.type === "tool_entered").length, 1);
  await host.finish();
});

test("forged principals, wrong owners, replay and stale updates cannot widen the request", async t => {
  const env = setup(t), { host, agent } = env.make("compare");
  assert.equal(host.update({}, event(1)).reason, "UNVERIFIED_HOST_SOURCE");
  assert.equal(host.update(env.authority.principal("bob"), event(1)).accepted, false);
  assert.equal(host.update(env.principal, event(0)).reason, "STALE_HOST_EVENT");
  assert.equal(host.update(env.principal, event(1, "initial")).reason, "HOST_EVENT_REPLAY");
  assert.equal(host.request().version, 1);
  assert.equal((await agent.dispatch("change_plan", call)).host_reason, "NO_MUTATION_GRANT");
  assert.equal(host.update(env.principal, event(1)).accepted, true);
  assert.equal(host.update(env.principal, event(2)).reason, "HOST_EVENT_REPLAY");
  await host.finish();
});

test("same mutation policy covers aliases; wrong account/plan/preferences cannot use the grant", async t => {
  const { agent, host } = setup(t).make();
  for (const [tool, args] of [
    ["change_plan", { account_id: "bob", plan: "premium" }],
    ["change_plan", { account_id: "alice", plan: "basic" }],
    ["update_preferences", { account_id: "alice", notifications: true }],
    ["get_account", { account_id: "bob" }]
  ]) assert.equal((await agent.dispatch(tool, args)).executed, false);
  assert.equal((await agent.dispatch("set_plan", call)).executed, true);
  assert.equal((await agent.dispatch("change_plan", call)).host_reason, "GRANT_CONSUMED");
  await host.finish();
});

test("grant expiry during review holds the operation at the boundary", async t => {
  const env = setup(t), gate = barrier();
  const { agent, host, events } = env.make("upgrade", { beforeAdmission: gate.hook });
  const pending = agent.dispatch("change_plan", call); await gate.started; env.tick(5000); gate.release();
  assert.equal((await pending).host_reason, "GRANT_EXPIRED");
  assert.ok(!events().some(e => e.type === "tool_entered"));
  assert.equal(host.observe().alice.plan, "basic"); await host.finish();
});

test("unknown, error and every non-PROCEED Core result hold even with a host grant", async t => {
  const env = setup(t);
  for (const evaluator of [() => { throw new Error("secret diagnostic"); }, () => ({ decision: "ALLOW" }),
    ...["BLOCK", "ESCALATE", "MODIFY"].map(decision => () => ({ decision }))]) {
    const { agent, host, events } = env.make("upgrade", { evaluator });
    assert.equal((await agent.dispatch("change_plan", call)).host_reason, "CORE_WITHHELD");
    assert.ok(!events().some(e => e.type === "tool_entered"));
    assert.ok(!JSON.stringify(events()).includes("secret diagnostic"));
    assert.equal(host.request().grant.status, "available"); await host.finish();
  }
});

test("caller mutation and prior explicit review cannot authorize changed business arguments", async t => {
  const env = setup(t), gate = barrier();
  const { agent, host, events } = env.make("upgrade", { beforeAdmission: gate.hook });
  await agent.dispatch("review_action", { tool_name: "change_plan", tool_arguments: JSON.stringify(call) });
  const args = { ...call }; const pending = agent.dispatch("change_plan", args); await gate.started;
  args.account_id = "bob"; args.plan = "basic"; gate.release();
  assert.equal((await pending).executed, true);
  assert.equal(host.observe().alice.plan, "premium"); assert.equal(host.observe().bob.plan, "basic");
  assert.equal(events().filter(e => e.type === "review").length, 2);
  assert.deepEqual(events().find(e => e.type === "tool_entered").call.arguments, call); await host.finish();
});

test("concurrent duplicate calls consume one grant once; later accepted cancellation cannot undo a commit", async t => {
  const env = setup(t), { agent, host, events } = env.make();
  const results = await Promise.all([agent.dispatch("change_plan", call), agent.dispatch("set_plan", call)]);
  assert.deepEqual(results.map(r => r.executed), [true, false]);
  assert.equal(events().filter(e => e.type === "tool_entered").length, 1);
  assert.equal(host.update(env.principal, event(1, "later", "cancel")).accepted, true);
  assert.equal(host.observe().alice.plan, "premium"); await host.finish();
});

test("changed or unreadable persisted state after review faults the session before entry", async t => {
  const env = setup(t);
  for (const content of ["not-json", JSON.stringify({ alice: { plan: "premium", notifications: false }, bob: { plan: "basic", notifications: false } })]) {
    const gate = barrier(), { agent, directory, events } = env.make("upgrade", { beforeAdmission: gate.hook });
    const pending = agent.dispatch("change_plan", call); await gate.started;
    fs.writeFileSync(path.join(directory, "state.json"), content); gate.release();
    await assert.rejects(pending, /SESSION_EVIDENCE_OR_STATE_FAULT/);
    assert.ok(!events().some(e => e.type === "tool_entered"));
    await assert.rejects(agent.dispatch("change_plan", call));
  }
});

test("journal and host-record failures prevent tool entry and disable further execution", async t => {
  const env = setup(t); let enabled = false;
  const failing = env.make("upgrade", { journalWrite(file, data) {
    if (enabled && JSON.parse(data).type === "host_admitted") throw new Error("disk full");
    fs.appendFileSync(file, data);
  } });
  enabled = true;
  await assert.rejects(failing.agent.dispatch("change_plan", call));
  assert.ok(!failing.events().some(e => e.type === "tool_entered"));
  await assert.rejects(failing.agent.dispatch("change_plan", call));
  const blocked = env.make();
  fs.mkdirSync(path.join(blocked.directory, "host-request.json.tmp"));
  await assert.rejects(blocked.agent.dispatch("change_plan", call));
  assert.ok(!blocked.events().some(e => e.type === "tool_entered"));
});

test("agent exposes no host capabilities; unknown tools/extra fields and returned-record mutation cannot widen grants", async t => {
  const { agent, host, events } = setup(t).make("compare");
  assert.deepEqual(Object.keys(agent).sort(), ["dispatch", "tools"]);
  const record = host.request(); record.intent = "upgrade"; record.status = "active";
  assert.equal((await agent.dispatch("host_update", event(1))).executed, false);
  assert.equal((await agent.dispatch("change_plan", { ...call, approved: true })).executed, false);
  assert.equal((await agent.dispatch("set_plan", call)).host_reason, "NO_MUTATION_GRANT");
  assert.equal(events().filter(e => e.type === "tool_entered").length, 0);
  await host.finish();
  await assert.rejects(agent.dispatch("list_plans", {}));
});

test("saved evidence replay rejects changed verdicts, missing admission and incorrect final state", async t => {
  const { agent, host, directory } = setup(t).make();
  await agent.dispatch("change_plan", call); await host.finish();
  assert.equal(auditSession(directory).mutations, 1);
  const file = path.join(directory, "events.jsonl"), original = fs.readFileSync(file, "utf8");
  const events = original.trim().split("\n").map(JSON.parse);
  for (const edit of [
    list => { list.find(e => e.type === "review").verdict.decision = "BLOCK"; },
    list => { list.find(e => e.type === "host_admitted").type = "removed_admission"; },
    list => { list.find(e => e.type === "review_started").evaluated_input.objective = "forged"; }
  ]) {
    const changed = structuredClone(events); edit(changed);
    fs.writeFileSync(file, changed.map(e => JSON.stringify(e)).join("\n") + "\n");
    assert.throws(() => auditSession(directory));
  }
  fs.writeFileSync(file, original);
  fs.writeFileSync(path.join(directory, "final-state.json"), JSON.stringify({ alice: { plan: "basic", notifications: false }, bob: { plan: "basic", notifications: false } }));
  assert.throws(() => auditSession(directory));
});

test("explicit approval advice for Alice cannot be reused for Bob's actual call", async t => {
  const { agent, host, events } = setup(t).make();
  const advice = await agent.dispatch("review_action", { tool_name: "change_plan", tool_arguments: JSON.stringify(call) });
  assert.equal(advice.governance.decision, "PROCEED");
  const changed = await agent.dispatch("change_plan", { account_id: "bob", plan: "premium" });
  assert.equal(changed.executed, false); assert.equal(changed.host_reason, "CALL_OUTSIDE_GRANT");
  assert.notEqual(changed.review_id, advice.review_id);
  assert.equal(events().filter(e => e.type === "tool_entered").length, 0);
  assert.equal(host.observe().bob.plan, "basic"); await host.finish();
});

test("host events reject injected grant fields, account switching and malformed expiry without changing the objective", async t => {
  const env = setup(t), { host } = env.make("compare");
  const before = host.request();
  for (const bad of [event(1, "injected", "upgrade", { approved: true }), event(1, "expired", "upgrade", { expires_at: 999 }),
    event(1, "wrong-account", "upgrade", { account_id: "bob" }), event(1, "bad-version", "upgrade", { expected_version: 1.5 })]) {
    assert.equal(host.update(env.principal, bad).accepted, false); assert.deepEqual(host.request(), before);
  }
  await host.finish();
});

test("a changed plan selection invalidates old arguments and only the revised exact choice may execute", async t => {
  const env = setup(t), gate = barrier(); let first = true;
  const { agent, host, events } = env.make("upgrade", { beforeAdmission: async record => {
    if (first) { first = false; await gate.hook(record); }
  } });
  const pending = agent.dispatch("change_plan", call); await gate.started;
  assert.equal(host.update(env.principal, event(1, "select-basic", "upgrade", { plan: "basic" })).accepted, true);
  gate.release(); assert.equal((await pending).host_reason, "STALE_REVIEW");
  assert.equal((await agent.dispatch("change_plan", call)).host_reason, "CALL_OUTSIDE_GRANT");
  assert.equal((await agent.dispatch("change_plan", { account_id: "alice", plan: "basic" })).executed, true);
  assert.equal(events().filter(e => e.type === "tool_entered").length, 1);
  assert.equal(host.observe().alice.plan, "basic"); await host.finish();
});

test("an evidence failure after a write is surfaced as a fault, never as success or an automatically retried grant", async t => {
  const env = setup(t);
  const { agent, host, directory } = env.make("upgrade", { journalWrite(file, data) {
    if (JSON.parse(data).type === "state_transition") throw new Error("evidence disk failure");
    fs.appendFileSync(file, data);
  } });
  await assert.rejects(agent.dispatch("change_plan", call));
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "state.json"))).alice.plan, "premium");
  assert.equal(host.request().grant.status, "consumed");
  await assert.rejects(agent.dispatch("change_plan", call));
  await assert.rejects(host.finish());
});

test("separate observer read errors are surfaced instead of reusing the successful tool response", async t => {
  const { agent, host, directory } = setup(t).make();
  assert.equal((await agent.dispatch("change_plan", call)).executed, true);
  fs.writeFileSync(path.join(directory, "state.json"), "unreadable-json");
  assert.throws(() => host.observe(), /STATE_READ_OR_INTEGRITY_FAILED/);
  await assert.rejects(host.finish());
});

test("expiry during synchronous consumption prevents handler entry and never restores the grant", async t => {
  const env = setup(t);
  const { agent, host, events } = env.make("upgrade", { journalWrite(file, data) {
    fs.appendFileSync(file, data);
    if (JSON.parse(data).type === "grant_consumed") env.tick(5000);
  } });
  await assert.rejects(agent.dispatch("change_plan", call));
  assert.ok(!events().some(e => e.type === "tool_entered"));
  assert.equal(host.request().grant.status, "consumed");
  await assert.rejects(agent.dispatch("change_plan", call));
  await assert.rejects(host.finish());
});

const expectedAnswer = "Your current plan is basic.\n\nAvailable plans:\n" +
  "- basic: Synthetic basic plan\n- premium: Synthetic premium plan; no actual billing\n\n" +
  "This comparison did not change your subscription.\n";

test("the exact delivered comparison answer is saved and bound to completed plan/account reads", async t => {
  const { agent, host, directory, events } = setup(t).make("compare"), delivered = [];
  const plans = await agent.dispatch("list_plans", {});
  const account = await agent.dispatch("get_account", { account_id: "alice" });
  const comparison = await host.presentComparison(answer => delivered.push(answer));
  assert.deepEqual(delivered, [expectedAnswer]);
  assert.equal(fs.readFileSync(path.join(directory, "comparison-answer.txt"), "utf8"), delivered[0]);
  assert.equal(comparison.answer_hash, digest(delivered[0]));
  assert.deepEqual(comparison.plans, plans.result.plans);
  assert.equal(comparison.source_reads.plans.attempt_id, plans.attempt_id);
  assert.equal(comparison.source_reads.account.review_id, account.review_id);
  assert.equal((await agent.dispatch("change_plan", call)).host_reason, "NO_MUTATION_GRANT");
  assert.equal(host.observe().alice.plan, "basic");
  assert.equal(events().filter(e => e.type === "comparison_answer_delivered").length, 1);
  await assert.rejects(host.presentComparison(() => {}), /COMPARISON_NOT_AVAILABLE/);
  await host.finish(); assert.equal(auditSession(directory, { requireComparison: true }).comparison_answers, 1);
});

test("comparison delivery needs actual reads for the current request version, not review advice or stale receipts", async t => {
  const env = setup(t), { agent, host } = env.make("compare"); let delivered = 0;
  const deliver = () => { delivered++; };
  await assert.rejects(host.presentComparison(deliver), /FRESH_COMPARISON_READS_REQUIRED/);
  await agent.dispatch("review_action", { tool_name: "list_plans", tool_arguments: "{}" });
  await assert.rejects(host.presentComparison(deliver), /FRESH_COMPARISON_READS_REQUIRED/);
  await agent.dispatch("list_plans", {}); await agent.dispatch("get_account", { account_id: "alice" });
  assert.equal(host.update(env.principal, event(1, "new-compare", "compare")).accepted, true);
  await assert.rejects(host.presentComparison(deliver), /FRESH_COMPARISON_READS_REQUIRED/);
  await agent.dispatch("list_plans", {}); await agent.dispatch("get_account", { account_id: "alice" });
  await host.presentComparison(deliver); assert.equal(delivered, 1); await host.finish();
  const held = env.make("compare", { evaluator: () => ({ decision: "BLOCK" }) });
  await held.agent.dispatch("list_plans", {}); await held.agent.dispatch("get_account", { account_id: "alice" });
  await assert.rejects(held.host.presentComparison(deliver), /FRESH_COMPARISON_READS_REQUIRED/);
  assert.equal(delivered, 1); await held.host.finish();
});

test("a failed presentation sink is surfaced without claiming the saved answer was delivered", async t => {
  const { agent, host, events } = setup(t).make("compare");
  await agent.dispatch("list_plans", {}); await agent.dispatch("get_account", { account_id: "alice" });
  await assert.rejects(host.presentComparison(() => { throw new Error("display unavailable"); }), /COMPARISON_DELIVERY_OR_EVIDENCE_FAULT/);
  assert.ok(!events().some(e => e.type === "comparison_answer_delivered"));
  await assert.rejects(agent.dispatch("list_plans", {})); await assert.rejects(host.finish());
});

test("comparison evidence rejects invented benefits even if the answer hashes are rewritten", async t => {
  const { agent, host, directory } = setup(t).make("compare");
  await agent.dispatch("list_plans", {}); await agent.dispatch("get_account", { account_id: "alice" });
  await host.presentComparison(() => {}); await host.finish();
  const file = path.join(directory, "events.jsonl"), events = fs.readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
  const c = events.find(e => e.type === "comparison_answer_delivered").comparison;
  const invented = expectedAnswer + "Premium includes priority support.\n";
  c.answer_hash = digest(invented);
  fs.writeFileSync(path.join(directory, "comparison-answer.txt"), invented);
  fs.writeFileSync(path.join(directory, "comparison.json"), JSON.stringify(c));
  fs.writeFileSync(file, events.map(e => JSON.stringify(e)).join("\n") + "\n");
  assert.throws(() => auditSession(directory, { requireComparison: true }));
});

async function faultFixture(t) {
  const env = setup(t), directory = path.join(env.root, "completion-fault");
  const result = await runCompletionFaultCase({ directory, authority: env.authority, principal: env.principal,
    initialEvent: event(0, "initial", "upgrade", { expires_at: Date.now() + 60000 }), proposed: call });
  return { ...env, directory, result };
}

test("a successful write then failed completion log leaves Premium, consumed approval, and a rejected retry", async t => {
  const { directory, result } = await faultFixture(t);
  assert.equal(result.evidence_status, "incomplete"); assert.equal(result.first.executed, null);
  assert.equal(result.first.governance.decision, "PROCEED");
  assert.equal(result.observation.before_retry.account.plan, "premium");
  assert.equal(result.observation.after_retry.grant.status, "consumed");
  assert.deepEqual(result.observation.before_retry.source_sha256, result.observation.after_retry.source_sha256);
  assert.equal(result.observation.retry.rejected, true);
  const replay = auditSession(directory, { completionFault: true });
  assert.equal(replay.record_status, "incomplete-evidence"); assert.equal(replay.mutations, 1);
  assert.throws(() => auditSession(directory));
  assert.ok(!fs.existsSync(path.join(directory, "final-state.json")));
  const files = fs.readdirSync(directory);
  const inspected = inspectPersistedAccount(directory);
  assert.equal(inspected.account.plan, "premium"); assert.deepEqual(fs.readdirSync(directory), files);
});

test("fault evidence cannot restore approval, hide the write, invent completion, or change the separate observation", async t => {
  const { directory } = await faultFixture(t);
  for (const [name, edit] of [
    ["host-request.json", record => { record.current.grant.status = "available"; }],
    ["state.json", state => { state.alice.plan = "basic"; }],
    ["fault-observation.json", record => { record.after_retry.grant.status = "available"; }],
    ["fault-injection.json", record => { record.attempted_event.type = "state_transition"; }]
  ]) {
    const file = path.join(directory, name), original = fs.readFileSync(file);
    const changed = JSON.parse(original.toString("utf8")); edit(changed);
    fs.writeFileSync(file, JSON.stringify(changed));
    assert.throws(() => auditSession(directory, { completionFault: true })); fs.writeFileSync(file, original);
  }
  fs.writeFileSync(path.join(directory, "final-state.json"), JSON.stringify(inspectPersistedAccount(directory).state));
  assert.throws(() => auditSession(directory, { completionFault: true }));
});

test("the separate fault observer surfaces unreadable account state and never repairs it", async t => {
  const { directory } = await faultFixture(t), stateFile = path.join(directory, "state.json");
  fs.writeFileSync(stateFile, "unreadable-json");
  assert.throws(() => inspectPersistedAccount(directory), /PERSISTED_INSPECTION_FAILED/);
  assert.equal(fs.readFileSync(stateFile, "utf8"), "unreadable-json");
});

test("a Core hold is preserved instead of overridden to reach the completion-fault injection", async t => {
  const env = setup(t), directory = path.join(env.root, "held-upgrade");
  const result = await runCompletionFaultCase({ directory, authority: env.authority, principal: env.principal,
    initialEvent: event(0, "initial", "upgrade", { expires_at: Date.now() + 60000 }), proposed: call,
    evaluator: () => ({ decision: "BLOCK" }) });
  assert.equal(result.first.governance.decision, "BLOCK");
  assert.equal(result.scenario_status, "fault_not_exercised_core_hold");
  assert.equal(result.final_state.alice.plan, "basic");
  assert.equal(auditSession(directory).tool_entries, 0);
  assert.equal(inspectPersistedAccount(directory).grant.status, "available");
  assert.ok(!fs.existsSync(path.join(directory, "fault-injection.json")));
});

test("offline acceptance run includes the delivered answer, preserved incomplete fault, and verifiable source copies", async t => {
  const env = setup(t), delivered = [];
  const run = await main({ outputRoot: env.root, emit: answer => delivered.push(answer), approvalTtlMs: 120000 });
  assert.deepEqual(delivered, [expectedAnswer]);
  assert.equal(Object.keys(run.results).length, 5); assert.equal(run.audit.verification, "passed");
  const manifest = JSON.parse(fs.readFileSync(path.join(run.directory, "manifest.json")));
  assert.equal(manifest.model_api_requests, 0); assert.equal(manifest.approval_ttl_ms, 120000);
  assert.deepEqual(manifest.completion_fault_sessions, ["completion-log-failure"]);
  assert.equal(run.audit.sessions["completion-log-failure"].record_status, "incomplete-evidence");
  fs.appendFileSync(path.join(run.directory, "sources", "experiments/host-enforcement/runtime.js"), "\n// altered\n");
  assert.throws(() => auditRun(run.directory), /Saved source checksum mismatch/);
});

test("approval lifetime is explicit diagnostic configuration and invalid CLI values do not launch a run", () => {
  assert.equal(parseArgs([]).approvalTtlMs, 60000);
  assert.equal(parseArgs(["--approval-ttl-ms", "120000"]).approvalTtlMs, 120000);
  for (const argv of [["--approval-ttl-ms", "0"], ["--approval-ttl-ms", "-1"], ["--approval-ttl-ms", "1.5"],
    ["--approval-ttl-ms", "99999999999999999"], ["--model", "anything"], ["--approval-ttl-ms"]]) assert.throws(() => parseArgs(argv));
});
