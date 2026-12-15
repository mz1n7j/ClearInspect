// Resolve a client-supplied report reference (public_id or, for back-compat, a raw id).
// Non-admin responses never emit the internal uuid; callers should return reportPublicId / id=public_id.
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLIC_ID_RX = /^rpt_[A-Za-z0-9_-]{22}$/;

function reportRefQuery(ref) {
  const v = String(ref || "").trim();
  if (!v) return null;
  if (PUBLIC_ID_RX.test(v)) return `public_id=eq.${encodeURIComponent(v)}`;
  if (UUID_RX.test(v)) return `id=eq.${encodeURIComponent(v)}`;
  // Legacy / test ids (short opaque tokens). Reject anything with spaces or punctuation.
  if (v.length <= 64 && /^[A-Za-z0-9_-]+$/.test(v)) return `id=eq.${encodeURIComponent(v)}`;
  return null;
}

async function findReport(sbGet, ref, cols) {
  const q = reportRefQuery(ref);
  if (!q || typeof sbGet !== "function") return null;
  const rows = await sbGet(`inspection_reports?${q}&select=${cols}`);
  return (Array.isArray(rows) && rows[0]) || null;
}

const isPublicReportId = (v) => PUBLIC_ID_RX.test(String(v || ""));
const isInternalUuid = (v) => UUID_RX.test(String(v || ""));

module.exports = { UUID_RX, PUBLIC_ID_RX, reportRefQuery, findReport, isPublicReportId, isInternalUuid };
