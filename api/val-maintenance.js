// Daily VAL maintenance cron (vercel.json). Auth: Authorization: Bearer ${CRON_SECRET}. Fails closed.
// Does nothing unless VAL_ENABLED === "true". Proof deletion is a dry run unless VAL_PROOF_DELETION_EXECUTE === "true".
const crypto = require("crypto");
const { noStore } = require("../server/http");
const { writeAudit } = require("../server/audit");
const { safeLog } = require("../server/privacy/log");
const { valEnabled } = require("../server/val/flags");
const { runValMaintenance } = require("../server/val/maintenance");

const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

module.exports = async function handler(req, res) {
  noStore(res);
  const CRON_SECRET = process.env.CRON_SECRET;
  const auth = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
  if (!CRON_SECRET || CRON_SECRET.length < 16 || !safeEqual(auth, `Bearer ${CRON_SECRET}`)) return res.status(401).json({ error: "Unauthorized" });
  if (!valEnabled()) return res.status(200).json({ skipped: true, reason: "VAL_DISABLED" });
  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
  try {
    const r = await runValMaintenance({ SB, SK });
    await writeAudit({ SB, SK }, { action: "val_maintenance", item_count: r.proofsDeleted, meta: { dry_run: r.dryRun, result: `g${r.grantsExpired}/r${r.requestsExpired}/q${r.quarantineSwept}/d${r.proofsDue}/x${r.proofsDeleted}/h${r.proofsSkippedHold}` } });
    return res.status(200).json(r);
  } catch (_) {
    safeLog("error", "val maintenance failed", { route: "/api/val-maintenance", code: "SERVER_ERROR" });
    return res.status(500).json({ error: "SERVER_ERROR" });
  }
};
