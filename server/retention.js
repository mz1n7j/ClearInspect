// Retention job: cleanup of ABANDONED / FAILED uploads only. It NEVER deletes report originals.
//
// Policy (InspectLegal privacy policy): inspection reports, their identity vault (pii_enc), their linked photos and
// their model output are kept indefinitely in restricted, encrypted storage; a consumer deletion request is handled
// by the staff-run scripts/process-deletion-request.js (legal-hold aware), not by this cron.
//
// What this job deletes (and nothing else):
//  (1) Orphan photo objects: objects in the private photo bucket that are older than ABANDONED_UPLOAD_DAYS (90) AND
//      are not referenced by ANY inspection_reports.report_photos entry or inspector_templates row (i.e. uploaded
//      but never attached to a report) AND are not under a legal-hold report or prefix. If the reference lookup
//      returns a non-200, a null body, or a non-array body, the sweep is skipped (fail closed) and nothing is deleted.
//  (2) quarantine.report_ingest rows (and their raw file in the quarantine-raw bucket) whose status is NOT
//      'approved', that are older than 90 days by created_at ONLY (purge_after is ignored), and that are not
//      under legal_hold: failed, rejected, or abandoned (received / redacting / needs_review) ingests that never
//      became a report.
//
// Every deletion is written to the append-only audit log (action, bucket/internal id, count; never paths or PII).
// Idempotent. Deleting an already-deleted storage object is a no-op. Nothing is deleted unless RETENTION_ENABLED
// is exactly "true" (api/retention.js runs this as a dry run otherwise).
const { writeAudit } = require("./audit");
const { safeLog } = require("./privacy/log");
const { referenceKeys, parseUtc } = require("./privacy/photoPath");

const ABANDONED_UPLOAD_DAYS = 90;
// Quarantine ingests in these states never became a report and may be cleaned up. "approved" is never deleted.
const CLEANABLE_QUARANTINE_STATUS = new Set(["received", "redacting", "needs_review", "rejected", "failed"]);
const DAY_MS = 864e5;
const PAGE = 500;
const MAX_PAGES = 20;

// Every key a stored reference might refer to (leading slash, bucket prefix, URL encoding, backslashes, ./ ../, ?/#).
function photoPaths(list, bucket) {
  const out = [];
  for (const p of Array.isArray(list) ? list : []) {
    const raw = typeof p === "string" ? p : p && typeof p.path === "string" ? p.path : "";
    for (const k of referenceKeys(raw, bucket)) out.push(k);
  }
  return out;
}

function makeClient(SB, SK) {
  const H = { apikey: SK, Authorization: `Bearer ${SK}` };
  const json = async (r) => { const t = await r.text(); return t ? JSON.parse(t) : null; };
  return {
    // Fail closed: a non-200, a null body, or a non-array body must not be treated as "no rows"
    // (that would make every photo look like an orphan).
    async get(path) {
      const r = await fetch(`${SB}/rest/v1/${path}`, { headers: H });
      if (!r.ok) throw Object.assign(new Error("DB_READ_FAILED"), { status: r.status });
      const body = await json(r);
      if (!Array.isArray(body)) throw Object.assign(new Error("DB_READ_FAILED"), { status: r.status, code: "NON_ARRAY_BODY" });
      return body;
    },
    async patch(path, body) { const r = await fetch(`${SB}/rest/v1/${path}`, { method: "PATCH", headers: { ...H, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(body) }); return r.ok; },
    async rpc(fn, args) { const r = await fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify(args) }); if (!r.ok) throw Object.assign(new Error("RPC_FAILED"), { status: r.status }); return json(r); },
    async list(bucket, prefix, offset) {
      const r = await fetch(`${SB}/storage/v1/object/list/${encodeURIComponent(bucket)}`, { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ prefix, limit: PAGE, offset, sortBy: { column: "created_at", order: "asc" } }) });
      if (!r.ok) throw Object.assign(new Error("STORAGE_LIST_FAILED"), { status: r.status });
      return (await json(r)) || [];
    },
    async remove(bucket, paths) {
      if (!paths.length) return { ok: true, deleted: 0 };
      const r = await fetch(`${SB}/storage/v1/object/${encodeURIComponent(bucket)}`, { method: "DELETE", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: paths }) });
      if (!r.ok) return { ok: false, deleted: 0 };
      const d = await json(r);
      return { ok: true, deleted: Array.isArray(d) ? d.length : 0 };
    },
  };
}

// Walk the bucket (root folders are user ids) and collect object paths older than the cutoff.
async function listExpiredObjects(db, bucket, cutoffMs) {
  const expired = [];
  const walk = async (prefix, depth) => {
    for (let page = 0; page < MAX_PAGES; page++) {
      const entries = await db.list(bucket, prefix, page * PAGE);
      for (const e of entries) {
        const full = prefix ? `${prefix}/${e.name}` : e.name;
        if (!e.id) { if (depth < 3) await walk(full, depth + 1); continue; } // folder
        const created = parseUtc(e.created_at || e.updated_at || "");
        if (Number.isFinite(created) && created <= cutoffMs) expired.push(full); // keep the real object key for deletion; comparison uses referenceKeys()
      }
      if (entries.length < PAGE) break;
    }
  };
  await walk("", 0);
  return expired;
}

function isReferenced(path, refs, bucket) {
  for (const k of referenceKeys(path, bucket)) if (refs.has(k)) return true;
  return false;
}

function isHeldPath(path, heldPrefixes, bucket) {
  for (const k of referenceKeys(path, bucket)) if (heldPrefixes.has(k) || heldPrefixes.has(k.split("/")[0])) return true;
  return false;
}

// Every photo path referenced by a report or a saved template, plus prefixes of legal-hold reports.
// Throws if a page cannot be read as an array (R7).
async function referencedPhotoPaths(db, bucket) {
  const refs = new Set();
  const heldPrefixes = new Set();
  for (let page = 0; page < MAX_PAGES * 10; page++) {
    const rows = await db.get(`inspection_reports?select=id,public_id,submitted_by,report_photos,legal_hold&order=id.asc&limit=${PAGE}&offset=${page * PAGE}`);
    for (const r of rows) {
      for (const p of photoPaths(r.report_photos, bucket)) refs.add(p);
      if (r.legal_hold === true) {
        for (const x of [r.submitted_by, r.id, r.public_id]) if (x) heldPrefixes.add(String(x));
      }
    }
    if (rows.length < PAGE) break;
    if (page === MAX_PAGES * 10 - 1) throw Object.assign(new Error("REFERENCE_SCAN_INCOMPLETE"), { status: 0 });
  }
  const RX = /[^\s"'<>()]+\.(?:jpe?g|png|webp)(?:[?#][^\s"'<>()]*)?/gi;
  const addTemplateRefs = (v, depth = 0) => {
    if (depth > 12 || v == null) return;
    if (typeof v === "string") {
      if (/\.(?:jpe?g|png|webp)\b/i.test(v)) { for (const k of referenceKeys(v, bucket)) refs.add(k); for (const m of v.match(RX) || []) for (const k of referenceKeys(m, bucket)) refs.add(k); }
    } else if (Array.isArray(v)) for (const x of v) addTemplateRefs(x, depth + 1);
    else if (typeof v === "object") for (const x of Object.values(v)) addTemplateRefs(x, depth + 1);
  };
  for (let page = 0; page < MAX_PAGES * 10; page++) {
    const rows = await db.get(`inspector_templates?select=user_id,template&order=user_id.asc&limit=${PAGE}&offset=${page * PAGE}`);
    for (const r of rows) {
      addTemplateRefs(r.template || {});
    }
    if (rows.length < PAGE) break;
    if (page === MAX_PAGES * 10 - 1) throw Object.assign(new Error("REFERENCE_SCAN_INCOMPLETE"), { status: 0 });
  }
  return { refs, heldPrefixes };
}

async function runRetention({ SB, SK, now = new Date(), dryRun = false, bucket = process.env.INSPECTION_PHOTO_BUCKET || "inspection-photos", rawBucket = process.env.QUARANTINE_RAW_BUCKET || "quarantine-raw", runId }) {
  const db = makeClient(SB, SK);
  const cutoff = new Date(now.getTime() - ABANDONED_UPLOAD_DAYS * DAY_MS);
  const cutoffIso = cutoff.toISOString();
  const summary = { cutoff: cutoffIso, dryRun, abandoned_photo_objects_deleted: 0, quarantine_rows_deleted: 0, raw_objects_deleted: 0, errors: 0 };
  const audit = (action, target_type, target_id, item_count, meta = {}) =>
    dryRun ? Promise.resolve(true) : writeAudit({ SB, SK }, { actor: null, action, target_type, target_id, request_id: runId, item_count, meta: { ...meta, run_id: runId } });

  // (1) Orphan photo objects: old AND unreferenced AND not under a legal-hold report/prefix.
  try {
    const { refs, heldPrefixes } = await referencedPhotoPaths(db, bucket); // throws => skip the sweep entirely
    const expired = (await listExpiredObjects(db, bucket, cutoff.getTime()))
      .filter((p) => !isReferenced(p, refs, bucket) && !isHeldPath(p, heldPrefixes, bucket));
    for (let i = 0; i < expired.length; i += 100) {
      const chunk = expired.slice(i, i + 100);
      if (dryRun) { summary.abandoned_photo_objects_deleted += chunk.length; continue; }
      const rm = await db.remove(bucket, chunk);
      if (!rm.ok) { summary.errors++; continue; }
      summary.abandoned_photo_objects_deleted += rm.deleted;
      if (rm.deleted) await audit("retention_delete_abandoned_upload", "storage_bucket", bucket, rm.deleted, { kind: "unreferenced_photo", bucket });
    }
  } catch (_) { summary.errors++; safeLog("error", "retention orphan sweep failed", { route: "/api/retention", code: "ORPHAN_SWEEP_FAILED" }); }

  // (2) Abandoned / failed quarantine ingests older than 90 days by created_at (service-role RPCs;
  // migration 0008 filters status, legal_hold and created_at in SQL; rows are re-checked here).
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const listed = await db.rpc("retention_list_quarantine", { cutoff: cutoffIso, max_rows: PAGE });
      if (!Array.isArray(listed) || !listed.length) break;
      const rows = listed.filter((r) => r && typeof r.status === "string" && CLEANABLE_QUARANTINE_STATUS.has(r.status) && r.legal_hold === false);
      if (rows.length < listed.length) { summary.errors++; safeLog("error", "retention quarantine list returned ineligible rows", { route: "/api/retention", code: "QUARANTINE_FILTER_MISMATCH" }); }
      if (!rows.length) break;
      if (dryRun) { summary.quarantine_rows_deleted += rows.length; summary.raw_objects_deleted += rows.length; break; }
      const paths = rows.map((r) => r.storage_path).filter((p) => typeof p === "string" && p && !p.includes(".."));
      const rm = await db.remove(rawBucket, paths);
      if (!rm.ok) { summary.errors++; break; } // keep rows so the files are retried next run
      const n = Number(await db.rpc("retention_delete_quarantine", { ids: rows.map((r) => r.id) })) || 0;
      summary.raw_objects_deleted += rm.deleted;
      summary.quarantine_rows_deleted += n;
      for (const r of rows) await audit("retention_delete_quarantine_upload", "quarantine_ingest", r.id, 1, { kind: "abandoned_raw_upload", bucket: rawBucket });
      if (listed.length < PAGE) break;
    }
  } catch (_) { summary.errors++; safeLog("error", "retention quarantine cleanup failed", { route: "/api/retention", code: "QUARANTINE_CLEANUP_FAILED" }); }

  const total = summary.abandoned_photo_objects_deleted + summary.quarantine_rows_deleted + summary.raw_objects_deleted;
  if (!dryRun) await audit("retention_run", "job", "abandoned-upload-cleanup", total, { cutoff: cutoffIso, result: summary.errors ? "partial" : "ok" });
  return summary;
}

module.exports = { runRetention, photoPaths, listExpiredObjects, referencedPhotoPaths, isHeldPath, ABANDONED_UPLOAD_DAYS, CLEANABLE_QUARANTINE_STATUS };
