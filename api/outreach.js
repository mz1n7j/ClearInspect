const { noStore } = require("../server/http");
// /api/outreach — ADMIN ONLY. Sends role-targeted invitation / feedback emails via Resend.
// Each recipient gets their own private email (no shared To/CC), so addresses are never exposed.
// Body: { emails: string[], subject, bodyText, audience, replyTo?, senderName? }
// CAN-SPAM: every email carries a per-recipient unsubscribe link + List-Unsubscribe (RFC 8058 one-click) headers; recipients on the
// email_suppressions list are skipped (only their blind index is stored). Merge tag {{UNSUBSCRIBE_URL}} works in subject, body (html + text).
// Admin suppression management: { action: "suppress_add" | "suppress_remove", email, reason?: "bounce"|"complaint", confirmResubscribe?: true }.
// Sends are refused with 503 POSTAL_ADDRESS_MISSING unless OUTREACH_POSTAL_ADDRESS is set (non-blank). Suppression matching uses the
// normalized address (lowercase, trimmed, +tag stripped); see server/unsubscribe.js. Removal of anything but an admin entry needs confirmResubscribe.
const { getBearer, getRole, isAdminRole } = require("../server/authz");
const { newBatchId, cleanCampaignId, assertSendLogAvailable, recordSends, auditBatch } = require("../server/outreachSends");
const { userRef } = require("../server/events");
const { UNSUB_TAG, makeToken, unsubscribeUrl, emailBidx, addSuppression, findSuppressed, getSuppressionSource, removeSuppression } = require("../server/unsubscribe");

module.exports = async function handler(req, res) {
  noStore(res);
  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  const RESEND_API_KEY = process.env.RESEND_API_KEY;
  const EMAIL_FROM = process.env.EMAIL_FROM;
  const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://inspectortrust.com";

  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!SB || !SK) return res.status(500).json({ error: "Server is not configured." });
  if (!RESEND_API_KEY || !EMAIL_FROM) return res.status(500).json({ error: "Email isn't configured (RESEND_API_KEY / EMAIL_FROM)." });

  const token = getBearer(req);
  if (!token) return res.status(401).json({ error: "Login required." });

  // Verify the caller…
  let userId, userEmail;
  try {
    const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SK, Authorization: `Bearer ${token}` } });
    const ud = await u.json();
    if (!u.ok || !ud?.id) return res.status(401).json({ error: "Session expired. Please sign back in." });
    userId = ud.id; userEmail = (ud.email || "").toLowerCase();
  } catch (e) { console.error("outreach auth error:", e.message); return res.status(401).json({ error: "Could not verify session." }); }

  // Admin only (DB-verified role): otherwise any account could send mail from our domain.
  if (!isAdminRole(await getRole(SB, SK, userId))) return res.status(403).json({ error: "Admin access required.", code: "FORBIDDEN" });

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // Admin: add / remove a suppression by email. Only the blind index is stored; the response never echoes the address.
  const act = req.body && req.body.action;
  if (act === "suppress_add" || act === "suppress_remove") {
    const em = String(req.body.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(em)) return res.status(400).json({ error: "A valid email is required." });
    try {
      const bidx = emailBidx(em);
      if (act === "suppress_add") {
        const reason = req.body.reason;
        const source = reason === "bounce" ? "bounce" : reason === "complaint" ? "complaint" : "admin";
        await addSuppression(SB, SK, bidx, source);
        return res.status(200).json({ ok: true, action: act });
      }
      // Only a plain admin-added entry can be removed freely. Recipient opt-outs (one_click/link), bounces, complaints and
      // any unknown source need an explicit confirmation (e.g. the recipient asked to be re-subscribed).
      const src = await getSuppressionSource(SB, SK, bidx);
      if (src && src !== "admin" && req.body.confirmResubscribe !== true) {
        const recipient = src === "one_click" || src === "link";
        return res.status(409).json({
          error: recipient
            ? "This address opted out itself. Pass confirmResubscribe: true only if the recipient asked to be re-added."
            : "This address is suppressed for a bounce, complaint or other protected reason. Pass confirmResubscribe: true only if re-adding it is intended.",
          code: recipient ? "RECIPIENT_OPT_OUT" : "PROTECTED_SUPPRESSION",
        });
      }
      if (src) await removeSuppression(SB, SK, bidx);
      return res.status(200).json({ ok: true, action: act });
    } catch (e) { console.error("outreach suppression error"); return res.status(500).json({ error: "Could not update the suppression list." }); }
  }

  const { emails, subject, bodyText, replyTo, senderName } = req.body || {};
  if (!subject || !bodyText) return res.status(400).json({ error: "Subject and message are required." });

  const list = Array.isArray(emails) ? emails : [];
  const clean = [...new Set(list.map(e => String(e || "").trim().toLowerCase()).filter(e => EMAIL_RE.test(e)))];
  if (!clean.length) return res.status(400).json({ error: "No valid email addresses to send to." });
  if (clean.length > 10) return res.status(400).json({ error: "Please send to 10 or fewer addresses per batch." });

  // CAN-SPAM requires a physical postal address in every commercial email. Without one, send NOTHING (checked before the
  // suppression lookup and before any send). Whitespace-only counts as missing.
  const POSTAL = String(process.env.OUTREACH_POSTAL_ADDRESS || "").trim();
  // Must contain real content: drop whitespace and invisible/format characters (zero-width, BOM, soft hyphen, bidi marks,
  // word joiners, \p{Cf}), then require at least one letter or digit. Otherwise nothing is sent.
  const postalVisible = POSTAL.replace(/[\s\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]|\p{Cf}/gu, "");
  if (!/[\p{L}\p{N}]/u.test(postalVisible)) return res.status(503).json({ error: "Outreach is not configured with a postal address, so nothing was sent.", code: "POSTAL_ADDRESS_MISSING" });

  // CAN-SPAM suppression check (fail closed): any error here means NOTHING is sent.
  let recipients, skipped;
  try {
    const bidxOf = new Map(clean.map(e => [e, emailBidx(e)]));
    const suppressed = await findSuppressed(SB, SK, [...bidxOf.values()]);
    recipients = clean.filter(e => !suppressed.has(bidxOf.get(e))).map(e => ({ email: e, bidx: bidxOf.get(e) }));
    skipped = clean.length - recipients.length;
  } catch (e) { console.error("outreach suppression check failed"); return res.status(503).json({ error: "Could not verify the unsubscribe list, so nothing was sent. Try again shortly.", code: "SUPPRESSION_CHECK_FAILED" }); }
  if (!recipients.length) return res.status(200).json({ sent: 0, failed: 0, skipped, total: clean.length });

  // Per-send record (migration 0012) must be writable, otherwise fail closed BEFORE any send, like the suppression check.
  try { await assertSendLogAvailable(SB, SK); }
  catch (e) { console.error("outreach send log unavailable"); return res.status(503).json({ error: "Could not verify the outreach send log, so nothing was sent. Try again shortly.", code: "SEND_LOG_UNAVAILABLE" }); }
  const batchId = newBatchId();
  const rb = req.body || {};
  const campaignId = cleanCampaignId(rb.campaignId ?? rb.templateId ?? rb.campaign ?? rb.template ?? rb.audience);
  const senderRef = userRef(userId);

  const safe = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const paras = String(bodyText).split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const bodyHtml = paras.map(p => `<p style="margin:0 0 16px;color:#333;font-size:15px;line-height:1.65;">${safe(p).replace(/\n/g, "<br>")}</p>`).join("");
  const fromName = safe(senderName || "InspectorTrust");
  const replyAddr = (replyTo && EMAIL_RE.test(String(replyTo).trim())) ? String(replyTo).trim() : userEmail;

  const hasTag = String(bodyText).includes(UNSUB_TAG);
  const footerHtml = (hasTag ? "" : `<p style="margin:12px 0 0;color:#999;font-size:12px;line-height:1.5;">Don't want these emails? <a href="${UNSUB_TAG}" style="color:#999;">Unsubscribe</a>.</p>`)
    + `<p style="margin:6px 0 0;color:#999;font-size:12px;line-height:1.5;">${safe(POSTAL)}</p>`;
  const footerText = (hasTag ? "" : `\n\nTo unsubscribe: ${UNSUB_TAG}`) + `\n${POSTAL}`;
  const htmlTpl = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#1a1a1a;">
    <div style="margin-bottom:18px;"><img src="${safe(SITE_URL)}/inspectortrust-logo.png" alt="InspectorTrust" width="120" style="display:block;border:0;outline:none;"></div>
    ${bodyHtml}
    <div style="text-align:center;margin:26px 0;">
      <a href="${safe(SITE_URL)}" style="display:inline-block;background:#C8A84B;color:#0e0e0e;text-decoration:none;font-weight:700;font-size:15px;padding:12px 28px;border-radius:8px;">Take a look at InspectorTrust &rarr;</a>
    </div>
    <p style="margin:0 0 4px;color:#333;font-size:15px;">&mdash; ${fromName}</p>
    <p style="margin:0;color:#999;font-size:12px;line-height:1.5;">You can reply directly to this email with any thoughts &mdash; I read every one. If this isn't relevant to you, no need to do anything.</p>
    ${footerHtml}
  </div>`;
  const textTpl = `${paras.join("\n\n")}\n\nTake a look: ${SITE_URL}\n\n— ${senderName || "InspectorTrust"}\nReply to this email with any thoughts.${footerText}`;

  // One email per recipient, each with its own unsubscribe link (the address itself never appears in the URL).
  const sendOne = async ({ email: to, bidx }) => {
    const url = unsubscribeUrl(makeToken(bidx));
    const htmlUrl = safe(url); // HTML-escaped everywhere the URL is interpolated into HTML (defense in depth; base URL is allow-listed)
    const fill = (tpl, asHtml) => tpl.split(UNSUB_TAG).join(asHtml ? `<a href="${htmlUrl}">${htmlUrl}</a>` : url);
    // The footer's own <a href="{{tag}}"> is filled first; any other tag occurrence in the (escaped) body is linkified.
    const html = fill(htmlTpl.split(`href="${UNSUB_TAG}"`).join(`href="${htmlUrl}"`), true);
    const text = fill(textTpl, false);
    const subj = String(subject).split(UNSUB_TAG).join(url);
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${RESEND_API_KEY}` },
      body: JSON.stringify({
        from: EMAIL_FROM, to, subject: subj, html, text, reply_to: replyAddr,
        headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      }),
    });
    if (!r.ok) { const t = await r.text(); throw new Error(`${r.status} ${t.slice(0, 140)}`); }
    let providerId = null;
    try { const j = await r.json(); if (j && typeof j.id === "string") providerId = j.id; } catch (_) {}
    return { to, providerId };
  };

  // Send in small concurrent chunks with a short gap to stay friendly with rate limits.
  const chunk = (arr, n) => { const o = []; for (let i = 0; i < arr.length; i += n) o.push(arr.slice(i, i + n)); return o; };
  const sent = [], failed = [], sendRows = [];
  for (const group of chunk(recipients, 5)) {
    const rs = await Promise.allSettled(group.map(sendOne));
    rs.forEach((r, i) => {
      if (r.status === "fulfilled") { sent.push(group[i].email); sendRows.push({ recipient_bidx: group[i].bidx, status: "sent", provider_message_id: r.value && r.value.providerId }); }
      else { failed.push(group[i].email + ": " + ((r.reason && r.reason.message) || "failed")); sendRows.push({ recipient_bidx: group[i].bidx, status: "failed" }); }
    });
    await new Promise(r => setTimeout(r, 300));
  }

  // Record each attempt (blind index only) and one audit row for the batch. Best-effort after sending: the emails are
  // already out, so a write failure is logged (counts only) but does not change the response.
  if (!(await recordSends(SB, SK, batchId, sendRows, { campaignId, senderRef }))) console.error("outreach send log write failed:", sendRows.length);
  if (!(await auditBatch(SB, SK, { actor: userId, batchId, sent: sent.length, failed: failed.length, skipped }))) console.error("outreach audit write failed");

  // Best-effort: record outreach activity for the Insights page.
  try {
    const pr = await fetch(`${SB}/rest/v1/profiles?id=eq.${userId}&select=outreach_sent,outreach_batches`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });
    const p = (await pr.json())[0] || {};
    await fetch(`${SB}/rest/v1/profiles?id=eq.${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", apikey: SK, Authorization: `Bearer ${SK}`, Prefer: "return=minimal" },
      body: JSON.stringify({ outreach_sent: (p.outreach_sent || 0) + sent.length, outreach_batches: (p.outreach_batches || 0) + 1 }),
    });
  } catch (e) { console.error("outreach metric error:", e.message); }

  if (failed.length) console.error("outreach failures:", failed.length);
  return res.status(200).json({ sent: sent.length, failed: failed.length, skipped, total: clean.length });
};
