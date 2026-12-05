const { safeLog } = require("../server/privacy/log");
const { sendError, noStore } = require("../server/http");
const { findReport } = require("../server/privacy/reportRef");
const { isArchived } = require("../server/privacy/views");
const { isStaffRole } = require("../server/authz");
const photoStore = require("../server/privacy/photoStore");
const { stripImageMetadata } = require("../server/privacy/stripImageMeta");
const { isAllowedPhotoPath } = require("../server/privacy/photoPath");
// /api/template — personal inspection templates + photo uploads.
// Actions (all require a logged-in user via Authorization: Bearer <token>):
//   get          -> returns the caller's saved template (or null)
//   save         -> upserts the caller's template { sections, identity }
//   upload_photo -> envelope-encrypts a (downscaled) data-URL image and stores the ciphertext in the PRIVATE
//                   Supabase bucket (service key; no storage RLS policies needed). Returns {path, url} where url
//                   is a data URL preview (the stored object is ciphertext and has no usable signed URL).
//   get_photos   -> access-controlled; decrypts server-side. Paged by byte budget: {photos, truncated?, next_offset?}
const ALLOWED_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

module.exports = async function handler(req, res) {
  noStore(res);
  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  const BUCKET = process.env.INSPECTION_PHOTO_BUCKET || "inspection-photos";

  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!SB || !SK) return res.status(500).json({ error: "Server storage is not configured." });

  const { action } = req.body || {};

  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "Login required." });

  // Validate the session and resolve the user id + email.
  let userId, userEmail;
  try {
    const userRes = await fetch(`${SB}/auth/v1/user`, {
      headers: { apikey: SK, Authorization: `Bearer ${token}` },
    });
    const userData = await userRes.json();
    if (!userRes.ok || !userData?.id) return res.status(401).json({ error: "Session expired. Please sign back in." });
    userId = userData.id;
    userEmail = (userData.email || "").toLowerCase();
  } catch (e) {
    console.error("template auth error:", e.message);
    return res.status(401).json({ error: "Could not verify session." });
  }

  try {
    // ── GET the caller's template ───────────────────────────────
    if (action === "get") {
      const r = await fetch(
        `${SB}/rest/v1/inspector_templates?user_id=eq.${userId}&select=template&limit=1`,
        { headers: { apikey: SK, Authorization: `Bearer ${SK}` } }
      );
      if (!r.ok) { console.error(`template get FAILED ${r.status}: ${await r.text()}`); return res.status(500).json({ error: "Could not load template." }); }
      const rows = await r.json();
      return res.status(200).json({ template: Array.isArray(rows) && rows[0] ? rows[0].template : null });
    }

    // ── SAVE (upsert) the caller's template ─────────────────────
    if (action === "save") {
      const { template } = req.body;
      if (!template || typeof template !== "object") return res.status(400).json({ error: "Template payload required." });
      const r = await fetch(`${SB}/rest/v1/inspector_templates?on_conflict=user_id`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: SK,
          Authorization: `Bearer ${SK}`,
          Prefer: "resolution=merge-duplicates,return=representation",
        },
        body: JSON.stringify({ user_id: userId, template, updated_at: new Date().toISOString() }),
      });
      const text = await r.text();
      if (!r.ok) { console.error(`template save FAILED ${r.status}: ${text}`); return res.status(500).json({ error: "Could not save template." }); }
      return res.status(200).json({ success: true });
    }

    // ── UPLOAD a photo to Supabase Storage ──────────────────────
    if (action === "upload_photo") {
      const { dataUrl } = req.body;
      if (!dataUrl) return res.status(400).json({ error: "No image data." });
      const m = String(dataUrl).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!m) return res.status(400).json({ error: "Invalid image data." });
      const contentType = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase();
      if (!ALLOWED_PHOTO_TYPES.has(contentType)) return res.status(400).json({ error: "Only JPEG, PNG, or WebP images are allowed." });
      const bytes = Buffer.from(m[2], "base64");
      if (bytes.length > 10 * 1024 * 1024) return res.status(413).json({ error: "Image too large (max 10MB)." });
      const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
      const path = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      if (!isAllowedPhotoPath(path, { userId, bucket: BUCKET })) return res.status(400).json({ error: "PHOTO_PATH_REJECTED", code: "PHOTO_PATH_REJECTED" });
      // Client-supplied paths are ignored; only the server-generated key (under the caller's prefix) is used.

      let clean;
      try { clean = stripImageMetadata(bytes, contentType); }
      catch (_) { return res.status(400).json({ error: "Image metadata could not be removed.", code: "IMAGE_METADATA_STRIP_FAILED" }); }

      // Envelope-encrypt before storage (application-level, in addition to Supabase disk encryption). Fail closed:
      // if the key is not configured nothing is stored and there is no plaintext fallback.
      try { photoStore.assertEncryptionReady(); }
      catch (_) { safeLog("error", "photo encryption key missing", { route: "/api/template", code: "PRIVACY_KEYS_MISSING" }); return sendError(res, 503, "PRIVACY_KEYS_MISSING"); }
      let stored = false;
      try { stored = await photoStore.putEncrypted(SB, SK, BUCKET, path, clean); } catch (_) { stored = false; }
      if (!stored) {
        safeLog("error", "photo upload failed", { route: "/api/template", code: "UPLOAD_FAILED" });
        return res.status(500).json({ error: "Photo upload failed." });
      }
      // The stored object is ciphertext, so there is no signed URL to preview: echo the stripped
      // (already downscaled) image back as a data URL for the uploader's own preview. Never return the pre-strip bytes.
      return res.status(200).json({ url: `data:${contentType};base64,${clean.toString("base64")}`, path });
    }

    // ── GET PHOTOS for a report (access-controlled, signed URLs) ─
    // Allowed: admin, the realtor who loaded it (submitted_by), or the
    // signed-in user whose email matches the report's buyer/seller/realtor.
    if (action === "get_photos") {
      const { reportId } = req.body;
      if (!reportId) return res.status(400).json({ error: "Report ID required." });

      let role = null;
      try {
        const pr = await fetch(`${SB}/rest/v1/profiles?id=eq.${userId}&select=role`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });
        if (pr.ok) { const pj = await pr.json(); role = pj[0]?.role || null; }
      } catch (_) {}

      const sbGet = async (pathAndQuery) => {
        const r = await fetch(`${SB}/rest/v1/${pathAndQuery}`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });
        if (!r.ok) { console.error(`get_photos report fetch FAILED ${r.status}`); return []; }
        const rows = await r.json();
        return Array.isArray(rows) ? rows : [];
      };
      const report = await findReport(sbGet, reportId, "id,submitted_by,buyer_email,seller_email,realtor_email,report_photos,pii_enc,status,archived_at");
      if (!report) return res.status(404).json({ error: "Report not found." });

      let pii = {};
      try {
        if (report.pii_enc) {
          const { decryptField } = require("../server/privacy/crypto");
          const enc = typeof report.pii_enc === "string" ? JSON.parse(report.pii_enc) : report.pii_enc;
          pii = JSON.parse(decryptField(enc, `inspection_reports:${report.id}:pii`)) || {};
        }
      } catch (_) { pii = {}; }
      const matches = (v) => v && String(v).toLowerCase() === userEmail;
      const authorized =
        role === "admin" ||
        report.submitted_by === userId ||
        matches(report.buyer_email) || matches(pii.buyerEmail) ||
        matches(report.seller_email) || matches(pii.sellerEmail) ||
        matches(report.realtor_email) || matches(pii.realtorEmail);
      if (!authorized) return res.status(403).json({ error: "Photos are restricted to the agent and the buyer/seller on this report.", restricted: true });
      if (isArchived(report) && !isStaffRole(role)) return res.status(404).json({ error: "Report not found." });
      try { photoStore.assertEncryptionReady(); }
      catch (_) { safeLog("error", "photo encryption key missing", { route: "/api/template", code: "PRIVACY_KEYS_MISSING" }); return sendError(res, 503, "PRIVACY_KEYS_MISSING"); }

      const stored = Array.isArray(report.report_photos) ? report.report_photos : [];
      // Encrypted objects are decrypted here and returned as data URLs (bounded per response; the client pages with
      // next_offset when truncated). Legacy plaintext objects (pre-encryption) still use short-lived signed URLs.
      const MAX_BYTES = 2.5 * 1024 * 1024;
      const start = Math.max(0, Number.parseInt(req.body.offset, 10) || 0);
      const signed = [];
      let budget = 0, next = null;
      for (let i = start; i < stored.length; i++) {
        const p = stored[i];
        if (!p?.path) continue;
        const meta = { section: p.section || "", item: p.item || "", weight: p.weight || "", condition: p.condition || "" };
        const obj = await photoStore.readPhoto(SB, SK, BUCKET, p.path);
        if (!obj) continue;
        if (obj.encrypted) {
          if (signed.length && budget + obj.bytes.length > MAX_BYTES) { next = i; break; }
          budget += obj.bytes.length;
          signed.push({ url: `data:${obj.contentType};base64,${obj.bytes.toString("base64")}`, ...meta });
        } else {
          const url = await signStoragePath(SB, SK, BUCKET, p.path, 3600);
          if (url) signed.push({ url, ...meta });
        }
      }
      if (next !== null) return res.status(200).json({ photos: signed, truncated: true, next_offset: next });
      return res.status(200).json({ photos: signed });
    }

    return res.status(400).json({ error: "Unknown action." });
  } catch (err) {
    safeLog("error", "template route error", { route: "/api/template", code: "SERVER_ERROR" });
    return sendError(res, 500, "SERVER_ERROR");
  }
};

// Generate a short-lived signed URL for a private-bucket object (or null).
async function signStoragePath(SB, SK, bucket, path, expiresIn = 3600) {
  try {
    const r = await fetch(`${SB}/storage/v1/object/sign/${bucket}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SK, Authorization: `Bearer ${SK}` },
      body: JSON.stringify({ expiresIn }),
    });
    if (!r.ok) { console.error(`sign FAILED ${r.status}: ${await r.text()}`); return null; }
    const data = await r.json();
    const signed = data.signedURL || data.signedUrl;
    if (!signed) return null;
    return signed.startsWith("http") ? signed : `${SB}/storage/v1${signed}`;
  } catch (e) { console.error("sign error:", e.message); return null; }
}
