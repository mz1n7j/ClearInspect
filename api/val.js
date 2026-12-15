// api/val.js — Verified Address Lookup (VAL). POST /api/val {action, ...}, Authorization: Bearer.
// Dormant: every action returns a uniform 404 {code:"VAL_UNAVAILABLE"} unless VAL_ENABLED is exactly "true"
// (consent_grant / consent_withdraw also answer when UPLOAD_SHARING_CONSENT_ENABLED is "true").
// Rules (spec v0.2 + plan + Ryan's decisions):
//  - Never an open address search. request_create / evidence_* never read inspection_reports (no existence signal).
//  - Any missing / foreign / expired / revoked grant, ineligible report or photo => the SAME 403 VAL_UNAVAILABLE.
//  - Responses are no-store, private. Ids are opaque (vrq_/grt_/evd_/img_/acct_/rpt_/whd_). No internal uuids.
//  - VAL View uses its own allowlist (server/val/view.js): no scores, grades, prior-party names or contacts.
//  - Photos: only treated, QA-approved images; decrypted server-side; watermark burned in; metadata stripped.
//    Never a signed storage URL for a report photo.
//  - Owner withhold is free; it takes effect after staff verify ownership; it revokes every active grant at that
//    address (logged) and blocks new ones.
const crypto = require("crypto");
const { cors, newRequestId } = require("../server/http");
const { requireUser } = require("../server/auth");
const { getRole, isStaffRole, isAdminRole } = require("../server/authz");
const { safeLog } = require("../server/privacy/log");
const { writeAudit } = require("../server/audit");
const { scanDeep, redactDeep } = require("../server/privacy/redact");
const { rateLimit } = require("../server/rateLimit");
const photoStore = require("../server/privacy/photoStore");
const { valEnabled, consentCaptureEnabled, isEmailConfirmed } = require("../server/val/flags");
const { parseSharingConsent } = require("../server/val/consent");
const { isId, mint, addressKey } = require("../server/val/ids");
const { normalizeParts, parseFreeAddress, displayOf, addressHash } = require("../server/val/normalize");
const { client, q } = require("../server/val/sb");
const { logAccess } = require("../server/val/accessLog");
const { watermarkFor, tileText } = require("../server/val/watermark");
const { isEligible, toValReport, assertValPayload, knownFor, REPORT_COLS, MAX_REPORTS } = require("../server/val/view");
const image = require("../server/val/image");

const ROUTE = "/api/val";
const PHOTO_BUCKET = () => process.env.INSPECTION_PHOTO_BUCKET || "inspection-photos";
const QUARANTINE_BUCKET = () => process.env.VAL_QUARANTINE_BUCKET || "val-quarantine";
const PROOF_BUCKET = () => process.env.VAL_PROOF_BUCKET || "val-proofs";
const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
const MAX_EVIDENCE_PER_REQUEST = 10;
const MAX_EVIDENCE_PER_KIND = 5;
const UPLOAD_WINDOW_MS = 10 * 60 * 1000;
const EVIDENCE_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const ROLES = new Set(["owner", "buyer", "realtor"]);
// Frontend contract (src/valData.mjs): listing | contract | client.
const REALTOR_LINKS = new Set(["listing", "contract", "client"]);
// Frontend kinds: proof | authority | contract | listing_evidence. Older aliases are accepted and stored as the current name.
const KIND_ALIASES = {
  ownership_proof: "proof", authority_doc: "authority", executed_contract: "contract",
  realtor_authorization: "listing_evidence", listing_agreement: "listing_evidence", client_authorization: "authority",
};
const canonKind = (k) => KIND_ALIASES[k] || k;
const KINDS_BY_ROLE = {
  owner: new Set(["proof", "authority"]),
  buyer: new Set(["contract"]),
  realtor: new Set(["contract", "listing_evidence"]),
};
const REQUIRED_KIND = { owner: "proof", buyer: "contract", realtor_contract: "contract" };
const IN_FLIGHT = ["received", "needs_more_evidence"];
const DAY = 86400000;
const PROOF_RETENTION_DAYS = 90;
const DEFAULT_CAP = 3;

const LIMITS = {
  request_create: [5, DAY], request_create_ip: [10, DAY], evidence_upload_url: [20, DAY], evidence_finalize: [20, DAY],
  val_view: [30, 3600000], val_photo: [60, 3600000], val_photo_burst: [12, 60000], read: [120, 3600000],
  write: [30, 3600000], ops: [120, 3600000],
};

const CONSUMER_READ = new Set(["request_list", "grants_list", "withhold_list"]);
const STAFF_ACTIONS = new Set(["ops_queue", "ops_request_get", "ops_decide", "ops_revoke", "ops_withhold_queue",
  "ops_withhold_decide", "ops_confirm_address", "ops_display_hold", "ops_photo_candidates", "ops_photo_import", "ops_photo_upload",
  "ops_photo_preview", "ops_photo_decide", "ops_photo_queue"]);
const ADMIN_ACTIONS = new Set(["ops_ban", "ops_unban", "ops_set_cap", "ops_access_log", "ops_proof_flag", "ops_withhold_clear", "ops_evidence_get"]);
const CONSENT_ACTIONS = new Set(["consent_grant", "consent_withdraw"]);

const enc = () => require("../server/privacy/crypto");
const encJSON = (obj, aad) => enc().encryptField(JSON.stringify(obj), aad);
const decJSON = (e, aad) => { try { return e ? JSON.parse(enc().decryptField(typeof e === "string" ? JSON.parse(e) : e, aad)) : null; } catch (_) { return null; } };
const reqAad = (id, f) => `val_access_requests:${id}:${f}`;
const grantAad = (id) => `val_access_grants:${id}:address`;
const proofAad = (path) => `val-proofs:${path}`;
const iso = (d) => (d instanceof Date ? d : new Date(d)).toISOString();
const str = (v, n = 200) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const digits = (v) => String(v || "").replace(/\D/g, "");

function noStorePrivate(res) {
  res.setHeader("Cache-Control", "no-store, private");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
}
// Legal ruling: per-report 0-100 sub-scores are staff-only. Every VAL JSON response (consumer and staff ops alike;
// no VAL action needs scores) has any score key removed at any depth before it leaves the server. Fail closed.
const { stripScoreFields } = require("../server/privacy/allowlist");
const send = (res, status, body) => res.status(status).json(body && typeof body === "object" ? stripScoreFields(body) : body);
const err = (res, status, code) => send(res, status, { error: code, code });
const unavailable = (res) => err(res, 403, "VAL_UNAVAILABLE");

module.exports = async function handler(req, res) {
  noStorePrivate(res);
  const _setHeader = res.setHeader.bind(res);
  res.setHeader = (k, v) => String(k).toLowerCase() === "cache-control" ? _setHeader(k, "no-store, private") : _setHeader(k, v);
  if (cors(req, res)) return;
  const body = (req.body && typeof req.body === "object") ? req.body : {};
  const action = typeof body.action === "string" ? body.action : "";
  const consentOnly = CONSENT_ACTIONS.has(action) && consentCaptureEnabled();
  if (!valEnabled() && !consentOnly) return err(res, 404, "VAL_UNAVAILABLE");
  if (req.method !== "POST") return err(res, 405, "METHOD_NOT_ALLOWED");

  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
  const requestId = newRequestId();
  const db = client({ SB, SK });
  const now = new Date();

  try {
    try { enc().publicId("acct", "probe"); enc().blindIndex("probe"); enc().encryptField("probe", "probe"); }
    catch (_) { safeLog("error", "val keys missing", { route: ROUTE, code: "PRIVACY_KEYS_MISSING", requestId }); return err(res, 503, "VAL_UNAVAILABLE"); }

    const user = await requireUser(req, res, { SB, SK });
    if (!user) return;
    noStorePrivate(res);
    const role = await getRole(SB, SK, user.id);
    const staff = isStaffRole(role), admin = isAdminRole(role);
    const limit = async (bucket, key = user.id) => {
      const [n, w] = LIMITS[bucket];
      const r = await rateLimit({ SB, SK, bucket: `val_${bucket}`, key, limit: n, windowMs: w });
      return !!(r && r.ok);
    };
    const ctx = { req, res, body, user, role, staff, admin, db, now, requestId, SB, SK, limit };

    if (STAFF_ACTIONS.has(action) || ADMIN_ACTIONS.has(action)) {
      if (!(ADMIN_ACTIONS.has(action) ? admin : staff)) return unavailable(res);
      if (!(await limit("ops"))) return err(res, 429, "RATE_LIMITED");
      return await staffAction(action, ctx);
    }

    if (!isEmailConfirmed(user)) return err(res, 403, "EMAIL_UNCONFIRMED");
    if (CONSENT_ACTIONS.has(action)) {
      if (!(await limit("write"))) return err(res, 429, "RATE_LIMITED");
      return await consentAction(action, ctx);
    }
    const prof = await profileOf(db, user.id);
    if (!prof) return err(res, 503, "VAL_UNAVAILABLE");
    if (prof.val_banned_at) return unavailable(res);
    ctx.cap = Number.isInteger(prof.val_grant_cap) ? prof.val_grant_cap : DEFAULT_CAP;

    switch (action) {
      case "request_create": return await requestCreate(ctx);
      case "evidence_upload":
      case "evidence_upload_url": return await evidenceUploadUrl(ctx);
      case "evidence_finalize": return await evidenceFinalize(ctx);
      case "realtor_confirm_info":
      case "realtor_confirm_lookup": return await realtorConfirmLookup(ctx);
      case "realtor_confirm":
      case "realtor_confirm_accept": return await realtorConfirmAccept(ctx);
      case "realtor_confirm_revoke": return await realtorConfirmRevoke(ctx);
      case "request_list": if (!(await limit("read"))) return err(res, 429, "RATE_LIMITED"); return await requestList(ctx);
      case "grants_list": if (!(await limit("read"))) return err(res, 429, "RATE_LIMITED"); return await grantsList(ctx);
      case "val_view": return await valView(ctx);
      case "val_photo": return await valPhoto(ctx);
      case "grant_close": if (!(await limit("write"))) return err(res, 429, "RATE_LIMITED"); return await grantClose(ctx);
      case "withhold_request": if (!(await limit("write"))) return err(res, 429, "RATE_LIMITED"); return await withholdRequest(ctx);
      case "withhold_list": if (!(await limit("read"))) return err(res, 429, "RATE_LIMITED"); return await withholdList(ctx);
      default: return err(res, 400, "UNKNOWN_ACTION");
    }
  } catch (e) {
    safeLog("error", "val handler error", { route: ROUTE, action, code: (e && e.code) || "SERVER_ERROR", requestId });
    if (!res.headersSent) return err(res, 500, "SERVER_ERROR");
  }
};

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────
async function profileOf(db, id) {
  const rows = await db.get(`profiles?id=eq.${q(id)}&select=id,val_grant_cap,val_banned_at`);
  return rows && rows[0] ? rows[0] : null;
}
async function myRequest(ctx, publicId, cols = "*") {
  if (!isId("request", publicId)) return null;
  const rows = await ctx.db.get(`val_access_requests?public_id=eq.${q(publicId)}&account_id=eq.${q(ctx.user.id)}&select=${cols}`);
  return rows && rows[0] ? rows[0] : null;
}
// Active, unexpired grant owned by the caller (expires lazily). null => VAL_UNAVAILABLE.
async function myActiveGrant(ctx, publicId) {
  if (!isId("grant", publicId)) return null;
  const rows = await ctx.db.get(`val_access_grants?public_id=eq.${q(publicId)}&account_id=eq.${q(ctx.user.id)}&status=eq.active&select=*`);
  const g = rows && rows[0];
  if (!g) return null;
  if (g.ends_at && new Date(g.ends_at) <= ctx.now) { await expireGrant(ctx, g); return null; }
  if (await isWithheld(ctx.db, g.address_hash)) return null;
  return g;
}
async function expireGrant(ctx, g) {
  const upd = await ctx.db.patch(`val_access_grants?id=eq.${q(g.id)}&status=eq.active`, { status: "expired", revoked_at: iso(ctx.now), revoke_reason_code: "expired" });
  if (upd && upd.length) await logAccess(ctx.db, ctx.req, { action: "expired", accountId: g.account_id, grant: g });
}
async function isWithheld(db, hash) {
  const rows = await db.get(`val_address_withholds?address_hash=eq.${q(hash)}&status=eq.active&select=id&limit=1`);
  if (rows === null) return true; // fail closed
  return rows.length > 0;
}
async function activeGrantCount(db, accountId) {
  const rows = await db.get(`val_access_grants?account_id=eq.${q(accountId)}&status=eq.active&select=id,ends_at`);
  return rows === null ? null : rows.length;
}
function grantView(g) {
  const addr = decJSON(g.address_enc, grantAad(g.id)) || {};
  return { grantId: g.public_id, role: g.role, addressDisplay: addr.display || null, address: addr.display ? addr : null,
    startsAt: g.starts_at, endsAt: g.ends_at || null, status: g.status };
}

// ── consumer: requests ──────────────────────────────────────────────────────────────────────────────────────
// Constant shape for any address; never reads inspection_reports.
async function requestCreate(ctx) {
  const { body, res, db, user, now } = ctx;
  if (!(await ctx.limit("request_create"))) return err(res, 429, "RATE_LIMITED");
  const ip = require("../server/val/accessLog").clientIp(ctx.req) || "unknown";
  if (!(await ctx.limit("request_create_ip", `ip:${ip}`))) return err(res, 429, "RATE_LIMITED");
  const role = str(body.role, 20);
  if (!ROLES.has(role)) return err(res, 400, "INVALID_ROLE");
  if (body.attested !== true) return err(res, 400, "ATTESTATION_REQUIRED");
  const norm = normalizeParts(body.address);
  if (!norm.ok) return err(res, 400, "ADDRESS_INVALID");
  const legalName = str(body.legalName, 120);
  if (legalName.length < 2) return err(res, 400, "LEGAL_NAME_REQUIRED");
  const entityName = str(body.entityName, 160);
  let trecDigits = "", linkPath = null, closingDate = null;
  let listingRef = null, clientEmail = null;
  if (role === "realtor") {
    trecDigits = digits(body.trecLicense);
    linkPath = str(body.linkPath, 40);
    // A license number alone is never enough: written authorization tied to this address is required too.
    if (trecDigits.length < 4 || trecDigits.length > 16) return err(res, 400, "TREC_LICENSE_REQUIRED");
    if (!REALTOR_LINKS.has(linkPath)) return err(res, 400, "AUTHORIZATION_PATH_REQUIRED");
    if (linkPath === "listing") {
      listingRef = str(body.listingRef, 80);
      if (!listingRef) return err(res, 400, "LISTING_REF_REQUIRED");
    }
    if (linkPath === "client") {
      clientEmail = str(body.clientEmail, 254).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clientEmail)) return err(res, 400, "CLIENT_EMAIL_INVALID");
    }
  }
  if (role === "buyer" || (role === "realtor" && linkPath === "contract")) {
    if (body.closingDate != null && body.closingDate !== "") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.closingDate)) || isNaN(Date.parse(body.closingDate))) return err(res, 400, "CLOSING_DATE_INVALID");
      closingDate = String(body.closingDate);
    }
  }
  // Cap: active grants + in-flight requests count toward the cap (no queue of 20 pending reviews).
  const n = await activeGrantCount(db, user.id);
  const pending = await db.get(`val_access_requests?account_id=eq.${q(user.id)}&status=in.(${IN_FLIGHT.join(",")})&select=id`);
  if (n === null || pending === null) return err(res, 503, "VAL_UNAVAILABLE");
  if (n + pending.length >= ctx.cap) return err(res, 409, "VAL_CAP_REACHED");

  const id = crypto.randomUUID();
  const public_id = mint("request", id);
  const hash = addressHash(norm.canonical);
  const row = {
    id, public_id, account_id: user.id, role, address_hash: hash, address_key: addressKey(hash),
    address_enc: encJSON(displayOf(norm.parts), reqAad(id, "address")),
    legal_name_enc: encJSON({ v: legalName }, reqAad(id, "legal_name")),
    entity_name_enc: entityName ? encJSON({ v: entityName }, reqAad(id, "entity_name")) : null,
    trec_license_enc: trecDigits ? encJSON({ v: trecDigits }, reqAad(id, "trec")) : null,
    trec_license_hash: trecDigits ? enc().blindIndex(`trec|${trecDigits}`) : null,
    trec_check_result: trecDigits ? "unconfirmed" : null,
    link_path: linkPath, listing_ref: listingRef, closing_date: closingDate, attested_at: iso(now), status: "received",
    created_at: iso(now), updated_at: iso(now),
  };
  const saved = await db.insert("val_access_requests", row);
  if (!saved) return err(res, 500, "SAVE_FAILED");
  await logAccess(db, ctx.req, { action: "verification_submitted", accountId: user.id, addressKey: row.address_key, request: public_id });
  if (role === "realtor" && linkPath === "client") {
    // Constant response: never tell the realtor whether the email matched. Confirmation is emailed only
    // when the address already has a verified client (active grant) on that account.
    try { await maybeSendRealtorConfirm(ctx, { ...row, id, public_id }, clientEmail, hash); }
    catch (_) { safeLog("error", "val confirm email failed", { route: ROUTE, code: "CONFIRM_EMAIL_FAILED", requestId: ctx.requestId }); }
  }
  return send(res, 200, { requestId: public_id, status: "received" });
}

async function evidenceUploadUrl(ctx) {
  const { body, res, db, now } = ctx;
  if (!(await ctx.limit("evidence_upload_url"))) return err(res, 429, "RATE_LIMITED");
  const r = await myRequest(ctx, body.requestId, "id,public_id,role,status");
  if (!r || !IN_FLIGHT.includes(r.status)) return unavailable(res);
  const kind = canonKind(str(body.kind, 40)), contentType = str(body.contentType, 60).toLowerCase();
  const size = Number(body.sizeBytes != null ? body.sizeBytes : body.bytes);
  if (!KINDS_BY_ROLE[r.role].has(kind)) return err(res, 400, "EVIDENCE_KIND_INVALID");
  if (!EVIDENCE_TYPES.has(contentType)) return err(res, 415, "EVIDENCE_TYPE_NOT_ALLOWED");
  if (!Number.isInteger(size) || size < 1 || size > MAX_EVIDENCE_BYTES) return err(res, 413, "EVIDENCE_TOO_LARGE");
  const existing = await db.get(`val_proof_documents?request_id=eq.${q(r.id)}&status=in.(awaiting_upload,stored)&select=id,kind`);
  if (existing === null) return err(res, 503, "VAL_UNAVAILABLE");
  if (existing.length >= MAX_EVIDENCE_PER_REQUEST) return err(res, 409, "EVIDENCE_LIMIT_REACHED");
  if (existing.filter((d) => d.kind === kind).length >= MAX_EVIDENCE_PER_KIND) return err(res, 409, "EVIDENCE_LIMIT_REACHED");
  const id = crypto.randomUUID(), public_id = mint("evidence", id);
  const path = `${r.public_id}/${public_id}`; // server-generated; no names or file names in paths
  const expires = new Date(now.getTime() + UPLOAD_WINDOW_MS);
  const saved = await db.insert("val_proof_documents", { id, public_id, request_id: r.id, kind, content_type: contentType,
    declared_size_bytes: size, status: "awaiting_upload", quarantine_path: path, upload_expires_at: iso(expires), created_at: iso(now) });
  if (!saved) return err(res, 500, "SAVE_FAILED");
  const uploadUrl = await db.storage.signUpload(QUARANTINE_BUCKET(), path);
  if (!uploadUrl) { await db.patch(`val_proof_documents?id=eq.${q(id)}`, { status: "expired" }); return err(res, 503, "UPLOAD_UNAVAILABLE"); }
  return send(res, 200, { evidenceId: public_id, uploadUrl, method: "PUT", headers: { "Content-Type": contentType, "x-upsert": "false" },
    expiresAt: iso(expires), maxBytes: MAX_EVIDENCE_BYTES });
}

// Verify the quarantined upload (deadline, size, magic bytes), encrypt it into restricted storage, delete the
// quarantine copy. Any failure deletes the quarantine copy too.
async function evidenceFinalize(ctx) {
  const { body, res, db, now, user } = ctx;
  if (!(await ctx.limit("evidence_finalize"))) return err(res, 429, "RATE_LIMITED");
  if (!isId("evidence", body.evidenceId) || !isId("request", body.requestId)) return unavailable(res);
  const rows = await db.get(`val_proof_documents?public_id=eq.${q(body.evidenceId)}&select=*`);
  const d = rows && rows[0];
  if (!d) return unavailable(res);
  const reqs = await db.get(`val_access_requests?id=eq.${q(d.request_id)}&account_id=eq.${q(user.id)}&select=id,public_id,status`);
  const r = reqs && reqs[0];
  if (!r || r.public_id !== body.requestId || !IN_FLIGHT.includes(r.status)) return unavailable(res);
  if (d.status === "stored") return send(res, 200, { evidenceId: d.public_id, status: "stored" });
  if (d.status !== "awaiting_upload") return unavailable(res);
  const qb = QUARANTINE_BUCKET();
  const reject = async (status, code, httpStatus) => {
    await db.storage.remove(qb, [d.quarantine_path]);
    await db.patch(`val_proof_documents?id=eq.${q(d.id)}`, { status, quarantine_path: null });
    return err(res, httpStatus, code);
  };
  if (new Date(d.upload_expires_at) < now) return reject("expired", "UPLOAD_EXPIRED", 410);
  const bytes = await db.storage.get(qb, d.quarantine_path);
  if (!bytes) return err(res, 409, "UPLOAD_NOT_FOUND");
  if (bytes.length > MAX_EVIDENCE_BYTES || bytes.length < 16) return reject("rejected", "EVIDENCE_REJECTED", 422);
  if (image.sniffType(bytes) !== d.content_type) return reject("rejected", "EVIDENCE_REJECTED", 422);
  const path = d.quarantine_path;
  let blob;
  try { blob = enc().encryptBytes(bytes, proofAad(path)); } catch (_) { return err(res, 503, "VAL_UNAVAILABLE"); }
  const stored = await db.storage.put(PROOF_BUCKET(), path, blob);
  if (!stored) return err(res, 503, "STORE_FAILED");
  const removed = await db.storage.remove(qb, [path]);
  const upd = await db.patch(`val_proof_documents?id=eq.${q(d.id)}&status=eq.awaiting_upload`, {
    status: "stored", size_bytes: bytes.length, storage_path: path, finalized_at: iso(now), quarantine_path: removed ? null : path });
  if (!upd || !upd.length) return err(res, 409, "FINALIZE_CONFLICT");
  if (r.status === "needs_more_evidence") await db.patch(`val_access_requests?id=eq.${q(r.id)}`, { status: "received", updated_at: iso(now) });
  await logAccess(db, ctx.req, { action: "evidence_uploaded", accountId: user.id, request: r.public_id });
  return send(res, 200, { evidenceId: d.public_id, status: "stored" });
}

async function requestList(ctx) {
  const rows = await ctx.db.get(`val_access_requests?account_id=eq.${q(ctx.user.id)}&select=id,public_id,role,status,staff_message,updated_at,created_at&order=created_at.desc&limit=50`);
  if (rows === null) return err(ctx.res, 503, "VAL_UNAVAILABLE");
  const ids = rows.map((r) => r.id);
  const docs = ids.length ? await ctx.db.get(`val_proof_documents?request_id=in.(${ids.map(q).join(",")})&select=request_id,public_id,kind,status`) : [];
  return send(ctx.res, 200, { requests: rows.map((r) => ({
    requestId: r.public_id, role: r.role, status: r.status, updatedAt: r.updated_at || r.created_at,
    message: r.status === "needs_more_evidence" || r.status === "denied" ? r.staff_message || null : null,
    evidence: (docs || []).filter((x) => x.request_id === r.id && x.status !== "deleted").map((x) => ({ evidenceId: x.public_id, kind: x.kind, status: x.status })),
  })) });
}

async function grantsList(ctx) {
  const rows = await ctx.db.get(`val_access_grants?account_id=eq.${q(ctx.user.id)}&status=eq.active&select=*&order=created_at.desc`);
  if (rows === null) return err(ctx.res, 503, "VAL_UNAVAILABLE");
  const live = [];
  for (const g of rows) {
    if (g.ends_at && new Date(g.ends_at) <= ctx.now) { await expireGrant(ctx, g); continue; }
    live.push(grantView(g));
  }
  return send(ctx.res, 200, { max: ctx.cap, used: live.length, grants: live });
}

// ── consumer: VAL View + photos ─────────────────────────────────────────────────────────────────────────────
async function eligibleReports(ctx, g, { onlyReportId = null } = {}) {
  let path = `inspection_reports?address_hash=eq.${q(g.address_hash)}&address_match_status=eq.confident&val_sharing_consent=is.true` +
    `&val_sharing_withdrawn_at=is.null&val_display_hold=is.false&review_status=eq.approved&archived_at=is.null`;
  if (onlyReportId) path += `&id=eq.${q(onlyReportId)}`;
  path += `&select=${REPORT_COLS}&order=report_year.desc&limit=${MAX_REPORTS}`;
  const rows = await ctx.db.get(path);
  if (rows === null) return null;
  return rows.filter((r) => isEligible(r, { addressHash: g.address_hash }));
}

async function valView(ctx) {
  const { res, body, db, user } = ctx;
  if (!(await ctx.limit("val_view"))) return err(res, 429, "RATE_LIMITED");
  const g = await myActiveGrant(ctx, body.grantId);
  if (!g) return unavailable(res);
  const reports = await eligibleReports(ctx, g);
  if (reports === null) return err(res, 503, "VAL_UNAVAILABLE");
  const photos = reports.length
    ? await db.get(`val_treated_photos?report_id=in.(${reports.map((r) => q(r.id)).join(",")})&status=eq.approved&select=public_id,report_id,width,height,caption,qa_approved_at&order=created_at.asc`)
    : [];
  const out = [];
  for (const r of reports) {
    try {
      const v = toValReport(r, { photos: (photos || []).filter((p) => p.report_id === r.id && p.qa_approved_at).slice(0, 40) });
      assertValPayload({ reports: [v], watermark: { accountRef: "acct_x" } });
      out.push(v);
    } catch (_) {
      // Fail closed: omit the report; tell staff only the finding type (no content).
      safeLog("warn", "val report omitted by payload gate", { route: ROUTE, code: "VAL_PAYLOAD_BLOCKED", requestId: ctx.requestId });
    }
  }
  const addr = decJSON(g.address_enc, grantAad(g.id));
  if (!addr) return err(res, 503, "VAL_UNAVAILABLE");
  const wm = watermarkFor(user.id, ctx.now);
  if (!wm || !/^acct_[A-Za-z0-9_-]{22}$/.test(wm.accountRef)) return err(res, 503, "VAL_UNAVAILABLE");
  const payload = { address: { display: addr.display, line1: addr.line1, unit: addr.unit || null, city: addr.city, state: addr.state, zip5: addr.zip5 },
    reports: out, watermark: wm };
  assertValPayload(payload);
  if (out.length) for (const v of out) await logAccess(db, ctx.req, { action: "view", accountId: user.id, grant: g, report: v.id });
  else await logAccess(db, ctx.req, { action: "view", accountId: user.id, grant: g });
  return send(res, 200, payload);
}

async function valPhoto(ctx) {
  const { res, body, db, user } = ctx;
  if (!(await ctx.limit("val_photo"))) return err(res, 429, "RATE_LIMITED");
  if (!(await ctx.limit("val_photo_burst", `${user.id}:${String(body.grantId || "").slice(0, 30)}`))) return err(res, 429, "RATE_LIMITED");
  if (!isId("photo", body.photoId)) return unavailable(res);
  const g = await myActiveGrant(ctx, body.grantId);
  if (!g) return unavailable(res);
  const prow = await db.get(`val_treated_photos?public_id=eq.${q(body.photoId)}&status=eq.approved&select=*`);
  const p = prow && prow[0];
  if (!p || !p.qa_approved_at) return unavailable(res);
  const reports = await eligibleReports(ctx, g, { onlyReportId: p.report_id });
  if (!reports || !reports.length) return unavailable(res);
  const obj = await photoStore.readPhoto(ctx.SB, ctx.SK, PHOTO_BUCKET(), p.storage_path);
  if (!obj || !obj.encrypted) return unavailable(res); // never serve plaintext or a signed URL
  const wm = watermarkFor(user.id, ctx.now);
  let out;
  try { out = await image.watermarkImage(obj.bytes, tileText(wm)); } catch (_) { return err(res, 503, "VAL_UNAVAILABLE"); }
  await logAccess(db, ctx.req, { action: "photo_view", accountId: user.id, grant: g, report: reports[0].public_id, photo: p.public_id });
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("X-Val-Watermark-Account", wm.accountRef);
  res.setHeader("X-Val-Watermark-Issued-At", wm.issuedAt);
  return res.status(200).send(out.bytes);
}

async function grantClose(ctx) {
  const g = await myActiveGrant(ctx, ctx.body.grantId);
  if (!g) return unavailable(ctx.res);
  const upd = await ctx.db.patch(`val_access_grants?id=eq.${q(g.id)}&status=eq.active`, { status: "closed", revoked_at: iso(ctx.now), revoke_reason_code: "user_close" });
  if (!upd || !upd.length) return unavailable(ctx.res);
  await logAccess(ctx.db, ctx.req, { action: "grant_closed", accountId: ctx.user.id, grant: g });
  return send(ctx.res, 200, { ok: true });
}

// ── consumer: owner withhold (free; staff verify ownership before it takes effect) ─────────────────────────
async function withholdRequest(ctx) {
  const { res, db, user, now } = ctx;
  const g = await myActiveGrant(ctx, ctx.body.grantId);
  if (!g || g.role !== "owner") return unavailable(res);
  const open = await db.get(`val_address_withholds?address_hash=eq.${q(g.address_hash)}&requested_by=eq.${q(user.id)}&status=in.(pending_review,active)&select=public_id,status`);
  if (open === null) return err(res, 503, "VAL_UNAVAILABLE");
  if (open.length) return send(res, 200, { withholdId: open[0].public_id, status: open[0].status });
  const id = crypto.randomUUID(), public_id = mint("withhold", id);
  const saved = await db.insert("val_address_withholds", { id, public_id, address_hash: g.address_hash, address_key: g.address_key,
    requested_by: user.id, grant_id: g.id, status: "pending_review", created_at: iso(now) });
  if (!saved) return err(res, 500, "SAVE_FAILED");
  await logAccess(db, ctx.req, { action: "withhold_requested", accountId: user.id, grant: g });
  return send(res, 200, { withholdId: public_id, status: "pending_review" });
}

async function withholdList(ctx) {
  const rows = await ctx.db.get(`val_address_withholds?requested_by=eq.${q(ctx.user.id)}&select=public_id,status,created_at,applied_at&order=created_at.desc&limit=20`);
  if (rows === null) return err(ctx.res, 503, "VAL_UNAVAILABLE");
  return send(ctx.res, 200, { withholds: rows.map((w) => ({ withholdId: w.public_id, status: w.status, requestedAt: w.created_at, appliedAt: w.applied_at || null })) });
}

// ── uploader consent (opt-in for existing reports, and withdrawal) ─────────────────────────────────────────
async function consentAction(action, ctx) {
  const { res, body, db, user, now } = ctx;
  if (!isId("report", body.reportId)) return unavailable(res);
  const rows = await db.get(`inspection_reports?public_id=eq.${q(body.reportId)}&submitted_by=eq.${q(user.id)}&select=id,public_id,pii_enc,address_hash,address_match_status,archived_at`);
  const r = rows && rows[0];
  if (!r || r.archived_at) return unavailable(res);
  if (action === "consent_withdraw") {
    const upd = await db.patch(`inspection_reports?id=eq.${q(r.id)}`, { val_sharing_withdrawn_at: iso(now) });
    if (!upd) return err(res, 500, "SAVE_FAILED");
    await logAccess(db, ctx.req, { action: "consent_withdrawn", accountId: user.id, report: r.public_id });
    return send(res, 200, { ok: true, sharingConsent: false });
  }
  const parsed = parseSharingConsent(body.sharingConsent != null ? body.sharingConsent : body);
  if (!parsed.consent) return err(res, 400, "ATTESTATION_REQUIRED");
  const patch = { val_sharing_consent: true, val_sharing_consent_source: "uploader_opt_in",
    val_sharing_consent_version: parsed.version, val_sharing_consented_at: iso(now),
    val_sharing_client_consented_at: parsed.clientConsentedAt, val_sharing_withdrawn_at: null };
  if (!r.address_hash) Object.assign(patch, addressColumnsFor(r));
  const upd = await db.patch(`inspection_reports?id=eq.${q(r.id)}`, patch);
  if (!upd) return err(res, 500, "SAVE_FAILED");
  await logAccess(db, ctx.req, { action: "consent_given", accountId: user.id, report: r.public_id });
  return send(res, 200, { ok: true, sharingConsent: true });
}

// address_hash + match status from the encrypted vault address. Complete parses => confident; else unconfirmed.
function addressColumnsFor(row) {
  const { decryptRowIdentity } = require("../server/privacy/views");
  const pii = decryptRowIdentity(row);
  const p = parseFreeAddress(pii.propertyAddress || "");
  return p.ok ? { address_hash: addressHash(p.canonical), address_match_status: "confident" } : { address_match_status: "unconfirmed" };
}

// ── staff / admin ──────────────────────────────────────────────────────────────────────────────────────────
async function staffAction(action, ctx) {
  const { res, body, db, user, now } = ctx;
  const audit = (a, extra = {}) => writeAudit({ SB: ctx.SB, SK: ctx.SK }, { actor: user.id, action: a, request_id: ctx.requestId, ...extra });
  const getRequest = async (publicId) => {
    if (!isId("request", publicId)) return null;
    const rows = await db.get(`val_access_requests?public_id=eq.${q(publicId)}&select=*`);
    return rows && rows[0] ? rows[0] : null;
  };
  const getGrant = async (publicId) => {
    if (!isId("grant", publicId)) return null;
    const rows = await db.get(`val_access_grants?public_id=eq.${q(publicId)}&select=*`);
    return rows && rows[0] ? rows[0] : null;
  };
  const getReport = async (publicId, cols) => {
    if (!isId("report", publicId)) return null;
    const rows = await db.get(`inspection_reports?public_id=eq.${q(publicId)}&select=${cols}`);
    return rows && rows[0] ? rows[0] : null;
  };
  const revokeGrants = async (grants, reason) => {
    let n = 0;
    for (const g of grants) {
      const upd = await db.patch(`val_access_grants?id=eq.${q(g.id)}&status=eq.active`, { status: "revoked", revoked_at: iso(now), revoke_reason_code: reason });
      if (upd && upd.length) { n++; await logAccess(db, ctx.req, { action: "revoked", accountId: g.account_id, grant: g, reviewerId: user.id }); }
    }
    return n;
  };

  switch (action) {
    case "ops_queue": {
      const rows = await db.get(`val_access_requests?status=in.(${IN_FLIGHT.join(",")})&select=id,public_id,role,status,link_path,checklist,created_at&order=created_at.asc&limit=100`);
      if (rows === null) return err(res, 503, "VAL_UNAVAILABLE");
      const ids = rows.map((r) => r.id);
      const docs = ids.length ? (await db.get(`val_proof_documents?request_id=in.(${ids.map(q).join(",")})&status=eq.stored&select=request_id`)) || [] : [];
      return send(res, 200, { queue: rows.map((r) => ({ requestId: r.public_id, role: r.role, status: r.status, linkPath: r.link_path || null,
        ageHours: Math.floor((now - new Date(r.created_at)) / 3600000), checklist: r.checklist || {}, evidenceCount: docs.filter((d) => d.request_id === r.id).length })) });
    }
    case "ops_request_get": {
      const r = await getRequest(body.requestId);
      if (!r) return unavailable(res);
      const docs = (await db.get(`val_proof_documents?request_id=eq.${q(r.id)}&select=public_id,kind,content_type,size_bytes,status,legal_hold,suspected_fraud,delete_after`)) || [];
      const grants = await activeGrantCount(db, r.account_id);
      const prof = await profileOf(db, r.account_id);
      await logAccess(db, ctx.req, { action: "staff_access", accountId: r.account_id, addressKey: r.address_key, request: r.public_id, reviewerId: user.id });
      return send(res, 200, {
        requestId: r.public_id, role: r.role, status: r.status, createdAt: r.created_at,
        address: decJSON(r.address_enc, reqAad(r.id, "address")),
        legalName: (decJSON(r.legal_name_enc, reqAad(r.id, "legal_name")) || {}).v || null,
        entityName: (decJSON(r.entity_name_enc, reqAad(r.id, "entity_name")) || {}).v || null,
        trecLicense: (decJSON(r.trec_license_enc, reqAad(r.id, "trec")) || {}).v || null,
        trecCheckResult: r.trec_check_result || null, linkPath: r.link_path || null, listingRef: r.listing_ref || null, closingDate: r.closing_date || null,
        clientConfirmation: r.link_path === "client" ? await confirmationStatus(db, r.id) : null,
        checklist: r.checklist || {}, staffMessage: r.staff_message || null,
        addressWithheld: await isWithheld(db, r.address_hash),
        account: { activeGrants: grants, cap: prof && Number.isInteger(prof.val_grant_cap) ? prof.val_grant_cap : DEFAULT_CAP, banned: !!(prof && prof.val_banned_at) },
        evidence: docs.map((d) => ({ evidenceId: d.public_id, kind: d.kind, contentType: d.content_type, sizeBytes: d.size_bytes, status: d.status,
          legalHold: !!d.legal_hold, suspectedFraud: !!d.suspected_fraud, deleteAfter: d.delete_after || null })),
      });
    }
    case "ops_evidence_get": {
      if (!isId("evidence", body.evidenceId)) return unavailable(res);
      const rows = await db.get(`val_proof_documents?public_id=eq.${q(body.evidenceId)}&status=eq.stored&select=*`);
      const d = rows && rows[0];
      if (!d || !d.storage_path) return unavailable(res);
      const blob = await db.storage.get(PROOF_BUCKET(), d.storage_path);
      if (!blob) return unavailable(res);
      let bytes;
      try { bytes = enc().decryptBytes(blob, proofAad(d.storage_path)); } catch (_) { return unavailable(res); }
      const reqRow = (await db.get(`val_access_requests?id=eq.${q(d.request_id)}&select=public_id,account_id,address_key`)) || [];
      await logAccess(db, ctx.req, { action: "staff_access", accountId: reqRow[0] && reqRow[0].account_id, addressKey: reqRow[0] && reqRow[0].address_key,
        request: reqRow[0] && reqRow[0].public_id, reviewerId: user.id });
      res.setHeader("Content-Type", d.content_type);
      res.setHeader("Content-Disposition", `attachment; filename="${d.public_id}"`);
      return res.status(200).send(bytes);
    }
    case "ops_decide": {
      const r = await getRequest(body.requestId);
      if (!r || !IN_FLIGHT.includes(r.status)) return err(res, 409, "NOT_PENDING");
      const decision = str(body.decision, 30);
      if (!["approve", "deny", "needs_more_evidence"].includes(decision)) return err(res, 400, "INVALID_DECISION");
      const checklist = cleanChecklist(body.checklist);
      const message = str(body.message, 300);
      if (message && scanDeep(message).length) return err(res, 400, "MESSAGE_MUST_BE_GENERIC");
      const decisionAt = iso(now);
      const setProofClock = () => db.patch(`val_proof_documents?request_id=eq.${q(r.id)}&deleted_at=is.null`, { delete_after: iso(new Date(now.getTime() + PROOF_RETENTION_DAYS * DAY)) });
      if (decision === "needs_more_evidence") {
        await db.patch(`val_access_requests?id=eq.${q(r.id)}`, { status: "needs_more_evidence", checklist, staff_message: message || null, reviewer_id: user.id, reviewed_at: decisionAt, updated_at: decisionAt });
        await logAccess(db, ctx.req, { action: "needs_more_evidence", accountId: r.account_id, addressKey: r.address_key, request: r.public_id, reviewerId: user.id });
        return send(res, 200, { ok: true, status: "needs_more_evidence" });
      }
      if (decision === "deny") {
        await db.patch(`val_access_requests?id=eq.${q(r.id)}`, { status: "denied", checklist: { ...checklist, decision: "deny" }, staff_message: message || null, reviewer_id: user.id, reviewed_at: decisionAt, decision_at: decisionAt, updated_at: decisionAt });
        await setProofClock();
        await logAccess(db, ctx.req, { action: "denied", accountId: r.account_id, addressKey: r.address_key, request: r.public_id, reviewerId: user.id });
        await audit("val_request_denied", { target_type: "val_request", target_id: r.public_id, item_count: 1 });
        return send(res, 200, { ok: true, status: "denied" });
      }
      // approve
      const docs = await db.get(`val_proof_documents?request_id=eq.${q(r.id)}&status=eq.stored&select=kind`);
      const hasKind = (k) => !!(docs && docs.some((d) => canonKind(d.kind) === k));
      if (r.role === "owner" && !hasKind("proof")) return err(res, 409, "REQUIRED_EVIDENCE_MISSING");
      if (r.role === "owner" && r.entity_name_enc && !hasKind("authority")) return err(res, 409, "REQUIRED_EVIDENCE_MISSING");
      if (r.role === "buyer" && !hasKind("contract")) return err(res, 409, "REQUIRED_EVIDENCE_MISSING");
      if (r.role === "realtor" && r.link_path === "contract" && !hasKind("contract")) return err(res, 409, "REQUIRED_EVIDENCE_MISSING");
      if (r.role === "realtor") {
        if (checklist.realtor_license_active !== "active") return err(res, 409, "TREC_LICENSE_NOT_VERIFIED");
        if (r.link_path === "client") {
          const conf = await db.get(`val_realtor_confirmations?realtor_request_id=eq.${q(r.id)}&select=confirmed_at,revoked_at,expires_at`);
          const okc = conf && conf.some((c) => c.confirmed_at && !c.revoked_at);
          if (!okc) return err(res, 409, "CLIENT_CONFIRMATION_REQUIRED");
        } else if (checklist.realtor_authorization_matches_address !== "Y") {
          return err(res, 409, "AUTHORIZATION_NOT_VERIFIED");
        }
      }
      if (r.role === "owner" && checklist.proof_consistent !== "Y") return err(res, 409, "OWNERSHIP_NOT_VERIFIED");
      if (r.role === "buyer" && checklist.buyer_contract_executed !== "Y") return err(res, 409, "CONTRACT_NOT_VERIFIED");
      if (r.role === "realtor" && r.link_path === "contract" && checklist.buyer_contract_executed !== "Y") return err(res, 409, "CONTRACT_NOT_VERIFIED");
      if (await isWithheld(db, r.address_hash)) return err(res, 409, "ADDRESS_WITHHELD");
      const prof = await profileOf(db, r.account_id);
      if (!prof || prof.val_banned_at) return err(res, 409, "ACCOUNT_BANNED");
      const cap = Number.isInteger(prof.val_grant_cap) ? prof.val_grant_cap : DEFAULT_CAP;
      const n = await activeGrantCount(db, r.account_id);
      if (n === null) return err(res, 503, "VAL_UNAVAILABLE");
      if (n >= cap) return err(res, 409, "VAL_CAP_REACHED");
      const dup = await db.get(`val_access_grants?account_id=eq.${q(r.account_id)}&address_hash=eq.${q(r.address_hash)}&status=eq.active&select=id`);
      if (dup && dup.length) return err(res, 409, "GRANT_EXISTS");
      let endsAt;
      if (r.role === "realtor" && r.link_path === "client" && (body.endsAt == null || body.endsAt === "")) {
        const cg = r.client_account_id ? await db.get(`val_access_grants?account_id=eq.${q(r.client_account_id)}&address_hash=eq.${q(r.address_hash)}&status=eq.active&select=ends_at`) : [];
        endsAt = (cg && cg[0] && cg[0].ends_at) ? cg[0].ends_at : null; // open-ended if the client's grant is
      } else {
        endsAt = grantEnd(r, body.endsAt, now);
        if (endsAt === false) return err(res, 400, "ENDS_AT_INVALID");
      }
      const addr = decJSON(r.address_enc, reqAad(r.id, "address"));
      if (!addr) return err(res, 503, "VAL_UNAVAILABLE");
      const gid = crypto.randomUUID(), gpub = mint("grant", gid);
      const grant = await db.insert("val_access_grants", { id: gid, public_id: gpub, account_id: r.account_id, request_id: r.id, role: r.role,
        address_hash: r.address_hash, address_key: r.address_key, address_enc: encJSON(addr, grantAad(gid)), scope: "eligible_reports",
        status: "active", starts_at: decisionAt, ends_at: endsAt, reviewer_id: user.id, created_at: decisionAt });
      if (!grant) return err(res, 409, "GRANT_FAILED"); // includes the DB cap trigger / one-active unique index
      await db.patch(`val_access_requests?id=eq.${q(r.id)}`, { status: "approved", checklist: { ...checklist, decision: "approve", cap_ok: "Y" },
        staff_message: null, reviewer_id: user.id, reviewed_at: decisionAt, decision_at: decisionAt, updated_at: decisionAt,
        ...(r.role === "realtor" ? { trec_check_result: "active", trec_check_at: decisionAt } : {}) });
      await setProofClock();
      await logAccess(db, ctx.req, { action: "approved", accountId: r.account_id, grant: { public_id: gpub, role: r.role, address_key: r.address_key }, request: r.public_id, reviewerId: user.id });
      await audit("val_request_approved", { target_type: "val_grant", target_id: gpub, item_count: 1 });
      return send(res, 200, { ok: true, status: "approved", grantId: gpub, endsAt });
    }
    case "ops_revoke": {
      const g = await getGrant(body.grantId);
      if (!g || g.status !== "active") return unavailable(res);
      const reason = str(body.reasonCode, 40);
      const allowed = ["contract_ended", "listing_inactive", "license_inactive", "client_revoked", "false_evidence", "other"];
      if (!allowed.includes(reason)) return err(res, 400, "INVALID_REASON");
      const n = await revokeGrants([g], reason);
      await audit("val_grant_revoked", { target_type: "val_grant", target_id: g.public_id, item_count: n, meta: { reason_code: reason } });
      return send(res, 200, { ok: true, revoked: n });
    }
    case "ops_withhold_queue": {
      const rows = await db.get(`val_address_withholds?status=eq.pending_review&select=id,public_id,grant_id,address_key,created_at&order=created_at.asc&limit=100`);
      if (rows === null) return err(res, 503, "VAL_UNAVAILABLE");
      const out = [];
      for (const w of rows) {
        const g = w.grant_id ? ((await db.get(`val_access_grants?id=eq.${q(w.grant_id)}&select=public_id,role,status`)) || [])[0] : null;
        out.push({ withholdId: w.public_id, addressKey: w.address_key, requestedAt: w.created_at,
          ownerGrant: g ? { grantId: g.public_id, role: g.role, status: g.status } : null });
      }
      return send(res, 200, { queue: out });
    }
    case "ops_withhold_decide": {
      if (!isId("withhold", body.withholdId)) return unavailable(res);
      const rows = await db.get(`val_address_withholds?public_id=eq.${q(body.withholdId)}&select=*`);
      const w = rows && rows[0];
      if (!w || w.status !== "pending_review") return err(res, 409, "NOT_PENDING");
      const decision = str(body.decision, 20);
      if (decision === "reject") {
        await db.patch(`val_address_withholds?id=eq.${q(w.id)}`, { status: "rejected", reviewer_id: user.id, reviewed_at: iso(now) });
        await logAccess(db, ctx.req, { action: "withhold_rejected", accountId: w.requested_by, addressKey: w.address_key, reviewerId: user.id });
        return send(res, 200, { ok: true, status: "rejected" });
      }
      if (decision !== "approve") return err(res, 400, "INVALID_DECISION");
      if (body.ownershipVerified !== true) return err(res, 409, "OWNERSHIP_NOT_VERIFIED");
      const upd = await db.patch(`val_address_withholds?id=eq.${q(w.id)}&status=eq.pending_review`, { status: "active", reviewer_id: user.id, reviewed_at: iso(now), applied_at: iso(now) });
      if (!upd || !upd.length) return err(res, 409, "NOT_PENDING");
      const active = (await db.get(`val_access_grants?address_hash=eq.${q(w.address_hash)}&status=eq.active&select=*`)) || [];
      const n = await revokeGrants(active, "withhold");
      await logAccess(db, ctx.req, { action: "withhold_applied", accountId: w.requested_by, addressKey: w.address_key, reviewerId: user.id });
      await audit("val_withhold_applied", { target_type: "val_withhold", target_id: w.public_id, item_count: n });
      return send(res, 200, { ok: true, status: "active", grantsRevoked: n });
    }
    case "ops_withhold_clear": {
      if (!isId("withhold", body.withholdId)) return unavailable(res);
      const upd = await db.patch(`val_address_withholds?public_id=eq.${q(body.withholdId)}&status=eq.active`, { status: "cleared", cleared_at: iso(now), reviewer_id: user.id });
      if (!upd || !upd.length) return err(res, 409, "NOT_ACTIVE");
      await logAccess(db, ctx.req, { action: "withhold_cleared", accountId: upd[0].requested_by, addressKey: upd[0].address_key, reviewerId: user.id });
      return send(res, 200, { ok: true, status: "cleared" });
    }
    case "ops_confirm_address": {
      const r = await getReport(body.reportId, "id,public_id,pii_enc");
      if (!r) return unavailable(res);
      const status = str(body.status, 20);
      if (!["confident", "unmatched", "unconfirmed"].includes(status)) return err(res, 400, "INVALID_STATUS");
      const patch = { address_match_status: status, address_match_checked_by: user.id, address_match_checked_at: iso(now) };
      if (body.address) {
        const norm = normalizeParts(body.address);
        if (!norm.ok) return err(res, 400, "ADDRESS_INVALID");
        patch.address_hash = addressHash(norm.canonical);
      } else if (status === "confident") {
        const cols = addressColumnsFor(r);
        if (!cols.address_hash) return err(res, 409, "ADDRESS_REQUIRED");
        patch.address_hash = cols.address_hash;
      }
      const upd = await db.patch(`inspection_reports?id=eq.${q(r.id)}`, patch);
      if (!upd) return err(res, 500, "SAVE_FAILED");
      await audit("val_address_confirmed", { target_type: "report", target_id: r.public_id, item_count: 1, meta: { result: status } });
      return send(res, 200, { ok: true, addressMatchStatus: status });
    }
    case "ops_display_hold": {
      const r = await getReport(body.reportId, "id,public_id");
      if (!r) return unavailable(res);
      const upd = await db.patch(`inspection_reports?id=eq.${q(r.id)}`, { val_display_hold: body.hold === true });
      if (!upd) return err(res, 500, "SAVE_FAILED");
      await audit("val_display_hold", { target_type: "report", target_id: r.public_id, item_count: 1, meta: { result: body.hold === true ? "on" : "off" } });
      return send(res, 200, { ok: true, displayHold: body.hold === true });
    }
    case "ops_photo_candidates": {
      const r = await getReport(body.reportId, "id,public_id,report_photos,pii_enc");
      if (!r) return unavailable(res);
      const known = knownFor(r);
      const list = (Array.isArray(r.report_photos) ? r.report_photos : []).map((p, i) => ({ index: i,
        section: redactDeep(String((p && p.section) || ""), known), item: redactDeep(String((p && p.item) || ""), known), condition: String((p && p.condition) || "") }));
      const treated = (await db.get(`val_treated_photos?report_id=eq.${q(r.id)}&select=public_id,status,width,height,caption,created_at`)) || [];
      return send(res, 200, { reportId: r.public_id, candidates: list, treated: treated.map((t) => ({ photoId: t.public_id, status: t.status, width: t.width, height: t.height, caption: t.caption || null })) });
    }
    case "ops_photo_import":
    case "ops_photo_upload": {
      const r = await getReport(body.reportId, "id,public_id,report_photos,pii_enc");
      if (!r) return unavailable(res);
      let src;
      if (action === "ops_photo_import") {
        const idx = Number(body.photoIndex);
        const p = Array.isArray(r.report_photos) && Number.isInteger(idx) ? r.report_photos[idx] : null;
        if (!p || typeof p.path !== "string") return err(res, 404, "PHOTO_NOT_FOUND");
        const obj = await photoStore.readPhoto(ctx.SB, ctx.SK, PHOTO_BUCKET(), p.path);
        src = obj && obj.encrypted ? obj.bytes : (obj ? await photoStore.getObject(ctx.SB, ctx.SK, PHOTO_BUCKET(), p.path) : null);
        if (!src) return err(res, 404, "PHOTO_NOT_FOUND");
      } else {
        // Staff-treated replacement (faces / plates / house numbers blurred offline). Body cap ~4.5 MB on Vercel.
        const b64 = typeof body.imageBase64 === "string" ? body.imageBase64.replace(/^data:[^,]{1,60},/, "") : "";
        if (!b64 || b64.length > 4.2e6) return err(res, 413, "PHOTO_TOO_LARGE");
        src = Buffer.from(b64, "base64");
      }
      const caption = str(body.caption, 140);
      if (caption && scanDeep(caption).length) return err(res, 400, "CAPTION_MUST_BE_GENERIC");
      let clean;
      try { clean = await image.sanitize(src); } catch (_) { return err(res, 422, "PHOTO_UNSUPPORTED"); }
      const id = crypto.randomUUID(), public_id = mint("photo", id);
      const path = `val-treated/${public_id}.jpg`;
      const ok = await photoStore.putEncrypted(ctx.SB, ctx.SK, PHOTO_BUCKET(), path, clean.bytes);
      if (!ok) return err(res, 503, "STORE_FAILED");
      const saved = await db.insert("val_treated_photos", { id, public_id, report_id: r.id, storage_path: path, width: clean.width, height: clean.height,
        caption: caption || null, status: "pending_qa", treatments: ["exif_stripped", "reencoded"], created_by: user.id, created_at: iso(now) });
      if (!saved) return err(res, 500, "SAVE_FAILED");
      await audit("val_photo_staged", { target_type: "val_photo", target_id: public_id, item_count: 1, meta: { kind: action === "ops_photo_import" ? "import" : "upload" } });
      return send(res, 200, { photoId: public_id, status: "pending_qa", width: clean.width, height: clean.height });
    }
    case "ops_photo_queue": {
      const rows = await db.get(`val_treated_photos?status=eq.pending_qa&select=public_id,report_id,width,height,caption,created_by,created_at&order=created_at.asc&limit=100`);
      if (rows === null) return err(res, 503, "VAL_UNAVAILABLE");
      return send(res, 200, { queue: rows.map((p) => ({ photoId: p.public_id, width: p.width, height: p.height, caption: p.caption || null,
        createdAt: p.created_at, mine: p.created_by === user.id })) });
    }
    case "ops_photo_preview": {
      if (!isId("photo", body.photoId)) return unavailable(res);
      const rows = await db.get(`val_treated_photos?public_id=eq.${q(body.photoId)}&select=*`);
      const p = rows && rows[0];
      if (!p || p.status === "rejected") return unavailable(res);
      const obj = await photoStore.readPhoto(ctx.SB, ctx.SK, PHOTO_BUCKET(), p.storage_path);
      if (!obj || !obj.encrypted) return unavailable(res);
      const wm = watermarkFor(user.id, now);
      let out;
      try { out = await image.watermarkImage(obj.bytes, tileText(wm)); } catch (_) { return err(res, 503, "VAL_UNAVAILABLE"); }
      await logAccess(db, ctx.req, { action: "staff_access", photo: p.public_id, reviewerId: user.id });
      res.setHeader("Content-Type", "image/jpeg");
      return res.status(200).send(out.bytes);
    }
    case "ops_photo_decide": {
      if (!isId("photo", body.photoId)) return unavailable(res);
      const rows = await db.get(`val_treated_photos?public_id=eq.${q(body.photoId)}&select=*`);
      const p = rows && rows[0];
      if (!p || p.status !== "pending_qa") return err(res, 409, "NOT_PENDING");
      const decision = str(body.decision, 20);
      if (decision === "reject") {
        await db.patch(`val_treated_photos?id=eq.${q(p.id)}`, { status: "rejected" });
        await db.storage.remove(PHOTO_BUCKET(), [p.storage_path]);
        await logAccess(db, ctx.req, { action: "photo_qa", photo: p.public_id, reviewerId: user.id });
        return send(res, 200, { ok: true, status: "rejected" });
      }
      if (decision !== "approve") return err(res, 400, "INVALID_DECISION");
      if (p.created_by === user.id) return err(res, 409, "SECOND_REVIEWER_REQUIRED");
      const c = body.checks || {};
      const CHECKS = { faces: "faces_checked", plates: "plates_checked", houseNumbers: "house_numbers_checked", documents: "documents_checked", personalItems: "personal_items_checked" };
      if (!Object.keys(CHECKS).every((k) => c[k] === true)) return err(res, 409, "QA_CHECKS_REQUIRED");
      const upd = await db.patch(`val_treated_photos?id=eq.${q(p.id)}&status=eq.pending_qa`, { status: "approved", qa_approved_by: user.id, qa_approved_at: iso(now),
        treatments: Array.from(new Set([...(p.treatments || []), ...Object.values(CHECKS)])) });
      if (!upd || !upd.length) return err(res, 409, "NOT_PENDING");
      await logAccess(db, ctx.req, { action: "photo_qa", photo: p.public_id, reviewerId: user.id });
      return send(res, 200, { ok: true, status: "approved" });
    }
    // ── admin only ──
    case "ops_ban":
    case "ops_unban": {
      const acct = await accountFromRef(db, body);
      if (!acct) return unavailable(res);
      if (action === "ops_unban") {
        await db.patch(`profiles?id=eq.${q(acct)}`, { val_banned_at: null });
        await logAccess(db, ctx.req, { action: "unban", accountId: acct, reviewerId: user.id });
        return send(res, 200, { ok: true, banned: false });
      }
      const upd = await db.patch(`profiles?id=eq.${q(acct)}`, { val_banned_at: iso(now) });
      if (!upd) return err(res, 500, "SAVE_FAILED");
      const grants = (await db.get(`val_access_grants?account_id=eq.${q(acct)}&status=eq.active&select=*`)) || [];
      const n = await revokeGrants(grants, "ban");
      await db.patch(`val_access_requests?account_id=eq.${q(acct)}&status=in.(${IN_FLIGHT.join(",")})`, { status: "closed", decision_at: iso(now), updated_at: iso(now) });
      await logAccess(db, ctx.req, { action: "ban", accountId: acct, reviewerId: user.id });
      await audit("val_ban", { target_type: "account", item_count: n });
      return send(res, 200, { ok: true, banned: true, grantsRevoked: n });
    }
    case "ops_set_cap": {
      const acct = await accountFromRef(db, body);
      const cap = Number(body.cap);
      if (!acct) return unavailable(res);
      if (!Number.isInteger(cap) || cap < 0 || cap > 10) return err(res, 400, "INVALID_CAP");
      const upd = await db.patch(`profiles?id=eq.${q(acct)}`, { val_grant_cap: cap });
      if (!upd) return err(res, 500, "SAVE_FAILED");
      await logAccess(db, ctx.req, { action: "cap_changed", accountId: acct, reviewerId: user.id });
      await audit("val_cap_changed", { target_type: "account", item_count: cap });
      return send(res, 200, { ok: true, cap });
    }
    case "ops_proof_flag": {
      if (!isId("evidence", body.evidenceId)) return unavailable(res);
      const patch = {};
      if (typeof body.legalHold === "boolean") patch.legal_hold = body.legalHold;
      if (typeof body.suspectedFraud === "boolean") patch.suspected_fraud = body.suspectedFraud;
      if (!Object.keys(patch).length) return err(res, 400, "NOTHING_TO_SET");
      const upd = await db.patch(`val_proof_documents?public_id=eq.${q(body.evidenceId)}`, patch);
      if (!upd || !upd.length) return unavailable(res);
      await audit("val_proof_flag", { target_type: "val_evidence", target_id: body.evidenceId, item_count: 1 });
      return send(res, 200, { ok: true, legalHold: !!upd[0].legal_hold, suspectedFraud: !!upd[0].suspected_fraud });
    }
    case "ops_access_log": {
      const f = [];
      if (body.accountRef) { if (!isId("account", body.accountRef)) return err(res, 400, "INVALID_FILTER"); f.push(`account_ref=eq.${q(body.accountRef)}`); }
      if (body.grantId) { if (!isId("grant", body.grantId)) return err(res, 400, "INVALID_FILTER"); f.push(`grant_public_id=eq.${q(body.grantId)}`); }
      if (body.addressKey) { if (!isId("address", body.addressKey)) return err(res, 400, "INVALID_FILTER"); f.push(`address_key=eq.${q(body.addressKey)}`); }
      if (body.reportId) { if (!isId("report", body.reportId)) return err(res, 400, "INVALID_FILTER"); f.push(`report_public_id=eq.${q(body.reportId)}`); }
      if (!f.length) return err(res, 400, "FILTER_REQUIRED"); // no unfiltered dump
      if (body.since && !isNaN(Date.parse(body.since))) f.push(`at_utc=gte.${q(iso(body.since))}`);
      if (body.until && !isNaN(Date.parse(body.until))) f.push(`at_utc=lt.${q(iso(body.until))}`);
      if (Number.isInteger(body.beforeId)) f.push(`id=lt.${body.beforeId}`);
      const lim = Math.min(200, Math.max(1, Number(body.limit) || 50));
      const rows = await db.get(`val_access_log?${f.join("&")}&select=id,at_utc,at_chicago,account_ref,grant_public_id,grant_role,address_key,report_public_id,photo_public_id,request_public_id,action,reviewer_id,ip,user_agent_coarse&order=id.desc&limit=${lim}`);
      if (rows === null) return err(res, 503, "VAL_UNAVAILABLE");
      await logAccess(db, ctx.req, { action: "staff_access", reviewerId: user.id });
      return send(res, 200, { entries: rows, nextBeforeId: rows.length === lim ? rows[rows.length - 1].id : null });
    }
    default: return err(res, 400, "UNKNOWN_ACTION");
  }
}

async function accountFromRef(db, body) {
  if (isId("request", body.requestId)) { const r = await db.get(`val_access_requests?public_id=eq.${q(body.requestId)}&select=account_id`); return r && r[0] ? r[0].account_id : null; }
  if (isId("grant", body.grantId)) { const r = await db.get(`val_access_grants?public_id=eq.${q(body.grantId)}&select=account_id`); return r && r[0] ? r[0].account_id : null; }
  return null;
}


// ── realtor one-click confirmation (linkPath=client) ───────────────────────────────────────────────
const TOKEN_RX = /^[A-Za-z0-9_-]{16,200}$/;
const tokenHash = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const CONFIRM_DAYS = 7;
const CONFIRM_SITE = "https://www.inspectortrust.com";

async function confirmationStatus(db, requestId) {
  const rows = await db.get(`val_realtor_confirmations?realtor_request_id=eq.${q(requestId)}&select=confirmed_at,revoked_at,expires_at&order=created_at.desc&limit=1`);
  const c = rows && rows[0];
  if (!c) return { status: "not_sent" };
  if (c.revoked_at) return { status: "revoked", at: c.revoked_at };
  if (c.confirmed_at) return { status: "confirmed", at: c.confirmed_at };
  if (c.expires_at && Date.parse(c.expires_at) <= Date.now()) return { status: "expired" };
  return { status: "pending" };
}

// Look up an auth user by email via the GoTrue admin API. Returns {id, email, email_confirmed_at} or null.
async function findAuthUserByEmail(SB, SK, email) {
  if (!SB || !SK || !email) return null;
  try {
    const r = await fetch(`${SB}/auth/v1/admin/users?email=${encodeURIComponent(email)}`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });
    if (!r.ok) return null;
    const d = await r.json();
    const users = Array.isArray(d) ? d : (d && Array.isArray(d.users) ? d.users : []);
    const u = users.find((x) => String(x.email || "").toLowerCase() === email) || users[0];
    return u && u.id ? u : null;
  } catch (_) { return null; }
}

async function maybeSendRealtorConfirm(ctx, row, clientEmail, addressHash) {
  const { db, SB, SK, now } = ctx;
  const u = await findAuthUserByEmail(SB, SK, clientEmail);
  if (!u || !u.email_confirmed_at) return false;
  const grants = await db.get(`val_access_grants?account_id=eq.${q(u.id)}&address_hash=eq.${q(addressHash)}&status=eq.active&select=id,public_id,role,ends_at`);
  const g = grants && grants[0];
  if (!g) return false;
  if (g.ends_at && new Date(g.ends_at) <= now) return false;
  await db.patch(`val_access_requests?id=eq.${q(row.id)}`, { client_account_id: u.id });
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = new Date(now.getTime() + CONFIRM_DAYS * DAY);
  const saved = await db.insert("val_realtor_confirmations", {
    id: crypto.randomUUID(), token_hash: tokenHash(token), realtor_request_id: row.id,
    client_account_id: u.id, address_hash: addressHash, address_key: row.address_key,
    expires_at: iso(expires), created_at: iso(now),
  });
  if (!saved) return false;
  const sent = await sendConfirmEmail(clientEmail, token);
  await logAccess(db, ctx.req, { action: "confirmation_emailed", accountId: u.id, addressKey: row.address_key, request: row.public_id });
  return sent;
}

// Gated by the same config as share/auth mail: RESEND_API_KEY and EMAIL_FROM must both be set.
// request_create always returns {status:"received"} whether or not this succeeds.
async function sendConfirmEmail(to, token) {
  const key = process.env.RESEND_API_KEY, from = process.env.EMAIL_FROM;
  if (!key || !from) return false;
  const link = `${CONFIRM_SITE}/?val_confirm=${encodeURIComponent(token)}`;
  const text = "A realtor has asked for your confirmation so they can access verified reports for a property you already have access to. Open the link below, sign in, and confirm or decline. This link expires in 7 days. If you were not expecting this, you can ignore the email.";
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        from, to, subject: "Confirm a realtor's access to your verified property",
        text: `${text}\n\n${link}\n`,
        html: `<p>${text}</p><p><a href="${link}">Confirm or decline</a></p>`,
      }),
    });
    return r.ok;
  } catch (_) { return false; }
}

async function loadConfirm(ctx) {
  const token = typeof ctx.body.token === "string" ? ctx.body.token : "";
  if (!TOKEN_RX.test(token)) return null;
  const rows = await ctx.db.get(`val_realtor_confirmations?token_hash=eq.${q(tokenHash(token))}&select=*`);
  const c = rows && rows[0];
  if (!c) return null;
  if (c.client_account_id !== ctx.user.id) return null;
  return c;
}

// Minimal payload: realtor display name + city only. No street, ZIP, license, or email.
// addressDisplay is the city (e.g. "Austin, TX") so the shipped client (normalizeConfirmInfo) can render it.
async function realtorConfirmLookup(ctx) {
  if (!(await ctx.limit("read"))) return err(ctx.res, 429, "RATE_LIMITED");
  const c = await loadConfirm(ctx);
  if (!c || c.revoked_at) return unavailable(ctx.res);
  if (!c.confirmed_at && c.expires_at && new Date(c.expires_at) <= ctx.now) return unavailable(ctx.res);
  const reqs = await ctx.db.get(`val_access_requests?id=eq.${q(c.realtor_request_id)}&select=id,public_id,legal_name_enc,address_enc,status`);
  const r = reqs && reqs[0];
  if (!r) return unavailable(ctx.res);
  const name = ((decJSON(r.legal_name_enc, reqAad(r.id, "legal_name")) || {}).v || "").replace(/[\r\n]+/g, " ").trim().slice(0, 80);
  const addr = decJSON(r.address_enc, reqAad(r.id, "address")) || {};
  const city = [addr.city, addr.state].filter(Boolean).join(", ");
  if (!city) return unavailable(ctx.res);
  await logAccess(ctx.db, ctx.req, { action: "confirmation_looked_up", accountId: ctx.user.id, addressKey: c.address_key, request: r.public_id });
  return send(ctx.res, 200, {
    addressDisplay: city,
    city: addr.city || null,
    state: addr.state || null,
    realtorDisplayName: name || null,
    status: c.revoked_at ? "revoked" : c.confirmed_at ? "confirmed" : "pending",
  });
}

async function realtorConfirmAccept(ctx) {
  if (!(await ctx.limit("write"))) return err(ctx.res, 429, "RATE_LIMITED");
  const c = await loadConfirm(ctx);
  if (!c || c.revoked_at) return unavailable(ctx.res);
  if (c.expires_at && new Date(c.expires_at) <= ctx.now && !c.confirmed_at) return unavailable(ctx.res);
  if (!c.confirmed_at) {
    const upd = await ctx.db.patch(`val_realtor_confirmations?id=eq.${q(c.id)}&confirmed_at=is.null&revoked_at=is.null`, { confirmed_at: iso(ctx.now) });
    if (!upd || !upd.length) return unavailable(ctx.res);
  }
  const reqs = await ctx.db.get(`val_access_requests?id=eq.${q(c.realtor_request_id)}&select=public_id`);
  await logAccess(ctx.db, ctx.req, { action: "confirmation_accepted", accountId: ctx.user.id, addressKey: c.address_key, request: reqs && reqs[0] && reqs[0].public_id });
  return send(ctx.res, 200, { ok: true, status: "confirmed" });
}

async function realtorConfirmRevoke(ctx) {
  if (!(await ctx.limit("write"))) return err(ctx.res, 429, "RATE_LIMITED");
  const c = await loadConfirm(ctx);
  // Decline (before expiry) or revoke later (even after the 7-day window, once previously confirmed).
  if (!c || c.revoked_at) return unavailable(ctx.res);
  if (!c.confirmed_at && c.expires_at && new Date(c.expires_at) <= ctx.now) return unavailable(ctx.res);
  const upd = await ctx.db.patch(`val_realtor_confirmations?id=eq.${q(c.id)}&revoked_at=is.null`, { revoked_at: iso(ctx.now) });
  if (!upd || !upd.length) return unavailable(ctx.res);
  const grants = (await ctx.db.get(`val_access_grants?request_id=eq.${q(c.realtor_request_id)}&status=eq.active&select=*`)) || [];
  for (const g of grants) {
    const gone = await ctx.db.patch(`val_access_grants?id=eq.${q(g.id)}&status=eq.active`, { status: "revoked", revoked_at: iso(ctx.now), revoke_reason_code: "client_revoked" });
    if (gone && gone.length) await logAccess(ctx.db, ctx.req, { action: "revoked", accountId: g.account_id, grant: g });
  }
  const reqs = await ctx.db.get(`val_access_requests?id=eq.${q(c.realtor_request_id)}&select=public_id`);
  await logAccess(ctx.db, ctx.req, { action: "confirmation_revoked", accountId: ctx.user.id, addressKey: c.address_key, request: reqs && reqs[0] && reqs[0].public_id });
  return send(ctx.res, 200, { ok: true, status: "revoked" });
}

// Staff checklist: codes only (anything else is dropped, so names or document text never land here).
const CHECK_CODES = {
  account_standing: ["good", "flagged"], role_matches_evidence: ["Y", "N"], cad_match: ["match", "variation", "no_match", "not_applicable"],
  proof_consistent: ["Y", "N"], buyer_contract_executed: ["Y", "N"], realtor_license_active: ["active", "inactive", "unconfirmed"],
  realtor_authorization_matches_address: ["Y", "N"], realtor_link_path: [...REALTOR_LINKS],
};
const DOC_TYPES = new Set(["tax_bill", "deed", "closing_statement", "utility_bill", "contract", "listing_agreement", "buyer_representation", "client_authorization", "authority_doc"]);
function cleanChecklist(c) {
  const out = {};
  if (!c || typeof c !== "object") return out;
  for (const [k, allowed] of Object.entries(CHECK_CODES)) if (allowed.includes(c[k])) out[k] = c[k];
  if (Array.isArray(c.proof_doc_types)) out.proof_doc_types = c.proof_doc_types.filter((t) => DOC_TYPES.has(t)).slice(0, 8);
  return out;
}

// Grant end per role (spec §3): owner open-ended; buyer = closing + 30 days, else approval + 90 days;
// realtor = staff-set end (<= 1 year) else listing 30 days / contract like buyer / others 90 days.
function grantEnd(r, staffEnd, now) {
  const plus = (d, days) => iso(new Date(d.getTime() + days * DAY));
  if (staffEnd != null && staffEnd !== "") {
    const t = Date.parse(staffEnd);
    if (isNaN(t) || t <= now.getTime() || t > now.getTime() + 366 * DAY) return false;
    return r.role === "owner" ? false : iso(new Date(t));
  }
  if (r.role === "owner") return null;
  if (r.role === "buyer" || (r.role === "realtor" && r.link_path === "contract")) {
    return r.closing_date ? plus(new Date(`${r.closing_date}T23:59:59Z`), 30) : plus(now, 90);
  }
  if (r.role === "realtor" && r.link_path === "listing") return plus(now, 30);
  return plus(now, 90);
}

module.exports.grantEnd = grantEnd;
module.exports.cleanChecklist = cleanChecklist;
