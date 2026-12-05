// api/retention.js — daily Vercel Cron (see vercel.json). Cleans up ABANDONED / FAILED uploads only (orphan photo
// objects never attached to a report; non-approved quarantine ingests). It never deletes report originals,
// report photos, or the identity vault: reports are kept in restricted, encrypted storage (see server/retention.js).
// Auth: Authorization: Bearer ${CRON_SECRET} (Vercel Cron sends it). Fails closed: if CRON_SECRET is unset or
// wrong, nothing runs. Deletes only when RETENTION_ENABLED === "true" (otherwise dry run). No CORS (never called from a browser). Responses contain counts only.
const crypto = require("crypto");
const { runRetention } = require("../server/retention");
const { safeLog } = require("../server/privacy/log");
const { sendError, newRequestId, noStore } = require("../server/http");

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

module.exports = async function handler(req, res) {
  noStore(res);
  const CRON_SECRET = process.env.CRON_SECRET;
  const auth = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || "");
  if (!CRON_SECRET || CRON_SECRET.length < 16 || !safeEqual(auth, `Bearer ${CRON_SECRET}`)) return res.status(401).json({ error: "Unauthorized" });
  if (req.method !== "GET" && req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
  const runId = newRequestId();
  if (!SB || !SK) return sendError(res, 500, "DB_NOT_CONFIGURED", runId);
  const q = req.query || {};
  // Deletion is irreversible. Until RETENTION_ENABLED is exactly "true" (set only after a dry run is reviewed and the
  // owner confirms) the job only reports what it WOULD delete.
  const enabled = process.env.RETENTION_ENABLED === "true";
  const dryRun = !enabled || q.dryRun === "1" || q.dryRun === "true" || (req.body && req.body.dryRun === true);
  try {
    const summary = await runRetention({ SB, SK, dryRun, runId });
    safeLog("info", "retention run", { route: "/api/retention", requestId: runId, status: summary.errors ? 207 : 200, code: summary.errors ? "PARTIAL" : "OK" });
    return res.status(summary.errors ? 207 : 200).json({ ok: !summary.errors, runId, retentionEnabled: enabled, ...summary });
  } catch (_) {
    safeLog("error", "retention run failed", { route: "/api/retention", requestId: runId, code: "RETENTION_FAILED" });
    return sendError(res, 500, "RETENTION_FAILED", runId);
  }
};
