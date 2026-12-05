// Pure helpers that map the API's report shapes to what the UI renders.
// No React, no DOM, no network: unit-tested in test/reportData.test.js.
//
// API facts these helpers encode (api/analyze.js, api/share.js on main):
//  - Reports are identified by a pseudonymous public id "rpt_" + 22 base64url
//    characters. Raw database ids are never returned and must never be sent.
//  - analyze returns { reportPublicId, status:"needs_review", saved } and no
//    analysis. A human reviewer has to approve a report before any model
//    output is visible to the person who submitted it.
//  - parse returns only { state, zip3, inspectionYear, yearBuilt, propertyType }.
//  - Non-staff report rows carry review_status:"pending" until approved. After
//    approval the field is absent (staff rows may say "approved", "rejected",
//    "legacy_unreviewed"). Rows use `analysis` (some builds `analysis_data`)
//    and may or may not carry created_at, so every read tolerates both.

export const PUBLIC_ID_RE = /^rpt_[A-Za-z0-9_-]{22}$/;

export function isPublicReportId(v) {
  return typeof v === "string" && PUBLIC_ID_RE.test(v);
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
  const rs = String(plainObject(row).review_status || "").toLowerCase();
  if (rs === "pending") return "pending";
  if (rs === "rejected") return "rejected";
  return "complete";
}

/** Normalise one get_reports / share row. `toAnalysis` maps raw analysis to the display shape. */
export function normalizeReportRow(row, toAnalysis = (a) => plainObject(a)) {
  const r = plainObject(row);
  const publicId = isPublicReportId(r.public_id) ? r.public_id : null;
  const state = reviewState(r);
  const when = r.created_at || r.published_at || null;
  const year = r.inspection_year || r.report_year || null;
  const flags = plainObject(r.completeness_flags);
  const flagKeys = ["deal_breakers", "notable_issues", "minor_observations"];
  const hasFlags = flagKeys.some((k) => Number.isFinite(Number(flags[k])));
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
    impactedSale: !!r.impacted_sale,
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

/** Normalise the response from analyze. Never reads or returns analysis/scores. */
export function submissionFromResponse(data) {
  const d = plainObject(data);
  return {
    publicId: isPublicReportId(d.reportPublicId) ? d.reportPublicId : null,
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

// ── Staff review queue ───────────────────────────────────────

/** Normalise one review_queue item. Returns null when it has no usable public id. */
export function normalizeQueueItem(item) {
  const it = plainObject(item);
  if (!isPublicReportId(it.public_id)) return null;
  const gate = Array.isArray(it.gate_findings) ? it.gate_findings : [];
  return {
    publicId: it.public_id,
    state: typeof it.state === "string" ? it.state : "",
    inspectionYear: it.inspection_year ? Number(it.inspection_year) || null : null,
    yearBuiltDecade: typeof it.year_built_decade === "string" ? it.year_built_decade : "",
    propertyType: typeof it.property_type === "string" ? it.property_type : "",
    analysis: it.analysis && typeof it.analysis === "object" && !Array.isArray(it.analysis) ? it.analysis : null,
    gateFindings: gate
      .map((f) => ({ path: String(plainObject(f).path || ""), type: String(plainObject(f).type || "") }))
      .filter((f) => f.path || f.type),
    decryptOk: it.decrypt_ok === true,
  };
}

/** Approve is only offered when the analysis decrypted and the server-side PII gate found nothing. */
export function canApprove(q) {
  return !!q && q.decryptOk && !!q.analysis && q.gateFindings.length === 0;
}

/** Message for a review_* response that was not 200. */
export function reviewErrorMessage(status, data) {
  const d = plainObject(data);
  const code = String(d.error || d.code || "");
  if (status === 401) return "Session expired. Sign in again.";
  if (status === 403) return "Report review is limited to admin accounts.";
  if (status === 404) return "That report no longer exists.";
  if (status === 409 && code === "NOT_PENDING") return "Already reviewed by someone else. The queue was refreshed.";
  if (status === 409 && code === "NO_ANALYSIS") return "No stored analysis to approve. Reject it instead.";
  if (status === 422 && code === "PII_GATE_BLOCKED") {
    const n = Array.isArray(d.findings) ? d.findings.length : 0;
    return `Blocked by the PII gate (${n} finding${n === 1 ? "" : "s"}). Not published.`;
  }
  if (status === 503) return "Review is unavailable right now. Try again shortly.";
  return "Could not complete the review action.";
}
