// 90-day retention job. Synthetic data only; all network is stubbed with an in-memory Supabase.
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
    objects: { "inspection-photos": { "user-1/old-a.jpg": ago(100), "user-1/old-b.jpg": ago(100), "user-2/new-a.jpg": ago(10), "user-3/orphan-old.jpg": ago(95), "user-3/orphan-new.jpg": ago(5) },
      "quarantine-raw": { "q/old.pdf": ago(91), "q/new.pdf": ago(3) } },
    quarantine: [{ id: "q-old", storage_path: "q/old.pdf", created_at: ago(91), purge_after: ago(77), purged_at: null }, { id: "q-new", storage_path: "q/new.pdf", created_at: ago(3), purge_after: new Date(NOW + 11 * DAY).toISOString(), purged_at: null }],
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
      const nowIso = u.match(/purge_originals_after\.lte\.([^,)]+)/)[1]; const cut = u.match(/created_at\.lte\.([^,)]+)/)[1];
      return ok(db.reports.filter((r) => r.originals_purged_at === null && (r.purge_originals_after <= nowIso || r.created_at <= cut)).map(({ id, public_id, report_photos }) => ({ id, public_id, report_photos })));
    }
    if (u.includes("/rest/v1/inspection_reports") && m === "PATCH") {
      const id = u.match(/id=eq\.([^&]+)/)[1]; const r = db.reports.find((x) => x.id === id && x.originals_purged_at === null);
      if (r) Object.assign(r, body); return ok(undefined, 204);
    }
    if (u.includes("/rpc/retention_list_quarantine")) return ok(db.quarantine.filter((q) => q.purged_at === null && (q.purge_after <= new Date().toISOString() || q.created_at <= body.cutoff)).map(({ id, storage_path }) => ({ id, storage_path })));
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

test("retention: originals older than 90 days are deleted and audited; newer ones remain; second run is a no-op", async () => {
  const db = makeDb(); installFetch(db);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  // old report: vault + legacy identity + photos gone, marked purged
  const [oldR, newR] = db.reports;
  assert.ok(oldR.originals_purged_at);
  for (const k of ["pii_enc", "inspector_name", "buyer_email", "property_address"]) assert.strictEqual(oldR[k], null, k);
  assert.deepStrictEqual(oldR.report_photos, []);
  // new report untouched
  assert.strictEqual(newR.originals_purged_at, null);
  assert.ok(newR.pii_enc);
  const photos = db.objects["inspection-photos"];
  assert.ok(!("user-1/old-a.jpg" in photos) && !("user-1/old-b.jpg" in photos) && !("user-3/orphan-old.jpg" in photos));
  assert.ok("user-2/new-a.jpg" in photos && "user-3/orphan-new.jpg" in photos);
  assert.ok(!("q/old.pdf" in db.objects["quarantine-raw"]) && "q/new.pdf" in db.objects["quarantine-raw"]);
  assert.deepStrictEqual(db.quarantine.map((q) => q.id), ["q-new"]);
  // audit: one entry per deletion + run summary; counts; no PII values
  const actions = db.audit.map((a) => a.action);
  assert.ok(actions.includes("retention_purge_report_originals"));
  assert.ok(actions.includes("retention_delete_storage_objects"));
  assert.ok(actions.includes("retention_delete_quarantine_original"));
  assert.strictEqual(actions[actions.length - 1], "retention_run");
  const purge = db.audit.find((a) => a.action === "retention_purge_report_originals");
  assert.strictEqual(purge.target_id, "rpt_old0000000000000000001");
  assert.strictEqual(purge.item_count, 3); // vault row + 2 photos
  assert.ok(db.audit.every((a) => a.at && "item_count" in a && "actor" in a));
  const blob = JSON.stringify(db.audit);
  assert.ok(!/example\.test|Sample Inspector|Example St|\.jpg|\.pdf/.test(blob), "audit log must not contain PII or paths");
  assert.strictEqual(res.body.reports_purged, 1);
  assert.strictEqual(res.body.photo_objects_deleted, 3);
  assert.strictEqual(res.body.quarantine_rows_deleted, 1);
  assert.ok(!JSON.stringify(res.body).match(/example\.test|\.jpg/));

  // Idempotent second run: nothing else is deleted, only the run summary is logged.
  const auditBefore = db.audit.length;
  const res2 = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res2.code, 200);
  assert.strictEqual(res2.body.reports_purged + res2.body.photo_objects_deleted + res2.body.quarantine_rows_deleted, 0);
  assert.deepStrictEqual(db.audit.slice(auditBefore).map((a) => a.action), ["retention_run"]);
  assert.ok("user-2/new-a.jpg" in photos && newR.pii_enc);
});

test("retention: dry run deletes nothing and writes no audit rows", async () => {
  const db = makeDb(); installFetch(db);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" }, { dryRun: "1" });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.body.reports_purged, 1);
  assert.ok(db.reports[0].pii_enc && "user-1/old-a.jpg" in db.objects["inspection-photos"]);
  assert.strictEqual(db.audit.length, 0);
  assert.ok(!db.calls.some((c) => c.m === "DELETE" || c.m === "PATCH"));
});

test("retention: without RETENTION_ENABLED=true the job is a dry run (legal-hold safety switch)", async () => {
  const db = makeDb(); installFetch(db);
  for (const v of [undefined, "1", "TRUE"]) {
    if (v === undefined) delete process.env.RETENTION_ENABLED; else process.env.RETENTION_ENABLED = v;
    const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.retentionEnabled, false);
    assert.strictEqual(res.body.dryRun, true);
  }
  assert.ok(db.reports[0].pii_enc && "user-1/old-a.jpg" in db.objects["inspection-photos"]);
  assert.ok(!db.calls.some((c) => c.m === "DELETE" || c.m === "PATCH"));
});

test("retention: a failed storage delete leaves the row unpurged for the next run", async () => {
  const db = makeDb(); installFetch(db);
  const inner = global.fetch;
  global.fetch = async (url, opts = {}) => (String(url).match(/\/storage\/v1\/object\/inspection-photos$/) && opts.method === "DELETE") ? { ok: false, status: 500, json: async () => ({}), text: async () => "" } : inner(url, opts);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 207);
  assert.strictEqual(db.reports[0].originals_purged_at, null);
  assert.ok(db.reports[0].pii_enc);
});

test("vercel.json schedules the retention cron daily", () => {
  const v = require("../vercel.json");
  const c = v.crons.find((x) => x.path === "/api/retention");
  assert.ok(c);
  assert.match(c.schedule, /^\d+ \d+ \* \* \*$/);
});
