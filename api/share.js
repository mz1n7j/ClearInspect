// api/share.js — emailing report links and opening shared reports (invited, signed-in recipient only).
const crypto = require("crypto");
const { requireUser, requireRole } = require("../server/auth");
const { cors, sendError, newRequestId } = require("../server/http");
const { safeLog } = require("../server/privacy/log");
const { toReportView } = require("../server/privacy/views");
const { fetchGroupIndex } = require("../server/privacy/kgate");

const ROUTE = "/api/share";
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RX = /^[^\s@<>"',;]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/;
// HTML-escape every interpolated value (CR-06b). Also strip CR/LF so values can't inject headers.
const esc = (s) => String(s == null ? "" : s).replace(/[\r\n]+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const plain = (s, max = 80) => String(s == null ? "" : s).replace(/[\r\n<>]+/g, " ").trim().slice(0, max);

module.exports = async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY;
  const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://inspectortrust.com";
  const RESEND_API_KEY = process.env.RESEND_API_KEY;
  const EMAIL_FROM = process.env.EMAIL_FROM || "noreply@inspectortrust.com";
  const SB_HEADERS = { "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}` };
  const requestId = newRequestId();
  const body = req.body || {};
  const { action } = body;
  const log = (level, msg, f = {}) => safeLog(level, msg, { route: ROUTE, action: String(action || ""), requestId, ...f });

  async function sbGet(pathAndQuery) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, { headers: SB_HEADERS });
      const text = await r.text();
      if (!r.ok) { log("error", "sbGet failed", { status: r.status }); return []; }
      const d = text ? JSON.parse(text) : [];
      return Array.isArray(d) ? d : [];
    } catch (_) { log("error", "sbGet threw"); return []; }
  }
  async function findReport(ref, cols) {
    const v = String(ref || "").trim();
    let q;
    if (/^rpt_[A-Za-z0-9_-]{22}$/.test(v)) q = `public_id=eq.${encodeURIComponent(v)}`;
    else if (UUID_RX.test(v) || (/^[A-Za-z0-9_-]{1,64}$/.test(v))) q = `id=eq.${encodeURIComponent(v)}`;
    else return null;
    return (await sbGet(`inspection_reports?${q}&select=${cols}`))[0] || null;
  }

  try {
    // — SEND SHARE EMAIL (owner or admin) ——————————————
    if (action === "send") {
      // CR-06: only the report's submitter (or a DB-verified admin) may share it.
      const user = await requireUser(req, res, { SB: SUPABASE_URL, SK: SUPABASE_KEY });
      if (!user) return;
      const { reportId, recipientEmail, senderName } = body;
      if (!reportId || !recipientEmail) return res.status(400).json({ error: "Report ID and recipient email required." });
      if (!EMAIL_RX.test(String(recipientEmail))) return res.status(400).json({ error: "INVALID_EMAIL" });
      const report = await findReport(reportId, "id,submitted_by");
      if (!report) return res.status(404).json({ error: "Report not found." });
      const admin = await requireRole(user, ["admin"], { SB: SUPABASE_URL, SK: SUPABASE_KEY });
      if (admin !== "admin" && report.submitted_by !== user.id) return res.status(403).json({ error: "FORBIDDEN" });
      if (!RESEND_API_KEY) { log("error", "email not configured"); return sendError(res, 500, "EMAIL_NOT_CONFIGURED", requestId); }

      const token = crypto.randomBytes(32).toString("hex");
      const storeRes = await fetch(`${SUPABASE_URL}/rest/v1/report_shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...SB_HEADERS, "Prefer": "return=minimal" },
        body: JSON.stringify({ report_id: report.id, recipient_email: String(recipientEmail).toLowerCase(), token, expires_at: new Date(Date.now() + 7 * 864e5).toISOString(), accessed: false, created_at: new Date().toISOString() }),
      });
      if (!storeRes.ok) { log("error", "report_shares insert failed", { status: storeRes.status }); return sendError(res, 500, "SHARE_CREATE_FAILED", requestId); }

      const shareLink = `${SITE_URL}?shared=${token}`;
      // No inspector name, no property address in the email (founder rule / Document 1). Sender name is escaped.
      const sender = plain(senderName) || "Someone";
      const emailRes = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${RESEND_API_KEY}` },
        body: JSON.stringify({
          from: EMAIL_FROM, to: recipientEmail,
          subject: `${plain(sender, 60)} shared an inspection report with you`,
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
              <h2 style="color: #1a1a1a;">Inspection Report Shared With You</h2>
              <p>Hi,</p>
              <p><strong>${esc(sender)}</strong> has shared an inspection report analysis with you on ${esc(SITE_URL.replace(/^https?:\/\//, ""))}.</p>
              <p style="margin: 24px 0;"><a href="${esc(shareLink)}" style="background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">View Inspection Report</a></p>
              <p style="color: #666; font-size: 14px;">This link expires in 7 days and only opens for ${esc(recipientEmail)} after signing in.</p>
            </div>`,
        }),
      });
      if (!emailRes.ok) { log("error", "share email send failed", { status: emailRes.status }); return sendError(res, 500, "EMAIL_SEND_FAILED", requestId); }
      return res.status(200).json({ success: true, shareLink, message: "Report shared successfully. An email has been sent." });
    }

    // — OPEN A SHARED REPORT (account required, bound to the invited email) ——
    if (action === "verify" || action === "open") {
      const { token } = body;
      if (!token) return res.status(400).json({ error: "Token required." });
      const user = await requireUser(req, res, { SB: SUPABASE_URL, SK: SUPABASE_KEY });
      if (!user) return;
      const shares = await sbGet(`report_shares?token=eq.${encodeURIComponent(token)}&select=report_id,recipient_email,expires_at`);
      if (shares.length === 0) return res.status(404).json({ error: "Invalid share link." });
      const share = shares[0];
      if (new Date(share.expires_at) < new Date()) return res.status(410).json({ error: "This share link has expired." });
      const invited = String(share.recipient_email || "").toLowerCase();
      if (!invited || String(user.email || "").toLowerCase() !== invited) {
        return res.status(403).json({ error: "This report was shared with a different email address.", code: "EMAIL_MISMATCH" });
      }
      await fetch(`${SUPABASE_URL}/rest/v1/report_shares?token=eq.${encodeURIComponent(token)}`, { method: "PATCH", headers: { "Content-Type": "application/json", ...SB_HEADERS }, body: JSON.stringify({ accessed: true }) });

      const REPORT_COLS = "id,public_id,property_address,state,city,zip3,county,metro,report_year,inspection_date,trust_score,balance_score,completeness_score,technical_score,objectivity_score,analysis_data,review_status,completed_at,published_at,year_built,property_type,inspector_name,company_name,license_no,buyer_email,seller_email,realtor_email";
      const report = (await sbGet(`inspection_reports?id=eq.${encodeURIComponent(share.report_id)}&select=${REPORT_COLS}`))[0] || null;
      if (!report) return res.status(404).json({ error: "Report not found." });
      // Invited subscriber view: never staff fields; model output only once approved; location + flags k-gated.
      const index = await fetchGroupIndex(sbGet);
      return res.status(200).json({ success: true, report: toReportView(report, { invited: true, index }) });
    }

    return res.status(400).json({ error: "Invalid action." });
  } catch (_) {
    log("error", "share error", { code: "SERVER_ERROR" });
    return sendError(res, 500, "SERVER_ERROR", requestId);
  }
};
module.exports.esc = esc;
