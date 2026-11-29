// 90-day retention of identifiable originals (privacy policy commitment).
// Deletes: (1) every object in the private photo bucket older than 90 days, (2) the identity vault + legacy
// plaintext identity columns + photo references on inspection_reports past purge_originals_after / 90 days,
// (3) quarantine.report_ingest rows and their raw files. Every deletion is written to the append-only audit
// log (who = "system:retention" actor null + action, what = pseudonymous/internal id or bucket, when, count).
// Idempotent: only rows with originals_purged_at IS NULL / purged_at IS NULL are selected, and deleting an
// already-deleted storage object is a no-op. No PII (paths, names, emails) is ever logged or audited.
const { writeAudit } = require("./audit");
const { safeLog } = require("./privacy/log");

const RETENTION_DAYS = 90;
const DAY_MS = 864e5;
const PAGE = 500;
const MAX_PAGES = 20;

const LEGACY_IDENTITY_NULLS = {
  pii_enc: null, inspector_name: null, company_name: null, license_no: null, property_address: null,
  buyer_email: null, seller_email: null, realtor_email: null, report_text_excerpt: null, inspection_date: null,
  report_photos: [],
};

function photoPaths(list, bucket) {
  const out = [];
  for (const p of Array.isArray(list) ? list : []) {
    let path = typeof p === "string" ? p : p && typeof p.path === "string" ? p.path : "";
    const m = path.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/([^?]+)/);
    if (m) path = m[1] === bucket ? decodeURIComponent(m[2]) : "";
    if (path.startsWith(bucket + "/")) path = path.slice(bucket.length + 1);
    if (path && !path.includes("..")) out.push(path);
  }
  return out;
}

function makeClient(SB, SK) {
  const H = { apikey: SK, Authorization: `Bearer ${SK}` };
  const json = async (r) => { const t = await r.text(); return t ? JSON.parse(t) : null; };
  return {
    async get(path) { const r = await fetch(`${SB}/rest/v1/${path}`, { headers: H }); if (!r.ok) throw Object.assign(new Error("DB_READ_FAILED"), { status: r.status }); return (await json(r)) || []; },
    async patch(path, body) { const r = await fetch(`${SB}/rest/v1/${path}`, { method: "PATCH", headers: { ...H, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(body) }); return r.ok; },
    async rpc(fn, args) { const r = await fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify(args) }); if (!r.ok) throw Object.assign(new Error("RPC_FAILED"), { status: r.status }); return json(r); },
    // Storage list: returns entries with name, id (null for folders), created_at.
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
        const created = Date.parse(e.created_at || e.updated_at || "");
        if (Number.isFinite(created) && created <= cutoffMs) expired.push(full);
      }
      if (entries.length < PAGE) break;
    }
  };
  await walk("", 0);
  return expired;
}

async function runRetention({ SB, SK, now = new Date(), dryRun = false, bucket = process.env.INSPECTION_PHOTO_BUCKET || "inspection-photos", rawBucket = process.env.QUARANTINE_RAW_BUCKET || "quarantine-raw", runId }) {
  const db = makeClient(SB, SK);
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * DAY_MS);
  const cutoffIso = cutoff.toISOString();
  const nowIso = now.toISOString();
  const summary = { cutoff: cutoffIso, dryRun, reports_purged: 0, photo_objects_deleted: 0, quarantine_rows_deleted: 0, raw_objects_deleted: 0, errors: 0 };
  const audit = (action, target_type, target_id, item_count, meta = {}) =>
    dryRun ? Promise.resolve(true) : writeAudit({ SB, SK }, { actor: null, action, target_type, target_id, request_id: runId, item_count, meta: { ...meta, run_id: runId } });

  // (1) Report rows: identity vault + legacy plaintext + linked photos.
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await db.get(`inspection_reports?originals_purged_at=is.null&or=(purge_originals_after.lte.${encodeURIComponent(nowIso)},created_at.lte.${encodeURIComponent(cutoffIso)})&select=id,public_id,report_photos&order=created_at.asc&limit=${PAGE}`);
    if (!rows.length) break;
    for (const row of rows) {
      const paths = photoPaths(row.report_photos, bucket);
      if (dryRun) { summary.reports_purged++; summary.photo_objects_deleted += paths.length; continue; }
      const rm = await db.remove(bucket, paths);
      if (!rm.ok) { summary.errors++; safeLog("error", "retention photo delete failed", { route: "/api/retention", code: "STORAGE_DELETE_FAILED" }); continue; } // retried next run
      const ok = await db.patch(`inspection_reports?id=eq.${encodeURIComponent(row.id)}&originals_purged_at=is.null`, { ...LEGACY_IDENTITY_NULLS, originals_purged_at: nowIso });
      if (!ok) { summary.errors++; continue; }
      summary.reports_purged++;
      summary.photo_objects_deleted += rm.deleted;
      await audit("retention_purge_report_originals", "report", row.public_id || row.id, 1 + rm.deleted, { kind: "identity_vault+photos", bucket });
    }
    if (dryRun || rows.length < PAGE) break;
  }

  // (2) Any remaining photo objects older than 90 days (orphans: uploaded but never attached / already-purged rows).
  try {
    const expired = await listExpiredObjects(db, bucket, cutoff.getTime());
    for (let i = 0; i < expired.length; i += 100) {
      const chunk = expired.slice(i, i + 100);
      if (dryRun) { summary.photo_objects_deleted += chunk.length; continue; }
      const rm = await db.remove(bucket, chunk);
      if (!rm.ok) { summary.errors++; continue; }
      summary.photo_objects_deleted += rm.deleted;
      if (rm.deleted) await audit("retention_delete_storage_objects", "storage_bucket", bucket, rm.deleted, { kind: "expired_objects", bucket });
    }
  } catch (_) { summary.errors++; safeLog("error", "retention storage sweep failed", { route: "/api/retention", code: "STORAGE_LIST_FAILED" }); }

  // (3) quarantine.report_ingest rows + their raw uploads (service-role RPCs from migration 0003).
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const rows = (await db.rpc("retention_list_quarantine", { cutoff: cutoffIso, max_rows: PAGE })) || [];
      if (!rows.length) break;
      if (dryRun) { summary.quarantine_rows_deleted += rows.length; summary.raw_objects_deleted += rows.length; break; }
      const paths = rows.map((r) => r.storage_path).filter((p) => typeof p === "string" && p && !p.includes(".."));
      const rm = await db.remove(rawBucket, paths);
      if (!rm.ok) { summary.errors++; break; } // keep rows so the files are retried next run
      const n = Number(await db.rpc("retention_delete_quarantine", { ids: rows.map((r) => r.id) })) || 0;
      summary.raw_objects_deleted += rm.deleted;
      summary.quarantine_rows_deleted += n;
      for (const r of rows) await audit("retention_delete_quarantine_original", "quarantine_ingest", r.id, 1, { kind: "raw_upload", bucket: rawBucket });
      if (rows.length < PAGE) break;
    }
  } catch (_) { summary.errors++; safeLog("error", "retention quarantine purge failed", { route: "/api/retention", code: "QUARANTINE_PURGE_FAILED" }); }

  const total = summary.reports_purged + summary.photo_objects_deleted + summary.quarantine_rows_deleted + summary.raw_objects_deleted;
  if (!dryRun) await audit("retention_run", "job", "retention-90d", total, { cutoff: cutoffIso, result: summary.errors ? "partial" : "ok" });
  return summary;
}

module.exports = { runRetention, photoPaths, listExpiredObjects, RETENTION_DAYS, LEGACY_IDENTITY_NULLS };
