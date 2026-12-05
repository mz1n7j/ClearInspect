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
export const isAcctId = (v) => typeof v === "string" && RE_ACCT.test(v);
export const isRptId = (v) => typeof v === "string" && isPublicReportId(v);

export const ROLES = ["owner", "buyer", "realtor"];
export const LINK_PATHS = ["listing", "contract", "client"];
export const REQUEST_STATUSES = ["received", "needs_more_evidence", "approved", "denied", "revoked", "expired", "closed"];

// ── Evidence file rules (client side; the server re-checks) ───────────
export const EVIDENCE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
export const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const EVIDENCE_MAX_PER_KIND = 5;
export const EVIDENCE_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";

export function evidenceRejection(file, existingCount = 0) {
  if (!file || typeof file !== "object") return "type";
  if (!EVIDENCE_TYPES.includes(file.type)) return "type";
  if (!(file.size > 0)) return "empty";
  if (file.size > EVIDENCE_MAX_BYTES) return "size";
  if (existingCount >= EVIDENCE_MAX_PER_KIND) return "count";
  return null;
}

// Evidence kinds by role. `required` means at least one file.
export function evidenceSlots(role, { entity = false, linkPath = "" } = {}) {
  if (role === "owner") {
    return [{ kind: "proof", required: true }, ...(entity ? [{ kind: "authority", required: true }] : [])];
  }
  if (role === "buyer") return [{ kind: "contract", required: true }];
  if (role === "realtor") {
    if (linkPath === "contract") return [{ kind: "contract", required: true }];
    if (linkPath === "listing") return [{ kind: "listing_evidence", required: false }];
    return [];
  }
  return [];
}

// ── Request form ──────────────────────────────────────────────────────
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const clean = (v, max = 200) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

export const emptyRequestForm = () => ({
  role: "", line1: "", unit: "", city: "", state: "", zip5: "", legalName: "", entityName: "",
  trecLicense: "", linkPath: "", listingRef: "", clientEmail: "", attested: false,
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
    if (!/^[A-Za-z0-9-]{3,16}$/.test(clean(f.trecLicense, 16))) errors.trecLicense = true;
    if (!LINK_PATHS.includes(f.linkPath)) errors.linkPath = true;
    if (f.linkPath === "listing" && !clean(f.listingRef)) errors.listingRef = true;
    if (f.linkPath === "client" && !EMAIL_RE.test(clean(f.clientEmail, 254))) errors.clientEmail = true;
  }
  const slots = evidenceSlots(f.role, { entity: !!clean(f.entityName), linkPath: f.linkPath });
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
    legalName: clean(f.legalName),
    attested: true,
  };
  if (clean(f.entityName)) body.entityName = clean(f.entityName);
  if (f.role === "realtor") {
    body.trecLicense = clean(f.trecLicense, 16);
    body.linkPath = f.linkPath;
    if (f.linkPath === "listing") body.listingRef = clean(f.listingRef);
    if (f.linkPath === "client") body.clientEmail = clean(f.clientEmail, 254).toLowerCase();
  }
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

const SEVERITY_RE = /^[a-z][a-z _-]{0,23}$/;

export function normalizeValView(data) {
  const d = data && typeof data === "object" ? data : null;
  if (!d) return null;
  const w = d.watermark && typeof d.watermark === "object" ? d.watermark : null;
  // Fail closed: no valid watermark reference, no view.
  if (!w || !isAcctId(w.accountRef)) return null;
  const display = str(d.address && d.address.display, 200);
  if (!display) return null;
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
      findings.push({
        component: str(x.component, 120),
        category: str(x.category, 120),
        severity: SEVERITY_RE.test(sev) ? sev : "observation",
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
    address: { display },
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
// The server returns { evidenceId: "evd_...", uploadUrl } (10 minutes,
// single use, private quarantine bucket, server-generated evd_ path). The
// browser PUTs the file straight to that URL. The CSP must allow the
// Supabase storage host in connect-src (launch step, not in this change).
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

// Only the content type and size go to the server. The file NAME is never
// sent (names often hold personal data).
export async function uploadEvidence(token, requestId, kind, file, fetchImpl) {
  const f = fetchImpl || fetch;
  const bad = evidenceRejection(file, 0);
  if (bad) return { ok: false, kind: "file" };
  const issued = await callVal(token, {
    action: "evidence_upload", requestId, kind, contentType: file.type, bytes: file.size,
  }, f);
  if (!issued.ok) return { ok: false, kind: issued.kind };
  const d = issued.data || {};
  if (!isEvdId(d.evidenceId) || !isAllowedUploadUrl(d.uploadUrl)) return { ok: false, kind: "error" };
  let put;
  try {
    put = await f(d.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": file.type },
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
  if (!res.ok) return { ok: false, kind: mapValError(res.status), blob: null };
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
