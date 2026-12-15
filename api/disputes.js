// /api/disputes.js  — InspectorTrust dispute workflow endpoint (CommonJS)
//
// Mirrors your existing routes: POST only, Bearer access-token in the
// Authorization header, all Supabase access via the service-role key + fetch,
// server-side role verification.
//
// ── CONFIRM THESE TWO THINGS against any of your other /api routes ──
//   1) Env var names below resolve on your deployment (fallbacks cover the
//      common Supabase naming; if your routes read different names, add them).
//   2) Nothing else — this endpoint does NOT touch your reports table. The
//      client passes the report's id/name/address/grade at file time, so there
//      is no reports-table name to guess.
//
// Actions (all POST, body = JSON):
//   { action:"file",    reportId, reason, requestedGrade, inspectorName?, propertyAddress?, grade? } -> inspector/admin
//   { action:"active" }  -> staff: all pending; others: only reports they submitted. { reportIds (rpt_ public ids), modifiedGrades (staff only) }
//   { action:"list",    status? }                                                     -> dispute_analyst/admin
//   { action:"resolve", disputeId, decision:"approved"|"rejected", note? }            -> dispute_analyst/admin

const crypto = require("crypto");
const { noStore } = require("../server/http");
const { findReport } = require("../server/privacy/reportRef");

const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  process.env.SUPABASE_PROJECT_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL;

const SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SERVICE_KEY ||
  process.env.SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SECRET_KEY;

const REST = `${SUPABASE_URL}/rest/v1`;
// Pseudonymous report id (HMAC); null when the key is not configured (fail closed: no internal ids leave).
function toPublicReportId(internalId) {
  if (!internalId || !process.env.PUBLIC_ID_HMAC_KEY_B64) return null;
  try { return require("../server/privacy/crypto").publicId("rpt", internalId); } catch (_) { return null; }
}
// Restore filed_by_email, inspector_name, and property_address from pii_enc for staff responses;
// never return the ciphertext vault or leave decrypted values on a non-staff path.
function hydrateDisputePii(row) {
  if (!row || typeof row !== "object") return row;
  let email = row.filed_by_email || null;
  let filedByName = row.filed_by_name || null;
  let inspectorName = row.inspector_name || null;
  let propertyAddress = row.property_address || null;
  if (row.pii_enc && process.env.PII_KEK_B64) {
    try {
      const { decryptField } = require("../server/privacy/crypto");
      const enc = typeof row.pii_enc === "string" ? JSON.parse(row.pii_enc) : row.pii_enc;
      const pii = JSON.parse(decryptField(enc, `disputes:${row.id}:pii`));
      if (pii && typeof pii === "object") {
        if (!email && pii.filedByEmail) email = pii.filedByEmail;
        if (!filedByName && pii.filedByName) filedByName = pii.filedByName;
        if (!inspectorName && pii.inspectorName) inspectorName = pii.inspectorName;
        if (!propertyAddress && pii.propertyAddress) propertyAddress = pii.propertyAddress;
      }
    } catch (_) {}
  }
  const { pii_enc, ...rest } = row;
  return { ...rest, filed_by_email: email, filed_by_name: filedByName, inspector_name: inspectorName, property_address: propertyAddress };
}
const hydrateFiledByEmail = hydrateDisputePii; // back-compat alias used by tests
const svcHeaders = (extra) => ({
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
  "Content-Type": "application/json",
  ...extra,
});

// Verify the caller's Supabase access token and return the auth user, or null.
async function getAuthUser(token) {
  if (!token) return null;
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${token}` },
    });
    if (!r.ok) return null;
    const u = await r.json();
    return u && u.id ? u : null;
  } catch {
    return null;
  }
}

// Look up the caller's profile (id, name, email, role) by auth user id.
async function getProfile(userId) {
  try {
    const r = await fetch(
      `${REST}/profiles?id=eq.${userId}&select=id,name,email,role`,
      { headers: svcHeaders() }
    );
    if (!r.ok) return null;
    const rows = await r.json();
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch {
    return null;
  }
}

module.exports = async (req, res) => {
  noStore(res);
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }
  if (!SUPABASE_URL || !SERVICE_KEY) {
    res.status(500).json({ error: "Supabase env vars are not configured for /api/disputes." });
    return;
  }

  // Body may arrive parsed (object) or raw (string) depending on the platform.
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body || "{}"); } catch { body = {}; }
  }
  body = body || {};
  const action = body.action;

  const auth = (req.headers.authorization || req.headers.Authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : auth;

  const user = await getAuthUser(token);
  if (!user) {
    res.status(401).json({ error: "Not signed in." });
    return;
  }
  const profile = await getProfile(user.id);
  const role = profile?.role || null;
  const isAdmin = role === "admin";
  const isAnalyst = role === "dispute_analyst";

  try {
    // ── FILE: an inspector (or admin) disputes a grade ──────────────────────
    if (action === "file") {
      if (!(role === "inspector" || isAdmin)) {
        res.status(403).json({ error: "Only inspectors can file a dispute." });
        return;
      }
      const reportId = body.reportId;
      const reason = (body.reason || "").trim();
      const requestedGrade = (body.requestedGrade || "").trim().toUpperCase();
      if (!reportId) { res.status(400).json({ error: "Missing reportId." }); return; }
      if (!reason)  { res.status(400).json({ error: "A reason is required." }); return; }
      if (!requestedGrade) { res.status(400).json({ error: "Propose the grade you believe is fair." }); return; }

      const sbGet = async (pathAndQuery) => {
        const r = await fetch(`${REST}/${pathAndQuery}`, { headers: svcHeaders() });
        if (!r.ok) return [];
        const rows = await r.json();
        return Array.isArray(rows) ? rows : [];
      };
      const report = await findReport(sbGet, reportId, "id,public_id");
      if (!report) { res.status(404).json({ error: "Report not found." }); return; }
      const publicReportId = report.public_id || toPublicReportId(report.id);

      // Block a duplicate while one is already pending for this report (lookup by internal id).
      const existing = await fetch(
        `${REST}/disputes?report_id=eq.${encodeURIComponent(report.id)}&status=eq.pending&select=id`,
        { headers: svcHeaders() }
      );
      const existingRows = existing.ok ? await existing.json() : [];
      if (Array.isArray(existingRows) && existingRows.length) {
        res.status(409).json({ error: "This grade is already being disputed." });
        return;
      }

      const id = crypto.randomUUID();
      const identity = {
        filedByEmail: profile?.email || user.email || null,
        filedByName: profile?.name || null,
        inspectorName: body.inspectorName || null,
        propertyAddress: body.propertyAddress || null,
      };
      let pii_enc = null;
      if (identity.filedByEmail || identity.filedByName || identity.inspectorName || identity.propertyAddress) {
        try {
          const { encryptField } = require("../server/privacy/crypto");
          pii_enc = encryptField(JSON.stringify(identity), `disputes:${id}:pii`);
        } catch (_) {
          res.status(503).json({ error: "PRIVACY_KEYS_MISSING" });
          return;
        }
      }

      const row = {
        id,
        report_id: report.id,
        inspector_name: null,
        property_address: null,
        grade: body.grade || null,
        requested_grade: requestedGrade,
        reason,
        status: "pending",
        filed_by: profile?.id || user.id,
        filed_by_name: null, // lives in pii_enc (filedByName); hydrateDisputePii restores it for staff
        filed_by_email: null,
        pii_enc,
      };
      const ins = await fetch(`${REST}/disputes`, {
        method: "POST",
        headers: svcHeaders({ Prefer: "return=representation" }),
        body: JSON.stringify(row),
      });
      if (!ins.ok) {
        const t = await ins.text();
        res.status(500).json({ error: "Could not file dispute." });
        return;
      }
      const created = await ins.json();
      // Non-staff filers get confirmation only (the row carries grades: staff-only per legal ruling).
      // report_id in the response is the same public_id the frontend compares via String(r.id).
      const d = created[0] || null;
      if (!d) { res.status(200).json({ success: true, dispute: null }); return; }
      if (isAdmin) {
        res.status(200).json({ success: true, dispute: { ...hydrateDisputePii(d), report_id: d.report_id, public_report_id: publicReportId } });
        return;
      }
      res.status(200).json({ success: true, dispute: { id: d.id, report_id: publicReportId, status: d.status } });
      return;
    }

    // ── ACTIVE: reports that currently have a pending dispute ───────────────
    // Staff (admin / dispute_analyst) see all; anyone else only reports they submitted. IDs are returned as
    // pseudonymous public_ids (rpt_...), never internal UUIDs. Modified grades are staff-only (Document 4).
    if (action === "active") {
      const staff = isAdmin || isAnalyst;
      let owned = null;
      if (!staff) {
        const or = await fetch(`${REST}/inspection_reports?submitted_by=eq.${encodeURIComponent(user.id)}&select=id&limit=1000`, { headers: svcHeaders() });
        owned = new Set(((or.ok ? await or.json() : []) || []).map((x) => String(x.id)));
        if (!owned.size) { res.status(200).json({ reportIds: [], modifiedGrades: {} }); return; }
      }
      const r = await fetch(`${REST}/disputes?status=eq.pending&select=report_id`, { headers: svcHeaders() });
      const rows = r.ok ? await r.json() : [];
      const internal = Array.from(new Set((rows || []).map((x) => String(x.report_id)))).filter((id) => staff || owned.has(id));
      const reportIds = internal.map(toPublicReportId).filter(Boolean);

      const modifiedGrades = {};
      if (staff) {
        const ar = await fetch(
          `${REST}/disputes?status=eq.approved&requested_grade=not.is.null&select=report_id,requested_grade,created_at&order=created_at.desc`,
          { headers: svcHeaders() }
        );
        for (const x of ((ar.ok ? await ar.json() : []) || [])) {
          const k = toPublicReportId(String(x.report_id));
          if (k && !(k in modifiedGrades) && x.requested_grade) modifiedGrades[k] = x.requested_grade; // first = most recent
        }
      }
      // Grades are staff-only (legal ruling): non-staff get the "Disputing" ids but no grade overlay.
      res.status(200).json({ reportIds, modifiedGrades: (isAdmin || isAnalyst) ? modifiedGrades : {} });
      return;
    }

    // ── LIST: the review queue (analyst/admin only) ─────────────────────────
    if (action === "list") {
      if (!(isAnalyst || isAdmin)) {
        res.status(403).json({ error: "Dispute analyst access required." });
        return;
      }
      const status = body.status; // optional: pending | approved | rejected
      const filter = status ? `&status=eq.${encodeURIComponent(status)}` : "";
      const r = await fetch(
        `${REST}/disputes?select=*${filter}&order=created_at.desc`,
        { headers: svcHeaders() }
      );
      if (!r.ok) {
        const t = await r.text();
        res.status(500).json({ error: "Could not load disputes." });
        return;
      }
      const disputes = (await r.json()).map(hydrateFiledByEmail);
      res.status(200).json({ disputes });
      return;
    }

    // ── RESOLVE: approve or reject (analyst/admin only) ─────────────────────
    if (action === "resolve") {
      if (!(isAnalyst || isAdmin)) {
        res.status(403).json({ error: "Dispute analyst access required." });
        return;
      }
      const disputeId = body.disputeId;
      const decision = body.decision; // "approved" | "rejected"
      if (!disputeId) { res.status(400).json({ error: "Missing disputeId." }); return; }
      if (decision !== "approved" && decision !== "rejected") {
        res.status(400).json({ error: "decision must be 'approved' or 'rejected'." });
        return;
      }
      const patch = {
        status: decision,
        resolution_note: (body.note || "").trim() || null,
        reviewed_by: profile?.id || user.id,
        reviewed_by_name: profile?.name || null,
        reviewed_at: new Date().toISOString(),
      };
      const upd = await fetch(`${REST}/disputes?id=eq.${disputeId}`, {
        method: "PATCH",
        headers: svcHeaders({ Prefer: "return=representation" }),
        body: JSON.stringify(patch),
      });
      if (!upd.ok) {
        const t = await upd.text();
        res.status(500).json({ error: "Could not update dispute." });
        return;
      }
      const updated = await upd.json();
      // NOTE: the original AI grade is never modified. An APPROVED dispute that
      // carries a requested_grade becomes that report's "Modified Grade" overlay
      // (surfaced via the "active" action's modifiedGrades map). Rejecting changes
      // nothing. Resolving either way clears the "Disputing" state.
      res.status(200).json({ success: true, dispute: updated[0] ? hydrateFiledByEmail(updated[0]) : null });
      return;
    }

    res.status(400).json({ error: "Unknown action." });
  } catch (e) {
    res.status(500).json({ error: "SERVER_ERROR" });
  }
};
