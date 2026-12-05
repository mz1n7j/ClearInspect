// Verified address lookup (VAL): pure data layer. Fetch wrappers, id
// validators, response allowlists and form validation. No DOM, no storage,
// no logging. Lazy chunk only. Fictional data in tests.
//
// Hard rules enforced here:
//  - Every request is POST /api/val with Bearer auth and cache:"no-store".
//    The URL never carries an address or any other data.
//  - Responses are rebuilt through allowlists. Unknown keys are dropped, so
//    a stray score, original-file link or personal field cannot be shown.
//  - Missing, foreign or expired access (403/404) maps to ONE generic error.
import { isPublicReportId } from "./reportData.mjs";

export const VAL_API_PATH = "/api/val";

const ID_BODY = "[A-Za-z0-9_-]{16,64}";
const idRe = (prefix) => new RegExp(`^${prefix}_${ID_BODY}$`);
const RE_VRQ = idRe("vrq");
const RE_GRT = idRe("grt");
const RE_IMG = idRe("img");
const RE_EVD = idRe("evd");
const RE_ACCT = idRe("acct");

export const isVrqId = (v) => typeof v === "string" && RE_VRQ.test(v);
export const isGrtId = (v) => typeof v === "string" && RE_GRT.test(v);
export const isImgId = (v) => typeof v === "string" && RE_IMG.test(v);
export const isEvdId = (v) => typeof v === "string" && RE_EVD.test(v);
const RE_WHD = idRe("whd");

export const isAcctId = (v) => typeof v === "string" && RE_ACCT.test(v);
export const isWhdId = (v) => typeof v === "string" && RE_WHD.test(v);
export const isRptId = (v) => typeof v === "string" && isPublicReportId(v);

export const ROLES = ["owner", "buyer", "realtor"];
export const LINK_PATHS = ["listing_agreement", "buyer_representation", "contract", "client_authorization"];
export const REQUEST_STATUSES = ["received", "needs_more_evidence", "approved", "denied", "expired", "closed"];
export const WITHHOLD_STATUSES = ["pending_review", "active", "rejected", "cleared"];
export const FINDING_CATEGORIES = ["significant_defect", "notable_issue", "minor_observation"];
export const FINDING_SEVERITIES = ["critical", "major", "moderate", "minor"];

// ── Evidence file rules (client side; the server re-checks) ───────────
export const EVIDENCE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
export const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const EVIDENCE_MAX_PER_REQUEST = 10;
export const EVIDENCE_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";

export function evidenceRejection(file, existingCount = 0, maxBytes = EVIDENCE_MAX_BYTES) {
  if (!file || typeof file !== "object") return "type";
  if (!EVIDENCE_TYPES.includes(file.type)) return "type";
  if (!(file.size > 0)) return "empty";
  const cap = Number.isInteger(maxBytes) && maxBytes > 0 ? Math.min(maxBytes, EVIDENCE_MAX_BYTES) : EVIDENCE_MAX_BYTES;
  if (file.size > cap) return "size";
  if (existingCount >= EVIDENCE_MAX_PER_REQUEST) return "count";
  return null;
}

// Evidence kinds by role, matching the backend contract. `required` means at least one file.
export function evidenceSlots(role, { entity = false } = {}) {
  if (role === "owner") {
    return [
      { kind: "ownership_proof", required: true },
      ...(entity ? [{ kind: "authority_doc", required: true }] : []),
      { kind: "other", required: false },
    ];
  }
  if (role === "buyer") return [{ kind: "executed_contract", required: true }, { kind: "other", required: false }];
  if (role === "realtor") return [{ kind: "realtor_authorization", required: true }, { kind: "other", required: false }];
  return [];
}

// ── Request form ──────────────────────────────────────────────────────
const clean = (v, max = 200) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
export const trecDigits = (v) => String(v == null ? "" : v).replace(/\D/g, "").slice(0, 10);

export const emptyRequestForm = () => ({
  role: "", line1: "", unit: "", city: "", state: "", zip5: "", legalName: "", entityName: "",
  trecLicense: "", linkPath: "", closingDate: "", attested: false,
});

export function validateRequestForm(form, filesByKind = {}) {
  const f = form || {};
  const errors = {};
  if (!ROLES.includes(f.role)) errors.role = true;
  if (!clean(f.line1)) errors.line1 = true;
  if (!clean(f.city)) errors.city = true;
  if (!/^[A-Za-z]{2}$/.test(String(f.state == null ? "" : f.state).trim())) errors.state = true;
  if (!/^\d{5}$/.test(String(f.zip5 == null ? "" : f.zip5).trim())) errors.zip5 = true;
  if (!clean(f.legalName)) errors.legalName = true;
  if (f.role === "realtor") {
    // An active license alone is never enough: a link path is required too.
    const digits = trecDigits(f.trecLicense);
    if (digits.length < 4 || digits.length > 10) errors.trecLicense = true;
    if (!LINK_PATHS.includes(f.linkPath)) errors.linkPath = true;
  }
  const date = clean(f.closingDate, 10);
  if (date && (f.role === "buyer" || (f.role === "realtor" && f.linkPath === "contract"))) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) errors.closingDate = true;
  }
  const slots = evidenceSlots(f.role, { entity: !!clean(f.entityName) });
  for (const s of slots) {
    if (s.required && !((filesByKind && filesByKind[s.kind]) || []).length) errors.evidence = true;
  }
  if (f.attested !== true) errors.attest = true;
  return errors;
}

// The only body sent to request_create. Fields that do not belong to the
// role are not sent.
export function buildRequestBody(form) {
  const f = form || {};
  const body = {
    action: "request_create",
    role: f.role,
    address: {
      line1: clean(f.line1),
      unit: clean(f.unit, 40),
      city: clean(f.city, 80),
      state: clean(f.state, 2).toUpperCase(),
      zip5: clean(f.zip5, 5),
    },
    legalName: clean(f.legalName, 120),
    attested: true,
  };
  if (clean(f.entityName)) body.entityName = clean(f.entityName, 160);
  if (f.role === "realtor") {
    body.trecLicense = trecDigits(f.trecLicense);
    body.linkPath = f.linkPath;
  }
  const date = clean(f.closingDate, 10);
  if (date && (f.role === "buyer" || (f.role === "realtor" && f.linkPath === "contract"))) body.closingDate = date;
  return body;
}

// ── Fetch wrapper ─────────────────────────────────────────────────────
export function valFetchInit(token, payload) {
  return {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  };
}

// Maps a response to a small result. The UI never shows server text for
// errors, only the kind. 403/404 are one kind on purpose.
export function mapValError(status, code) {
  if (status === 401) return "auth";
  if (status === 429 || code === "RATE_LIMITED") return "rate";
  if (code === "EMAIL_UNCONFIRMED") return "email";
  if (code === "VAL_CAP_REACHED") return "cap";
  if (status === 410 || code === "UPLOAD_EXPIRED") return "expired";
  if (code === "EVIDENCE_REJECTED") return "rejected";
  if (status === 403 || status === 404 || code === "VAL_UNAVAILABLE") return "unavailable";
  return "error";
}

export async function callVal(token, payload, fetchImpl) {
  const f = fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!f || !token) return { ok: false, kind: "auth", status: 401, data: null };
  let res;
  try {
    res = await f(VAL_API_PATH, valFetchInit(token, payload));
  } catch {
    return { ok: false, kind: "error", status: 0, data: null };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.ok) return { ok: true, kind: "ok", status: res.status, data };
  const code = data && typeof data === "object" ? data.code : undefined;
  return { ok: false, kind: mapValError(res.status, code), status: res.status, data: null };
}

// ── Response allowlists ───────────────────────────────────────────────
const str = (v, max = 400) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

export function normalizeGrants(data) {
  const d = data && typeof data === "object" ? data : {};
  const grants = [];
  for (const g of Array.isArray(d.grants) ? d.grants : []) {
    if (!g || !isGrtId(g.grantId)) continue;
    if (g.status && g.status !== "active") continue;
    const display = str(g.addressDisplay, 200);
    if (!display) continue;
    grants.push({
      grantId: g.grantId,
      role: ROLES.includes(g.role) ? g.role : "owner",
      addressDisplay: display,
      endsAt: typeof g.endsAt === "string" ? g.endsAt.slice(0, 40) : null,
    });
  }
  const max = Number.isInteger(d.max) && d.max > 0 && d.max <= 50 ? d.max : 3;
  const used = Number.isInteger(d.used) && d.used >= 0 && d.used <= 50 ? d.used : grants.length;
  return { max, used, grants };
}

export function normalizeRequests(data) {
  const list = Array.isArray(data) ? data : data && Array.isArray(data.requests) ? data.requests : [];
  const out = [];
  for (const r of list) {
    if (!r || !isVrqId(r.requestId)) continue;
    if (!REQUEST_STATUSES.includes(r.status)) continue;
    out.push({
      requestId: r.requestId,
      role: ROLES.includes(r.role) ? r.role : "owner",
      status: r.status,
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt.slice(0, 40) : "",
      message: str(r.message, 300),
    });
  }
  return out;
}

export function normalizeWithholds(data) {
  const list = data && typeof data === "object" && Array.isArray(data.withholds) ? data.withholds : [];
  const out = [];
  for (const w of list) {
    if (!w || !isWhdId(w.withholdId)) continue;
    if (!WITHHOLD_STATUSES.includes(w.status)) continue;
    out.push({
      withholdId: w.withholdId,
      status: w.status,
      requestedAt: typeof w.requestedAt === "string" ? w.requestedAt.slice(0, 40) : "",
      appliedAt: typeof w.appliedAt === "string" ? w.appliedAt.slice(0, 40) : "",
    });
  }
  return out;
}

const SEVERITY_RE = /^[a-z][a-z _-]{0,23}$/;

export function normalizeValView(data) {
  const d = data && typeof data === "object" ? data : null;
  if (!d) return null;
  const w = d.watermark && typeof d.watermark === "object" ? d.watermark : null;
  // Fail closed: no valid watermark reference, no view.
  if (!w || !isAcctId(w.accountRef)) return null;
  const srcAddr = d.address && typeof d.address === "object" ? d.address : {};
  const display = str(srcAddr.display, 200);
  if (!display) return null;
  // Allowlisted address fields only. The UI shows `display` as the heading
  // and does not parse or rearrange the structured parts.
  const address = {
    display,
    line1: str(srcAddr.line1, 200),
    unit: str(srcAddr.unit, 40),
    city: str(srcAddr.city, 80),
    state: str(srcAddr.state, 2).toUpperCase(),
    zip5: str(srcAddr.zip5, 5),
  };
  const reports = [];
  for (const r of Array.isArray(d.reports) ? d.reports.slice(0, 20) : []) {
    if (!r || !isRptId(r.id)) continue;
    const year = Number(r.inspectionYear);
    const findings = [];
    for (const x of Array.isArray(r.findings) ? r.findings.slice(0, 400) : []) {
      if (!x || typeof x !== "object") continue;
      const description = str(x.description, 1500);
      if (!description) continue;
      const sev = typeof x.severity === "string" ? x.severity.toLowerCase().trim() : "";
      const cat = typeof x.category === "string" ? x.category.toLowerCase().trim() : "";
      findings.push({
        component: str(x.component, 120),
        category: FINDING_CATEGORIES.includes(cat) ? cat : "",
        severity: FINDING_SEVERITIES.includes(sev) ? sev : (SEVERITY_RE.test(sev) ? sev : "moderate"),
        description,
      });
    }
    const photos = [];
    for (const p of Array.isArray(r.photos) ? r.photos.slice(0, 60) : []) {
      if (!p || !isImgId(p.id)) continue;
      const wd = Number(p.width);
      const ht = Number(p.height);
      photos.push({
        id: p.id,
        width: Number.isFinite(wd) && wd > 0 && wd <= 10000 ? Math.round(wd) : 0,
        height: Number.isFinite(ht) && ht > 0 && ht <= 10000 ? Math.round(ht) : 0,
        caption: str(p.caption, 200),
      });
    }
    reports.push({
      id: r.id,
      inspectionYear: Number.isInteger(year) && year >= 1950 && year <= 2200 ? year : null,
      findings,
      photos,
    });
  }
  return {
    address,
    reports,
    watermark: {
      accountRef: w.accountRef,
      issuedAt: typeof w.issuedAt === "string" ? w.issuedAt.slice(0, 40) : "",
      issuedAtUtc: typeof w.issuedAtUtc === "string" ? w.issuedAtUtc.slice(0, 40) : "",
      notice: str(w.notice, 200),
    },
  };
}

export function normalizeConfirmInfo(data) {
  const d = data && typeof data === "object" ? data : null;
  if (!d) return null;
  const display = str(d.addressDisplay || (d.address && d.address.display), 200);
  if (!display) return null;
  return { addressDisplay: display };
}

export const isConfirmToken = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{16,200}$/.test(v);

// ── Evidence upload (signed single-use URL, then finalize) ────────────
// The server returns { evidenceId, uploadUrl, method:"PUT", headers, expiresAt,
// maxBytes } (10-minute finalize window, private quarantine bucket, server-
// generated evd_ path). The browser sends the file to uploadUrl with the
// returned method and headers (no credentials, no referrer). The CSP must
// allow the Supabase storage host in connect-src (a launch step).
export function isAllowedUploadUrl(u) {
  let url;
  try {
    url = new URL(u);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    /^[a-z0-9-]+\.supabase\.co$/.test(url.hostname) &&
    url.pathname.startsWith("/storage/v1/")
  );
}

// Only Content-Type and x-upsert are forwarded. Never Authorization or Cookie.
export function pickUploadHeaders(headers, contentType) {
  const out = {};
  if (headers && typeof headers === "object" && !Array.isArray(headers)) {
    for (const [k, v] of Object.entries(headers)) {
      if (typeof k !== "string" || typeof v !== "string") continue;
      if (v.length > 200) continue;
      const n = k.toLowerCase();
      if (n === "content-type" || n === "x-upsert") out[k] = v;
    }
  }
  if (!Object.keys(out).some((k) => k.toLowerCase() === "content-type")) out["Content-Type"] = contentType;
  return out;
}

// Only the content type and size go to the issue call. The file NAME is never sent.
export async function uploadEvidence(token, requestId, kind, file, fetchImpl) {
  const f = fetchImpl || fetch;
  const bad = evidenceRejection(file, 0);
  if (bad) return { ok: false, kind: "file" };
  const issued = await callVal(token, {
    action: "evidence_upload_url", requestId, kind, contentType: file.type, sizeBytes: file.size,
  }, f);
  if (!issued.ok) return { ok: false, kind: issued.kind };
  const d = issued.data || {};
  if (!isEvdId(d.evidenceId) || !isAllowedUploadUrl(d.uploadUrl)) return { ok: false, kind: "error" };
  const method = typeof d.method === "string" ? d.method.toUpperCase() : "PUT";
  if (method !== "PUT") return { ok: false, kind: "error" };
  const maxBytes = Number(d.maxBytes);
  if (Number.isInteger(maxBytes) && maxBytes > 0 && file.size > maxBytes) return { ok: false, kind: "file" };
  if (d.expiresAt && !Number.isNaN(Date.parse(d.expiresAt)) && Date.parse(d.expiresAt) < Date.now()) {
    return { ok: false, kind: "expired" };
  }
  let put;
  try {
    put = await f(d.uploadUrl, {
      method: "PUT",
      headers: pickUploadHeaders(d.headers, file.type),
      body: file,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
  } catch {
    return { ok: false, kind: "error" };
  }
  if (!put.ok) return { ok: false, kind: "error" };
  const done = await callVal(token, { action: "evidence_finalize", requestId, evidenceId: d.evidenceId }, f);
  return done.ok ? { ok: true, kind: "ok", evidenceId: d.evidenceId } : { ok: false, kind: done.kind };
}

// Binary actions (treated photo, optional server-rendered PDF). Same rules as
// callVal: POST, Bearer, no-store. Returns the Blob only when its type matches.
export async function fetchValBlob(token, payload, typePrefix, fetchImpl, maxBytes = 25 * 1024 * 1024) {
  const f = fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!f || !token) return { ok: false, kind: "auth", blob: null };
  let res;
  try {
    res = await f(VAL_API_PATH, valFetchInit(token, payload));
  } catch {
    return { ok: false, kind: "error", blob: null };
  }
  if (!res.ok) {
    let code;
    try {
      const ct = (res.headers && typeof res.headers.get === "function" && res.headers.get("content-type")) || "";
      if (String(ct).includes("json")) {
        const errBody = await res.json();
        code = errBody && typeof errBody === "object" ? errBody.code : undefined;
      }
    } catch { /* ignore */ }
    return { ok: false, kind: mapValError(res.status, code), blob: null };
  }
  let blob;
  try {
    blob = await res.blob();
  } catch {
    return { ok: false, kind: "error", blob: null };
  }
  if (!blob || typeof blob.type !== "string" || !blob.type.startsWith(typePrefix) || blob.size > maxBytes) {
    return { ok: false, kind: "error", blob: null };
  }
  return { ok: true, kind: "ok", blob };
}
