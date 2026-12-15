// Retention job (abandoned-upload cleanup ONLY; reports are never purged). Synthetic data only; all network is stubbed with an in-memory Supabase.
const test = require("node:test");
const assert = require("node:assert");

const DAY = 864e5;
const NOW = Date.now();
const ago = (d) => new Date(NOW - d * DAY).toISOString();

function makeDb() {
  return {
    reports: [
      { id: "11111111-0000-4000-8000-000000000001", public_id: "rpt_old0000000000000000001", submitted_by: "user-1", legal_hold: false, created_at: ago(100), purge_originals_after: ago(10), originals_purged_at: null,
        pii_enc: { v: 1, ct: "x" }, inspector_name: "Sample Inspector A", buyer_email: "buyer.test@example.test", property_address: "100 Example St, Testville, TX 00000",
        // Referenced under slash / bucket-prefix / URL-encoded forms of the same object keys (R3h).
        report_photos: [{ path: "/inspection-photos/user-1/old-a.jpg" }, { path: "inspection-photos%2Fuser-1%2Fold-b.jpg" }] },
      { id: "11111111-0000-4000-8000-000000000002", public_id: "rpt_new0000000000000000002", submitted_by: "user-2", legal_hold: false, created_at: ago(10), purge_originals_after: new Date(NOW + 80 * DAY).toISOString(), originals_purged_at: null,
        pii_enc: { v: 1, ct: "y" }, inspector_name: null, report_photos: [{ path: "user-2/new-a.jpg" }] },
    ],
    objects: { "inspection-photos": { "user-1/old-a.jpg": ago(100), "user-1/old-b.jpg": ago(100), "user-2/new-a.jpg": ago(10), "user-3/orphan-old.jpg": ago(95), "user-3/orphan-new.jpg": ago(5), "user-4/template-ref-old.jpg": ago(200) },
      "quarantine-raw": { "q/old.pdf": ago(91), "q/abandoned.pdf": ago(95), "q/approved.pdf": ago(120), "q/new.pdf": ago(3), "q/mid.pdf": ago(20), "q/held.pdf": ago(95) } },
    templates: [{ user_id: "user-4", template: { fills: { a: { photos: [{ path: "/inspection-photos/user-4/template-ref-old.jpg" }] } } } }],
    quarantine: [
      { id: "q-old", status: "failed", storage_path: "q/old.pdf", created_at: ago(91), purge_after: ago(77), legal_hold: false, purged_at: null },
      { id: "q-abandoned", status: "needs_review", storage_path: "q/abandoned.pdf", created_at: ago(95), purge_after: ago(81), legal_hold: false, purged_at: null },
      { id: "q-approved", status: "approved", storage_path: "q/approved.pdf", created_at: ago(120), purge_after: ago(106), legal_hold: false, purged_at: null },
      { id: "q-new", status: "failed", storage_path: "q/new.pdf", created_at: ago(3), purge_after: new Date(NOW + 11 * DAY).toISOString(), legal_hold: false, purged_at: null },
      // 20 days old, purge_after already past (the old 14-day default): must NOT be deleted (R3e).
      { id: "q-mid", status: "failed", storage_path: "q/mid.pdf", created_at: ago(20), purge_after: ago(6), legal_hold: false, purged_at: null },
      { id: "q-held", status: "failed", storage_path: "q/held.pdf", created_at: ago(95), purge_after: ago(81), legal_hold: true, purged_at: null }],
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
      return ok(db.reports.slice(off, off + lim).map(({ id, public_id, submitted_by, report_photos, legal_hold }) => ({ id, public_id, submitted_by, report_photos, legal_hold })));
    }
    if (u.includes("/rest/v1/inspector_templates") && m === "GET") return ok(db.templates);
    if (m === "PATCH" && u.includes("/rest/v1/inspection_reports")) throw new Error("retention must never modify reports");
    if (u.includes("/rpc/retention_list_quarantine")) return ok(db.quarantine.filter((q) => q.purged_at === null && q.status !== "approved" && q.legal_hold === false && q.created_at <= body.cutoff).map(({ id, storage_path, status, legal_hold }) => ({ id, storage_path, status, legal_hold })));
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
  assert.ok("q/mid.pdf" in raw && "q/held.pdf" in raw, "sub-90-day and legal-hold ingests are retained");
  assert.deepStrictEqual(db.quarantine.map((q) => q.id).sort(), ["q-approved", "q-held", "q-mid", "q-new"]);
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
  assert.strictEqual(db.quarantine.length, 6);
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
  assert.strictEqual(db.quarantine.length, 6);
});

test("migration 0008 and docs: retention is cleanup-only, legal_hold columns exist, quarantine RPC excludes approved", () => {
  const fs = require("fs"), path = require("path");
  const mig = fs.readFileSync(path.join(__dirname, "../db/migrations/0008_privacy_policy_backend.sql"), "utf8");
  assert.match(mig, /add column if not exists legal_hold boolean not null default false/);
  assert.match(mig, /alter table quarantine\.report_ingest[\s\S]*legal_hold boolean not null default false/);
  assert.match(mig, /status in \('received','redacting','needs_review','rejected','failed'\)/);
  assert.match(mig, /and r\.created_at <= cutoff/);
  assert.ok(!/r\.purge_after\s*<=/.test(mig.replace(/--.*$/gm, "")), "cleanup must not use purge_after");
  assert.match(mig, /alter table quarantine\.report_ingest alter column purge_after drop default/);
  assert.ok(!/'approved'/.test(mig.replace(/--.*$/gm, "")), "approved ingests are not eligible for cleanup");
  const src = fs.readFileSync(path.join(__dirname, "../server/retention.js"), "utf8");
  assert.ok(!/originals_purged_at|purge_originals_after|pii_enc/.test(src.replace(/\/\/.*$/gm, "")), "retention code must not touch report originals");
});


test("R3e: a non-approved quarantine row ~20 days old is kept even when purge_after has already passed", async () => {
  const db = makeDb(); installFetch(db);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.ok(db.quarantine.some((q) => q.id === "q-mid" && q.status === "failed"));
  assert.ok("q/mid.pdf" in db.objects["quarantine-raw"]);
  // The 91-day failed row is still deleted.
  assert.ok(!db.quarantine.some((q) => q.id === "q-old"));
});

test("R3h: referenced photos with a leading slash, bucket prefix, or URL encoding are never treated as orphans", async () => {
  const db = makeDb(); installFetch(db);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  const photos = db.objects["inspection-photos"];
  assert.ok("user-1/old-a.jpg" in photos && "user-1/old-b.jpg" in photos);
  assert.ok("user-4/template-ref-old.jpg" in photos);
});

test("R7: a null or non-array reference-lookup body aborts the photo sweep and deletes nothing", async () => {
  for (const body of [null, { rows: [] }, "nope"]) {
    const db = makeDb(); installFetch(db);
    const inner = global.fetch;
    global.fetch = async (url, opts = {}) => {
      if (String(url).includes("/rest/v1/inspection_reports")) {
        const s = body === null || body === undefined ? "" : JSON.stringify(body);
        return { ok: true, status: 200, json: async () => body, text: async () => s };
      }
      return inner(url, opts);
    };
    const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
    assert.strictEqual(res.code, 207, JSON.stringify({ body, res: res.body }));
    assert.ok("user-3/orphan-old.jpg" in db.objects["inspection-photos"], "orphan must survive a bad reference lookup");
  }
});

test("R5b: zone-less object timestamps are parsed as UTC, so an old zone-less created_at is expired", async () => {
  const db = makeDb();
  // 2019-01-01T00:00:00 with no Z would be "in the future" if parsed as local behind UTC, or
  // inconsistently if parsed as local. We require UTC, so it is far in the past and eligible.
  db.objects["inspection-photos"]["user-9/zoneless.jpg"] = "2019-01-01T00:00:00";
  installFetch(db);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.ok(!("user-9/zoneless.jpg" in db.objects["inspection-photos"]));
  const { parseUtc } = require("../server/privacy/photoPath");
  assert.strictEqual(parseUtc("2019-01-01T00:00:00"), Date.parse("2019-01-01T00:00:00.000Z"));
  assert.strictEqual(parseUtc("2019-01-01"), Date.parse("2019-01-01T00:00:00.000Z"));
});

test("legal hold: held quarantine rows and orphan photos under a held report or prefix are skipped", async () => {
  const db = makeDb();
  db.reports.push({
    id: "11111111-0000-4000-8000-000000000009", public_id: "rpt_held000000000000000009",
    submitted_by: "user-held", legal_hold: true, report_photos: [],
  });
  db.objects["inspection-photos"]["user-held/orphan-old.jpg"] = ago(95);
  installFetch(db);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.ok(db.quarantine.some((q) => q.id === "q-held"));
  assert.ok("q/held.pdf" in db.objects["quarantine-raw"]);
  assert.ok("user-held/orphan-old.jpg" in db.objects["inspection-photos"], "held prefix must not be swept");
  assert.ok(!("user-3/orphan-old.jpg" in db.objects["inspection-photos"]), "unrelated orphans are still cleaned up");
});

test("vercel.json schedules the retention cron daily", () => {
  const v = require("../vercel.json");
  const c = v.crons.find((x) => x.path === "/api/retention");
  assert.ok(c);
  assert.match(c.schedule, /^\d+ \d+ \* \* \*$/);
});

test("R3h lows: references written with ./, ../, backslashes, ?query, #fragment or as signed URLs still protect the object; a true orphan is deleted", async () => {
  const db = makeDb();
  db.reports.push({ id: "11111111-0000-4000-8000-000000000005", public_id: "rpt_dots000000000000000005", submitted_by: "user-5", legal_hold: false, created_at: ago(100),
    report_photos: [{ path: "user-5/./a.jpg" }, { path: "user-5\\b.jpg" }, { path: "user-5/c.jpg?token=abc" }, { path: "user-5/d.jpg#frag" }, { path: "user-5/x/../f.jpg" },
      { path: "https://sb.local/storage/v1/object/sign/inspection-photos/user-5/e.jpg?token=zzz" }, { path: "/./inspection-photos//user-5//g.jpg" }] });
  db.templates.push({ user_id: "user-5", template: { fills: { a: { photos: [{ path: "inspection-photos\\user-5\\h.jpg?v=2" }] } }, note: "see user-5/i.jpg#top for roof" } });
  for (const n of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "orphan"]) db.objects["inspection-photos"][`user-5/${n}.jpg`] = ago(120);
  installFetch(db);
  const res = await callCron({ authorization: "Bearer test-cron-secret-0123456789" });
  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  const photos = db.objects["inspection-photos"];
  for (const n of ["a", "b", "c", "d", "e", "f", "g", "h", "i"]) assert.ok(`user-5/${n}.jpg` in photos, `${n} must be kept`);
  assert.ok(!("user-5/orphan.jpg" in photos), "a real orphan is still cleaned up");
});

test("0008: purge_after loses NOT NULL as well as its default, so ingest inserts that omit it keep working", () => {
  const mig = require("fs").readFileSync(require("path").join(__dirname, "../db/migrations/0008_privacy_policy_backend.sql"), "utf8").replace(/--.*$/gm, "");
  const dropNotNull = mig.search(/alter table quarantine\.report_ingest alter column purge_after drop not null/);
  const dropDefault = mig.search(/alter table quarantine\.report_ingest alter column purge_after drop default/);
  assert.ok(dropNotNull >= 0 && dropDefault >= 0, "both statements present");
  assert.ok(dropNotNull < dropDefault, "NOT NULL is dropped before the default");
});
