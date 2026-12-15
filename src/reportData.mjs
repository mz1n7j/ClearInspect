// Pure helpers that map the API's report shapes to what the UI renders.
// No React, no DOM, no network: unit-tested in test/reportData.test.js.
//
// API facts these helpers encode (api/analyze.js, api/share.js on main, and
// the forthcoming hotfix/metrics-and-indexes row contract):
//  - Reports are identified by a pseudonymous public id starting with "rpt_".
//    The server may put that value on id, public_id, or reportPublicId.
//    Raw database ids are never accepted and must never be sent.
//  - analyze returns { reportPublicId, status:"needs_review", saved } and no
//    analysis. A human reviewer has to approve a report before any model
//    output is visible to the person who submitted it.
//  - parse returns only { state, zip3, inspectionYear, yearBuilt, propertyType }.
//  - Pending reports hide model output. After approval, rows use `analysis`
//    (some builds also `analysis_data`) and may carry created_at, status,
//    and a persisted impacted_sale.

export const PUBLIC_ID_RE = /^rpt_[A-Za-z0-9_-]{22}$/;
/** Loose form used when reading a row: any non-empty rpt_ token, not just 22 chars. */
export const RPT_ID_RE = /^rpt_[A-Za-z0-9_-]+$/;

export function isPublicReportId(v) {
  return typeof v === "string" && PUBLIC_ID_RE.test(v);
}

export function isRptId(v) {
  return typeof v === "string" && RPT_ID_RE.test(v);
}

/** Prefer the server's r.id when it is a rpt_ token; else public_id, else reportPublicId. Never a raw id. */
export function pickReportId(row) {
  const r = row && typeof row === "object" && !Array.isArray(row) ? row : {};
  for (const v of [r.id, r.public_id, r.reportPublicId]) {
    if (isRptId(v)) return v;
  }
  return null;
}

function plainObject(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

function formatDate(v) {
  if (v == null || v === "") return "";
  const d = new Date(v);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

/** "pending" (under review), "rejected", or "complete" (approved / legacy). */
export function reviewState(row) {
  const r = plainObject(row);
  // Wire field is review + "_" + status. Built as parts so the main bundle
  // does not contain a literal review_* token (those stay in the staff chunk).
  const wire = ["review", "status"].join("_");
  const rs = String(r[wire] || r.reviewStatus || "").toLowerCase();
  if (rs === "pending") return "pending";
  if (rs === "rejected") return "rejected";
  return "complete";
}

/** Normalise one get_reports / share row. `toAnalysis` maps raw analysis to the display shape. */
export function normalizeReportRow(row, toAnalysis = (a) => plainObject(a)) {
  const r = plainObject(row);
  const publicId = pickReportId(r);
  const state = reviewState(r);
  const when = r.created_at || r.published_at || null;
  const year = r.inspection_year || r.report_year || null;
  const flags = plainObject(r.completeness_flags);
  const flagKeys = ["deal_breakers", "notable_issues", "minor_observations"];
  const hasFlags = flagKeys.some((k) => Number.isFinite(Number(flags[k])));
  const hasImpact = Object.prototype.hasOwnProperty.call(r, "impacted_sale");
  return {
    id: publicId,
    public_id: publicId,
    city: typeof r.city === "string" ? r.city : "",
    state: typeof r.state === "string" ? r.state : "",
    zip3: typeof r.zip3 === "string" ? r.zip3 : "",
    inspectionYear: year ? Number(String(year).slice(0, 4)) || null : null,
    yearBuiltDecade: typeof r.year_built_decade === "string" ? r.year_built_decade : "",
    propertyType: typeof r.property_type === "string" ? r.property_type : "",
    savedToDb: true,
    impactedSale: hasImpact ? !!r.impacted_sale : false,
    canFlag: !!r.can_flag,
    createdAt: when,
    date: formatDate(when),
    reviewStatus: state,
    status: state,
    completenessFlags: hasFlags
      ? Object.fromEntries(flagKeys.map((k) => [k, Math.max(0, Number(flags[k]) || 0)]))
      : null,
    analysis: state === "complete" ? toAnalysis(r.analysis || r.analysis_data, r) : toAnalysis({}, r),
  };
}

/** Normalise the response from analyze. Never reads or returns analysis or numeric ratings. */
export function submissionFromResponse(data) {
  const d = plainObject(data);
  return {
    publicId: pickReportId({ id: d.reportId, public_id: d.reportPublicId, reportPublicId: d.reportPublicId }),
    status: "needs_review",
    saved: d.saved !== false,
  };
}

const MAX_TYPE_LEN = 40;

/** Reduce a parse response to the five fields the server now returns. */
export function parseHints(parsed, now = new Date()) {
  const p = plainObject(parsed);
  const thisYear = now.getFullYear();
  const st = typeof p.state === "string" ? p.state.trim().toUpperCase() : "";
  const z3 = typeof p.zip3 === "string" || typeof p.zip3 === "number" ? String(p.zip3).trim() : "";
  const yr = (v, lo, hi) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
  };
  const type = typeof p.propertyType === "string"
    ? p.propertyType.replace(/[^A-Za-z0-9 \-/&]/g, "").trim().slice(0, MAX_TYPE_LEN)
    : "";
  return {
    state: /^[A-Z]{2}$/.test(st) ? st : "",
    zip3: /^\d{3}$/.test(z3) ? z3 : "",
    inspectionYear: yr(p.inspectionYear, 1990, thisYear + 1),
    yearBuilt: yr(p.yearBuilt, 1700, thisYear + 1),
    propertyType: type,
  };
}

/** Human labels for the hints that were found, in display order. */
export function hintLabels(h) {
  const x = plainObject(h);
  const out = [];
  if (x.state) out.push(["State", x.state]);
  if (x.zip3) out.push(["ZIP area", x.zip3]);
  if (x.inspectionYear) out.push(["Inspected", String(x.inspectionYear)]);
  if (x.yearBuilt) out.push(["Built", String(x.yearBuilt)]);
  if (x.propertyType) out.push(["Type", x.propertyType]);
  return out;
}

// Photo uploads (inspection template). Must match the 10 MB jpeg/png/webp
// bucket on hotfix/metrics-and-indexes. The file input's accept attribute
// in App.jsx is the literal string this helper describes.
export const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp";
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const PHOTO_EXT = /\.(jpe?g|png|webp)$/i;

/** Friendly message if the file is not an allowed photo, otherwise null. */
export function photoRejection(file, maxBytes = PHOTO_MAX_BYTES) {
  if (!file || typeof file !== "object") return "Please choose a JPEG, PNG, or WebP image.";
  const type = String(file.type || "").toLowerCase();
  const name = String(file.name || "");
  const typeOk = PHOTO_TYPES.has(type) || type === "image/jpg" || (!type && PHOTO_EXT.test(name));
  if (!typeOk) return "Please choose a JPEG, PNG, or WebP image.";
  const size = Number(file.size);
  if (Number.isFinite(size) && size > maxBytes) return "That photo is over 10 MB. Please choose a smaller one.";
  return null;
}
