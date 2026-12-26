// Append-only audit log writer (public.audit_log; UPDATE/DELETE blocked by trigger in migration 0003).
// Records who/what/when/count only: actor uuid, action, target type/id (internal or pseudonymous id),
// item_count, and non-PII meta (counts, bucket names, finding TYPES). Never names, emails, addresses, paths or text.
const SAFE_META_KEYS = new Set(["bucket", "kind", "reason_code", "finding_types", "cutoff", "dry_run", "run_id", "level", "result", "operator", "allow_edited", "archive_handled"]);

function cleanMeta(meta = {}) {
  const out = {};
  for (const [k, v] of Object.entries(meta || {})) {
    if (!SAFE_META_KEYS.has(k)) continue;
    if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = v.slice(0, 64);
    else if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === "string").map((x) => x.slice(0, 32)).slice(0, 20);
  }
  return out;
}

async function writeAudit({ SB, SK }, { actor = null, action, target_type = null, target_id = null, request_id = null, item_count = null, meta = {} }) {
  if (!SB || !SK || !action) return false;
  try {
    const r = await fetch(`${SB}/rest/v1/audit_log`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SK, Authorization: `Bearer ${SK}`, Prefer: "return=minimal" },
      body: JSON.stringify({ actor, action, target_type, target_id, request_id, item_count, meta: cleanMeta(meta), at: new Date().toISOString() }),
    });
    return r.ok;
  } catch (_) { return false; }
}

module.exports = { writeAudit, cleanMeta };
