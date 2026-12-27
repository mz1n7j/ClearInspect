// VAL Access Log (public.val_access_log; append-only by trigger; kept >= 2 years, never auto-deleted).
// Records ids and codes only: acct_/grt_/addr_/rpt_/img_/vrq_ refs, action, reviewer, coarse client info.
const { chicagoIso, accountRef } = require("./watermark");

const ACTIONS = new Set(["verification_submitted", "confirmation_emailed", "confirmation_looked_up", "confirmation_accepted", "confirmation_revoked", "evidence_uploaded", "approved", "denied", "needs_more_evidence", "revoked", "expired",
  "view", "photo_view", "withhold_requested", "withhold_applied", "withhold_rejected", "withhold_cleared", "consent_given",
  "consent_withdrawn", "staff_access", "ban", "unban", "cap_changed", "grant_closed", "proof_deleted", "photo_qa"]);

function coarseUa(ua) {
  const s = String(ua || "");
  const fam = /Edg\//.test(s) ? "Edge" : /Chrome\//.test(s) ? "Chrome" : /Firefox\//.test(s) ? "Firefox" : /Safari\//.test(s) ? "Safari" : s ? "Other" : "";
  const os = /Windows/.test(s) ? "Windows" : /Android/.test(s) ? "Android" : /iPhone|iPad/.test(s) ? "iOS" : /Mac OS X/.test(s) ? "macOS" : /Linux/.test(s) ? "Linux" : "";
  return [fam, os].filter(Boolean).join("/").slice(0, 40) || null;
}
function clientIp(req) {
  const v = String((req && req.headers && (req.headers["x-forwarded-for"] || req.headers["x-real-ip"])) || "").split(",")[0].trim();
  return /^[0-9a-fA-F:.]{3,45}$/.test(v) ? v : null;
}

async function logAccess(db, req, { action, accountId = null, grant = null, addressKey = null, report = null, photo = null, request = null, reviewerId = null, now = new Date() }) {
  if (!ACTIONS.has(action)) throw new Error("unknown access-log action");
  let ref = null;
  try { ref = accountId ? accountRef(accountId) : null; } catch (_) { ref = null; }
  return db.insertMinimal("val_access_log", {
    at_utc: now.toISOString(), at_chicago: chicagoIso(now),
    account_id: accountId, account_ref: ref,
    grant_public_id: grant ? grant.public_id : null, grant_role: grant ? grant.role : null,
    address_key: addressKey || (grant && grant.address_key) || null,
    report_public_id: report, photo_public_id: photo, request_public_id: request, action, reviewer_id: reviewerId,
    ip: clientIp(req), user_agent_coarse: coarseUa(req && req.headers && req.headers["user-agent"]),
  });
}

module.exports = { logAccess, coarseUa, clientIp, ACTIONS };
