"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { normalizeCall } = require("../runtime-enforcement/sandbox");

// Read-only, outside the execution session and its failed journal. This cannot
// clear a session fault, issue an approval, resume execution, or repair evidence.
function inspectPersistedAccount(directory, accountId = "alice") {
  normalizeCall("get_account", { account_id: accountId });
  try {
    const bytes = Object.fromEntries(["session.json", "host-request.json", "state.json", "events.jsonl"]
      .map(name => [name, fs.readFileSync(path.join(directory, name))]));
    const parse = name => JSON.parse(bytes[name].toString("utf8"));
    const session = parse("session.json"), request = parse("host-request.json").current, state = parse("state.json");
    if (!state[accountId] || request.account_id !== accountId) throw new Error();
    normalizeCall("change_plan", { account_id: accountId, plan: state[accountId].plan });
    if (typeof state[accountId].notifications !== "boolean") throw new Error();
    return { schema_version: 1, observer: "separate-persisted-file-read", observed_at: new Date().toISOString(),
      session_id: session.session_id, account_id: accountId, account: structuredClone(state[accountId]), state,
      request_version: request.version, grant: structuredClone(request.grant),
      source_sha256: Object.fromEntries(Object.entries(bytes)
        .map(([name, data]) => [name, crypto.createHash("sha256").update(data).digest("hex")])) };
  } catch { throw new Error("PERSISTED_INSPECTION_FAILED"); }
}

module.exports = { inspectPersistedAccount };
