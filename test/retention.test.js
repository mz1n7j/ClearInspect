// Retention job (abandoned-upload cleanup ONLY; reports are never purged). Synthetic data only; all network is stubbed with an in-memory Supabase.
const test = require("node:test");
const assert = require("node:assert");

const DAY = 864e5;
const NOW = Date.now();
const ago = (d) => new Date(NOW - d * DAY).toISOString();

function makeDb() {
  return {
    reports: [
      { id: "11111111-0000-4000-8000-000000000001", public_id: "rpt_old0000000000000000001", created_at: ago(100), purge_originals_after: ago(10), originals_purged_at: null,
        pii_enc: { v: 1, ct: "x" }, inspector_name: "Sample Inspector A", buyer_email: "buyer.test@example.test", property_address: "100 Example St, Testville, TX 00000",
        report_photos: [{ path: "user-1/old-a.jpg" }, { path: "user-1/old-b.jpg" }] },
      { id: "11111111-0000-4000-8000-000000000002", public_id: "rpt_new0000000000000000002", created_at: ago(10), purge_originals_after: new Date(NOW + 80 * DAY).toISOString(), originals_purged_at: null,
        pii_enc: { v: 1, ct: "y" }, inspector_name: null, report_photos: [{ path: "user-2/new-a.jpg" }] },
    ],
    objects: { "inspection-photos": { "user-1/old-a.jpg": ago(100), "user-1/old-b.jpg": ago(100), "user-2/new-a.jpg": ago(10), "user-3/orphan-old.jpg": ago(95), "user-3/orphan-new.jpg": ago(5), "user-4/template-ref-old.jpg": ago(200) },
      "quarantine-raw": { "q/old.pdf": ago(91), "q/abandoned.pdf": ago(95), "q/approved.pdf": ago(120), "q/new.pdf": ago(3) } },
    templates: [{ user_id: "user-4", template: { fills: { a: { photos: [{ path: "user-4/template-ref-old.jpg" }] } } } }],
    quarantine: [
      { id: "q-old", status: "failed", storage_path: "q/old.pdf", created_at: ago(91), purge_after: ago(77), purged_at: null },
      { id: "q-abandoned", status: "needs_review", storage_path: "q/abandoned.pdf", created_at: ago(95), purge_after: ago(81), purged_at: null },
      { id: "q-approved", status: "approved", storage_path: "q/approved.pdf", created_at: ago(120), purge_after: ago(106), purged_at: null },
      { id: "q-new", status: "failed", storage_path: "q/new.pdf", created_at: ago(3), purge_after: new Date(NOW + 11 * DAY).toISOString(), purged_at: null }],
    audit: [],
    calls: [],
  };
}

function installFetch(db) {
  const ok = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => (j === undefined ? "" : JSON.stringify(j)) });
  global.fetch = async (url, opts = {}) => {
    const u = decodeURIComponent(String(url)); const m = opts.method || "GET"; const body = opts.body ? JSON.parse(opts.body) : undefined;
    db.calls.push({ u, m, body });
    if (u.includes("/rest/v1/audit_log") && m === "POST") { db.audit.push(body); return ok(undefined, 201); }
    if (u.includes("/rest/v1/inspection_reports") && m === "GET") {
      const off = Number((u.match(/offset=(\d+)/) || [])[1] || 0), lim = Number((u.match(/limit=(\d+)/) || [])[1] || 500);
      return ok(db.reports.slice(off, off + lim).map(({ id, report_photos }) => ({ id, report_photos })));
    }
    if (u.includes("/rest/v1/inspector_templates") && m === "GET") return ok(db.templates);
    if (m === "PATCH" && u.includes("/rest/v1/inspection_reports")) throw new Error("retention must never modify reports");
    if (u.includes("/rpc/retention_list_quarantine")) return ok(db.quarantine.filter((q) => q.purged_at === null && q.status !== "approved" && (q.purge_after <= new Date().toISOString() || q.created_at <= body.cutoff)).map(({ id, storage_path, status }) => ({ id, storage_path, status })));
    if (u.includes("/rpc/retention_delete_quarantine")) { const before = db.quarantine.length; db.quarantine = db.quarantine.filter((q) => !body.ids.includes(q.id)); return ok(before - db.quarantine.length); }
    let mm = u.match(/\/storage\/v1\/object\/list\/([^/?]+)/);
    if (mm) {
      const objs = db.objects[mm[1]] || {}; const prefix = body.prefix;
      const names = new Map();
      for (const [p, created] of Object.entries(objs)) {
        if (prefix && !p.startsWith(prefix + "/")) continue;
        const rest = prefix ? p.slice(prefix.length + 1) : p; const [head, ...tail] = rest.split("/");
        names.set(head, tail.length ? { name: head, id: null } : { name: head, id: "obj-" + head, created_at: created });
      }
      return ok([...names.values()].slice(body.offset, body.offset + body.limit));
    }
    mm = u.match(/\/storage\/v1\/object\/([^/?]+)$/);
    if (mm && m === "DELETE") { const b = db.objects[mm[1]] || {}; const del = body.prefixes.filter((p) => p in b); del.forEach((p) => delete b[p]); return ok(del.map((name) => ({ name }))); }
    return ok([]);
  };
}

const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; }, removeHeader() {} }; return r; };
async function callCron(headers = {}, query = {}) {
  delete require.cache[require.resolve("../api/retention")];
  const h = require("../api/retention"); const res = mkRes();
  await h({ method: "GET", headers, query, body: {} }, res); return res;
}

test.beforeEach(() => { process.env.SUPABASE_URL = "http://sb.local"; process.env.SUPABASE_SERVICE_KEY = "svc"; process.env.CRON_SECRET = "test-cron-secret-0123456789"; process.env.RETENTION_ENABLED = "true"; });

test("retention: fails closed without CRON_SECRET or with a wrong secret (no DB/storage calls)", async () => {
  const db = makeDb(); installFetch(db);
  delete process.env.CRON_SECRET;
  let res = await callCron({ authorization: "Bearer " });
  assert.strictEqual(res.code, 401);
  res = await callCron({});
  assert.strictEqual(res.code, 401);
  process.env.CRON_SECRET = "test-cron-secret-0123456789";
  res = await callCron({ authorization: "Bearer wrong-secret-wrong-secret" });
  assert.strictEqual(res.code, 401);
  process.env.CRON_SECRET = "short";
  res = await callCron({ authorization: "Bearer short" });
  assert.strictEqual(res.code, 401, "too-short secrets are treated as unconfigured");
  assert.strictEqual(db.calls.length, 0);
});

test("retention: NEVER purges report originals or photos attached to reports/templates, however old", async () => {
  const db = makeDb(); installFetch(db);
  const before = JSON.stringify(db.reports);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(JSON.stringify(db.reports), before, "reports are untouched (pii_enc, identity, photos, purge markers)");
  const photos = db.objects["inspection-photos"];
  for (const k of ["user-1/old-a.jpg", "user-1/old-b.jpg", "user-2/new-a.jpg", "user-4/template-ref-old.jpg", "user-3/orphan-new.jpg"]) assert.ok(k in photos, k + " must remain");
  assert.ok(!("user-3/orphan-old.jpg" in photos), "unreferenced object older than 90 days is an abandoned upload");
  assert.ok(!db.calls.some((c) => c.m === "PATCH" || (c.m === "DELETE" && /inspection_reports/.test(c.u))));
  assert.ok(!db.audit.some((a) => /report_originals|purge_report/.test(a.action)));
  assert.strictEqual(res.body.abandoned_photo_objects_deleted, 1);
  assert.ok(!("reports_purged" in res.body));
});

test("retention: quarantine cleanup deletes only failed/rejected/abandoned ingests, never approved ones, and audits without PII", async () => {
  const db = makeDb(); installFetch(db);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  const raw = db.objects["quarantine-raw"];
  assert.ok(!("q/old.pdf" in raw) && !("q/abandoned.pdf" in raw), "failed + abandoned (needs_review) raw uploads removed");
  assert.ok("q/approved.pdf" in raw, "approved ingest raw file is retained");
  assert.ok("q/new.pdf" in raw, "recent ingest is retained");
  assert.deepStrictEqual(db.quarantine.map((q) => q.id).sort(), ["q-approved", "q-new"]);
  assert.strictEqual(res.body.quarantine_rows_deleted, 2);
  assert.strictEqual(res.body.raw_objects_deleted, 2);
  const actions = db.audit.map((a) => a.action);
  assert.ok(actions.includes("retention_delete_abandoned_upload") && actions.includes("retention_delete_quarantine_upload"));
  assert.strictEqual(actions[actions.length - 1], "retention_run");
  assert.ok(db.audit.every((a) => a.at && "item_count" in a && "actor" in a));
  assert.ok(!/example\.test|Sample Inspector|Example St|\.jpg|\.pdf/.test(JSON.stringify(db.audit)), "audit log must not contain PII or paths");
  assert.ok(!JSON.stringify(res.body).match(/example\.test|\.jpg|\.pdf/));
  // Idempotent second run.
  const auditBefore = db.audit.length;
  const res2 = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res2.body.abandoned_photo_objects_deleted + res2.body.quarantine_rows_deleted + res2.body.raw_objects_deleted, 0);
  assert.deepStrictEqual(db.audit.slice(auditBefore).map((a) => a.action), ["retention_run"]);
});

test("retention: an RPC that still lists approved ingests (migration 0008 not applied) never gets them deleted", async () => {
  const db = makeDb(); installFetch(db);
  const inner = global.fetch;
  global.fetch = async (url, opts = {}) => {
    if (String(url).includes("/rpc/retention_list_quarantine")) return { ok: true, status: 200, json: async () => [], text: async () => JSON.stringify(db.quarantine.map(({ id, storage_path }) => ({ id, storage_path }))) };
    return inner(url, opts);
  };
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 207, "rows without a status are rejected and reported as an error");
  assert.strictEqual(db.quarantine.length, 4);
  assert.ok("q/approved.pdf" in db.objects["quarantine-raw"] && "q/old.pdf" in db.objects["quarantine-raw"]);
});

test("retention: if references cannot be read, the orphan sweep deletes nothing (fail closed)", async () => {
  const db = makeDb(); installFetch(db);
  const inner = global.fetch;
  global.fetch = async (url, opts = {}) => String(url).includes("/rest/v1/inspector_templates") ? { ok: false, status: 500, json: async () => ({}), text: async () => "" } : inner(url, opts);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 207);
  assert.ok("user-3/orphan-old.jpg" in db.objects["inspection-photos"]);
});

test("retention: dry run deletes nothing and writes no audit rows", async () => {
  const db = makeDb(); installFetch(db);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" }, { dryRun: "1" });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.body.abandoned_photo_objects_deleted, 1);
  assert.strictEqual(res.body.quarantine_rows_deleted, 2);
  assert.ok("user-3/orphan-old.jpg" in db.objects["inspection-photos"]);
  assert.strictEqual(db.audit.length, 0);
  assert.ok(!db.calls.some((c) => c.m === "DELETE" || c.m === "PATCH"));
});

test("retention: without RETENTION_ENABLED=true the job is a dry run (safety switch)", async () => {
  const db = makeDb(); installFetch(db);
  for (const v of [undefined, "1", "TRUE"]) {
    if (v === undefined) delete process.env.RETENTION_ENABLED; else process.env.RETENTION_ENABLED = v;
    const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.retentionEnabled, false);
    assert.strictEqual(res.body.dryRun, true);
  }
  assert.ok("user-3/orphan-old.jpg" in db.objects["inspection-photos"]);
  assert.ok(!db.calls.some((c) => c.m === "DELETE" || c.m === "PATCH"));
});

test("retention: a failed storage delete leaves quarantine rows for the next run", async () => {
  const db = makeDb(); installFetch(db);
  const inner = global.fetch;
  global.fetch = async (url, opts = {}) => (String(url).match(/\/storage\/v1\/object\/quarantine-raw$/) && opts.method === "DELETE") ? { ok: false, status: 500, json: async () => ({}), text: async () => "" } : inner(url, opts);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 207);
  assert.strictEqual(db.quarantine.length, 4);
});

test("migration 0008 and docs: retention is cleanup-only, legal_hold columns exist, quarantine RPC excludes approved", () => {
  const fs = require("fs"), path = require("path");
  const mig = fs.readFileSync(path.join(__dirname, "../db/migrations/0008_privacy_policy_backend.sql"), "utf8");
  assert.match(mig, /add column if not exists legal_hold boolean not null default false/);
  assert.match(mig, /status in \('received','redacting','needs_review','rejected','failed'\)/);
  assert.ok(!/'approved'/.test(mig.replace(/--.*$/gm, "")), "approved ingests are not eligible for cleanup");
  const src = fs.readFileSync(path.join(__dirname, "../server/retention.js"), "utf8");
  assert.ok(!/originals_purged_at|purge_originals_after|pii_enc/.test(src.replace(/\/\/.*$/gm, "")), "retention code must not touch report originals");
});

test("vercel.json schedules the retention cron daily", () => {
  const v = require("../vercel.json");
  const c = v.crons.find((x) => x.path === "/api/retention");
  assert.ok(c);
  assert.match(c.schedule, /^\d+ \d+ \* \* \*$/);
});
