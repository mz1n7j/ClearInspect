// Staff-only helpers for the human review queue. Imported only by the lazy
// staff chunk so review_* mode names and error copy stay out of the main bundle.

import { isPublicReportId, isRptId } from "./reportData.mjs";

function plainObject(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

/** Normalise one review_queue item. Returns null when it has no usable public id. */
export function normalizeQueueItem(item) {
  const it = plainObject(item);
  const publicId = isPublicReportId(it.public_id) ? it.public_id : (isRptId(it.public_id) ? it.public_id : (isRptId(it.id) ? it.id : null));
  if (!publicId) return null;
  const gate = Array.isArray(it.gate_findings) ? it.gate_findings : [];
  return {
    publicId,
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
  if (status === 403) return "Report review is limited to authorized staff.";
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
