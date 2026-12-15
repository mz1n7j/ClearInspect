// Per-send outreach records (public.outreach_sends, migration 0012) + per-batch audit_log row.
// Stores the recipient ONLY as its blind index (emailBidx). Never a plaintext email, subject or body.
const crypto = require("crypto");

const sbHeaders = (SK, extra = {}) => ({ apikey: SK, Authorization: "Bearer " + SK, ...extra });
const newBatchId = () => crypto.randomUUID();

// Campaign / template id from the request: a short opaque identifier only. Anything that is not a plain id
// (e.g. contains "@", spaces or other characters) is dropped rather than stored.
function cleanCampaignId(v) {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  return /^[A-Za-z0-9._:-]{1,64}$/.test(s) ? s : null;
}

// Throws if outreach_sends is missing or unreadable, so callers can fail closed BEFORE sending anything.
async function assertSendLogAvailable(SB, SK) {
  const r = await fetch(SB + "/rest/v1/outreach_sends?select=id&limit=1", { headers: sbHeaders(SK) });
  if (!r.ok) throw new Error("outreach_sends unavailable " + r.status);
  const rows = await r.json();
  if (!Array.isArray(rows)) throw new Error("outreach_sends shape");
}

// rows: [{ recipient_bidx, status: "sent"|"failed", provider_message_id? }]. Returns true if written.
async function recordSends(SB, SK, batchId, rows, { campaignId = null, senderRef = null } = {}) {
  if (!rows.length) return true;
  try {
    const body = rows.map((x) => ({
      batch_id: batchId,
      recipient_bidx: x.recipient_bidx,
      campaign_id: campaignId,
      sender_ref: senderRef,
      provider_message_id: typeof x.provider_message_id === "string" ? x.provider_message_id.slice(0, 128) : null,
      status: x.status === "sent" ? "sent" : "failed",
    }));
    const r = await fetch(SB + "/rest/v1/outreach_sends", {
      method: "POST",
      headers: sbHeaders(SK, { "Content-Type": "application/json", Prefer: "return=minimal" }),
      body: JSON.stringify(body),
    });
    return r.ok;
  } catch (_) { return false; }
}

// One audit_log row per send batch: actor (admin uuid), action, batch id, and counts only. No PII.
async function auditBatch(SB, SK, { actor, batchId, sent, failed, skipped }) {
  try {
    const r = await fetch(SB + "/rest/v1/audit_log", {
      method: "POST",
      headers: sbHeaders(SK, { "Content-Type": "application/json", Prefer: "return=minimal" }),
      body: JSON.stringify({
        actor: actor || null, action: "outreach_send_batch", target_type: "outreach_batch", target_id: batchId,
        item_count: sent, meta: { sent, failed, skipped }, at: new Date().toISOString(),
      }),
    });
    return r.ok;
  } catch (_) { return false; }
}

module.exports = { newBatchId, cleanCampaignId, assertSendLogAvailable, recordSends, auditBatch };
