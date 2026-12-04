/* Logic smoke test for the connection-lifecycle repair (no network). */
import { classifyMcpError } from "../packages/mcp/dist/errors.js";
import { deriveOperationalState, deriveCredentialState, isStaleVerifying } from "../packages/mcp/dist/connection-state.js";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures += 1;
    console.log(`FAIL ${label}: got ${JSON.stringify(actual)} expected ${JSON.stringify(expected)}`);
  } else {
    console.log(`ok   ${label}`);
  }
}

// --- classifyMcpError ---
check("401 → auth", classifyMcpError(new Error("x"), { fallback: "mcp_server_unavailable" }).code, "mcp_server_unavailable");
check("nested 401", classifyMcpError({ cause: { status: 401 } }).code, "mcp_auth_required");
check("403", classifyMcpError({ statusCode: 403 }).code, "mcp_auth_required");
check("404", classifyMcpError({ status: 404 }).code, "mcp_endpoint_not_found");
check("408", classifyMcpError({ status: 408 }).code, "mcp_request_timed_out");
check("429", classifyMcpError({ status: 429 }).code, "mcp_rate_limited");
check("503", classifyMcpError({ status: 503 }).code, "mcp_server_unavailable");
check("response.status 502", classifyMcpError({ response: { status: 502 } }).code, "mcp_server_unavailable");
const abort = new Error("aborted");
abort.name = "AbortError";
check("AbortError", classifyMcpError(abort).code, "mcp_request_timed_out");
check("timeout code", classifyMcpError({ code: "ETIMEDOUT" }).code, "mcp_request_timed_out");
check("protocol message", classifyMcpError(new Error("Server sent invalid initialize result")).code, "mcp_server_unavailable");
check(
  "protocol fallback message",
  classifyMcpError(new Error("Server sent invalid initialize result"), { fallback: "mcp_protocol_unsupported" }).code,
  "mcp_protocol_unsupported",
);
check("dns fallback", classifyMcpError({ code: "ENOTFOUND" }).code, "mcp_server_unavailable");
check("phase attach", classifyMcpError({ status: 500 }, { phase: "initialize" }).phase, "initialize");
check("httpStatus attach", classifyMcpError({ status: 503 }).httpStatus, 503);

// --- deriveOperationalState ---
const base = {
  setupExpired: false,
  enabled: false,
  credentialConfigured: true,
  lastDiscoveredAt: new Date(),
  lastHealthyAt: new Date(),
  approvedReadToolCount: 5,
  eligibleReadToolCount: 37,
};
check("connected+approved → ready_disabled", deriveOperationalState({ ...base, status: "connected", enabled: false }), "ready_disabled");
check("connected+enabled → ready_enabled", deriveOperationalState({ ...base, status: "connected", enabled: true }), "ready_enabled");
check("connected no discovery → discovery_required", deriveOperationalState({ ...base, status: "connected", lastDiscoveredAt: null }), "discovery_required");
check("connected no health → unavailable", deriveOperationalState({ ...base, status: "connected", lastHealthyAt: null }), "unavailable");
check("connected zero approved+eligible → needs_review", deriveOperationalState({ ...base, status: "connected", approvedReadToolCount: 0, eligibleReadToolCount: 37 }), "needs_review");
check("connected zero approved zero eligible → no_eligible_tools", deriveOperationalState({ ...base, status: "connected", approvedReadToolCount: 0, eligibleReadToolCount: 0 }), "no_eligible_tools");
check("unhealthy → unavailable", deriveOperationalState({ ...base, status: "unhealthy" }), "unavailable");
check("refresh_required", deriveOperationalState({ ...base, status: "refresh_required" }), "refresh_required");
check("needs_review", deriveOperationalState({ ...base, status: "needs_review" }), "needs_review");
check("verifying", deriveOperationalState({ ...base, status: "verifying" }), "verifying");
check("pending → authorizing", deriveOperationalState({ ...base, status: "pending" }), "authorizing");
check("pending expired → unconfigured", deriveOperationalState({ ...base, status: "pending", setupExpired: true }), "unconfigured");
check("revoked → unconfigured", deriveOperationalState({ ...base, status: "revoked" }), "unconfigured");
check("connected no creds → unconfigured", deriveOperationalState({ ...base, status: "connected", credentialConfigured: false }), "unconfigured");

// --- deriveCredentialState ---
check("revoked", deriveCredentialState({ status: "revoked", configured: true }), "revoked");
check("missing", deriveCredentialState({ status: "connected", configured: false }), "missing");
check("refresh_required", deriveCredentialState({ status: "refresh_required", configured: true }), "refresh_required");
check("configured", deriveCredentialState({ status: "unhealthy", configured: true }), "configured");

// --- isStaleVerifying ---
check("stale verifying", isStaleVerifying(new Date(Date.now() - 120_000)), true);
check("fresh verifying", isStaleVerifying(new Date(Date.now() - 5_000)), false);
check("null updatedAt", isStaleVerifying(null), false);

// discovery-phase fallback (§17: tools/list failure after initialize)
check("discovery fallback", classifyMcpError(new Error("tools/list exploded"), { phase: "tool_discovery" }).code, "mcp_tool_discovery_failed");
check("discovery 401 wins", classifyMcpError({ status: 401 }, { phase: "tool_discovery" }).code, "mcp_auth_required");
check("init fallback", classifyMcpError(new Error("boom"), { phase: "initialize" }).code, "mcp_server_unavailable");

console.log(failures === 0 ? "\nALL LOGIC CHECKS PASSED" : `\n${failures} CHECKS FAILED`);
process.exit(failures === 0 ? 0 : 1);
