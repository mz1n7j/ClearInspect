// Disputes: filed_by_name now lives in pii_enc (filedByName). Covers the write path, staff hydration, the backfill script
// and that null-legacy-plaintext can then null the plaintext column. Synthetic fixtures; Supabase is an in-memory stub.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.PII_KEK_B64 = crypto.randomBytes(32).toString("base64");
process.env.PUBLIC_ID_HMAC_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.BLIND_INDEX_KEY_B64 = crypto.randomBytes(32).toString("base64");
process.env.SUPABASE_URL = "http://sb.local";
process.env.SUPABASE_SERVICE_KEY = "svc-test";
const { encryptField, decryptField, publicId } = require("../server/privacy/crypto");
const backfill = require("../scripts/backfill-disputes-pii");
const nullScript = require("../scripts/null-legacy-plaintext");

const FILER = "Testa Filerson", EMAIL = "filer.test@example.test", INSP = "Sample Inspector Z", ADDR = "9 Example Ln, Testville, TX 00000";
const aad = (id) => "disputes:" + id + ":pii";
const did = (n) => "22222222-0000-4000-8000-00000000000" + n;
const okJ = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j, text: async () => JSON.stringify(j) });
const mkRes = () => { const r = { headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, end() { return r; } }; return r; };

test("filing a dispute stores the filer name in pii_enc and never in the plaintext column; staff list hydrates it", async () => {
  const internal = "44444444-0000-4000-8000-000000000004";
  const pub = publicId("rpt", internal);
  const inserted = []; const orig = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = decodeURIComponent(String(url)); const m = opts.method || "GET";
    if (u.includes("/auth/v1/user")) return okJ({ id: "u-f", email: EMAIL });
    if (u.includes("/rest/v1/profiles?")) return okJ([{ id: "u-f", name: FILER, email: EMAIL, role: "inspector" }]);
    if (u.includes("/rest/v1/inspection_reports?public_id=eq.")) return okJ([{ id: internal, public_id: pub }]);
    if (u.includes("/rest/v1/disputes?") && u.includes("status=eq.pending") && m === "GET") return okJ([]);
    if (u.endsWith("/rest/v1/disputes") && m === "POST") { const row = JSON.parse(opts.body); inserted.push(row); return okJ([row], 201); }
    return okJ([]);
  };
  try {
    delete require.cache[require.resolve("../api/disputes.js")];
    const handler = require("../api/disputes.js");
    const res = mkRes();
    await handler({ method: "POST", headers: { authorization: "Bearer t" }, body: { action: "file", reportId: pub, reason: "Grade is unfair.", requestedGrade: "B", inspectorName: INSP, propertyAddress: ADDR } }, res);
    assert.strictEqual(res.code, 200, JSON.stringify(res.body));
    const row = inserted[0];
    assert.strictEqual(row.filed_by_name, null);
    assert.ok(!JSON.stringify(row).includes(FILER), "no plaintext filer name in the row");
    assert.strictEqual(JSON.parse(decryptField(row.pii_enc, aad(row.id))).filedByName, FILER);

    // staff list path hydrates filed_by_name from the vault (legacy rows with a plaintext name keep working too)
    const legacy = { id: did(2), status: "pending", filed_by_name: "Legacy Plain", filed_by_email: null, inspector_name: null, property_address: null, pii_enc: null, report_id: internal };
    global.fetch = async (url, opts = {}) => {
      const u = decodeURIComponent(String(url));
      if (u.includes("/auth/v1/user")) return okJ({ id: "u-a", email: "admin.test@example.test" });
      if (u.includes("/rest/v1/profiles?")) return okJ([{ id: "u-a", name: "Adm", email: "admin.test@example.test", role: "admin" }]);
      if (u.includes("/rest/v1/disputes?select=*")) return okJ([JSON.parse(JSON.stringify(row)), legacy]);
      return okJ([]);
    };
    const res2 = mkRes();
    await handler({ method: "POST", headers: { authorization: "Bearer t" }, body: { action: "list" } }, res2);
    assert.strictEqual(res2.code, 200, JSON.stringify(res2.body));
    const [d1, d2] = res2.body.disputes;
    assert.strictEqual(d1.filed_by_name, FILER); assert.strictEqual(d1.filed_by_email, EMAIL); assert.strictEqual(d1.inspector_name, INSP);
    assert.strictEqual(d2.filed_by_name, "Legacy Plain");
    assert.ok(!("pii_enc" in d1));
  } finally { global.fetch = orig; }
});

function install(db) {
  global.fetch = async (url, opts = {}) => {
    const u = new URL(url); const m = opts.method || "GET"; const body = opts.body ? JSON.parse(opts.body) : undefined;
    db.calls.push({ m, path: u.pathname });
    const table = u.pathname.replace("/rest/v1/", ""); const rows = db[table];
    if (!rows) return okJ({}, 404);
    if (m === "GET") { const off = Number(u.searchParams.get("offset") || 0), lim = Number(u.searchParams.get("limit") || 1000); return okJ(JSON.parse(JSON.stringify(rows.slice(off, off + lim)))); }
    if (m === "PATCH") { const id = (u.searchParams.get("id") || "").replace(/^eq\./, ""); const hit = rows.filter((r) => r.id === id); hit.forEach((r) => Object.assign(r, body)); return okJ(hit.map((r) => ({ id: r.id }))); }
    return okJ([], 405);
  };
}
const mkDb = () => ({
  calls: [],
  disputes: [
    // legacy: plaintext name, vault without it (the 2 prod-shaped rows)
    { id: did(1), pii_enc: encryptField(JSON.stringify({ filedByEmail: EMAIL, inspectorName: INSP, propertyAddress: ADDR }), aad(did(1))), filed_by_name: FILER, filed_by_email: null, inspector_name: null, property_address: null },
    // already clean
    { id: did(2), pii_enc: encryptField(JSON.stringify({ filedByEmail: EMAIL, filedByName: FILER }), aad(did(2))), filed_by_name: null, filed_by_email: null, inspector_name: null, property_address: null },
  ],
});

test("backfill: dry run counts only; --confirm moves filed_by_name into the vault (round-trip verified), nulls it, backup stays out of the repo", async () => {
  const orig = global.fetch; const origLog = console.log; const out = [];
  const backup = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bf-")), "backup.enc");
  console.log = (s) => out.push(String(s));
  try {
    const db = mkDb(); install(db);
    const S = await backfill.run({ confirm: false, backup });
    assert.deepStrictEqual([S.mode, S.scanned, S.pending, S.updated], ["dry-run", 2, 1, 0]);
    assert.ok(!db.calls.some((c) => c.m === "PATCH") && !fs.existsSync(backup));
    assert.strictEqual(db.disputes[0].filed_by_name, FILER);

    const S2 = await backfill.run({ confirm: true, backup });
    assert.deepStrictEqual([S2.updated, S2.failed], [1, 0]);
    const d = db.disputes[0];
    assert.strictEqual(d.filed_by_name, null);
    const v = JSON.parse(decryptField(d.pii_enc, aad(d.id)));
    assert.deepStrictEqual(v, { filedByEmail: EMAIL, filedByName: FILER, inspectorName: INSP, propertyAddress: ADDR });
    assert.strictEqual((fs.statSync(backup).mode & 0o777), 0o600);
    assert.ok(!fs.readFileSync(backup, "utf8").includes(FILER), "backup is ciphertext");
    assert.ok(!out.join("").includes(FILER) && !out.join("").includes(EMAIL), "counts only");
    // re-run is a no-op
    const S3 = await backfill.run({ confirm: true, backup }); assert.strictEqual(S3.pending, 0);
  } finally { global.fetch = orig; console.log = origLog; }
});

test("null-legacy-plaintext now nulls disputes.filed_by_name once the vault holds filedByName, and keeps it when the vault does not", async () => {
  const orig = global.fetch;
  try {
    const db = mkDb(); install(db);
    db.disputes.push({ id: did(3), pii_enc: encryptField(JSON.stringify({ filedByName: FILER }), aad(did(3))), filed_by_name: FILER, filed_by_email: null, inspector_name: null, property_address: null });
    db.inspection_reports = [];
    const S = await nullScript.run({ execute: true }, { log: () => {} });
    assert.strictEqual(S.disputes_columns.filed_by_name, 1);
    assert.strictEqual(db.disputes.find((x) => x.id === did(3)).filed_by_name, null);
    assert.strictEqual(db.disputes.find((x) => x.id === did(1)).filed_by_name, FILER, "vault lacks filedByName: kept (fail closed)");
  } finally { global.fetch = orig; }
});

function readBackup(file) {
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  return lines.flatMap((l) => JSON.parse(decryptField(JSON.parse(l).blob, "legacy-disputes-pii-backup:v1")));
}
const withBackfill = async (db, confirm) => {
  const orig = global.fetch; const origLog = console.log; const out = [];
  const backup = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bf-")), "backup.enc");
  console.log = (s) => out.push(String(s)); install(db);
  try { const S = await backfill.run({ confirm, backup }); return { S, backup, out }; } finally { global.fetch = orig; console.log = origLog; }
};

test("backfill: a row whose existing pii_enc is unreadable is skipped (not overwritten with plaintext-only) and counted", async () => {
  const db = mkDb();
  const bad = { v: 1, ct: "AA", iv: "AA", tag: "AA", wdek: "AA", wiv: "AA", wtag: "AA" };
  const wrongAad = encryptField(JSON.stringify({ filedByEmail: "other.test@example.test" }), aad(did(9))); // valid ciphertext, wrong row
  db.disputes.push({ id: did(3), pii_enc: bad, filed_by_name: "Garbled Vault", filed_by_email: null, inspector_name: null, property_address: null });
  db.disputes.push({ id: did(4), pii_enc: wrongAad, filed_by_name: null, filed_by_email: "x.test@example.test", inspector_name: INSP, property_address: null });
  const snap = JSON.stringify([db.disputes[2], db.disputes[3]]);
  const dry = await withBackfill(db, false);
  assert.deepStrictEqual([dry.S.pending, dry.S.skipped_unreadable_vault], [1, 2]);
  assert.ok(!db.calls.some((c) => c.m === "PATCH"));
  const { S, backup, out } = await withBackfill(db, true);
  assert.deepStrictEqual([S.updated, S.failed, S.skipped_unreadable_vault], [1, 0, 2]);
  assert.strictEqual(JSON.stringify([db.disputes[2], db.disputes[3]]), snap, "unreadable vaults and their plaintext are left exactly as they were");
  assert.deepStrictEqual(readBackup(backup).map((x) => x.id), [did(1)], "skipped rows are not in the backup");
  assert.ok(!out.join("").includes("Garbled"));
});

test("backfill: the encrypted backup keeps the old ciphertext, and other vault keys survive the rewrite", async () => {
  const db = mkDb();
  const old = encryptField(JSON.stringify({ filedByEmail: EMAIL, extraKey: "keep-me" }), aad(did(5)));
  db.disputes.push({ id: did(5), pii_enc: old, filed_by_name: FILER, filed_by_email: null, inspector_name: INSP, property_address: null });
  const { S, backup } = await withBackfill(db, true);
  assert.deepStrictEqual([S.updated, S.failed], [2, 0]);
  const snap = readBackup(backup);
  const s5 = snap.find((x) => x.id === did(5)); const s1 = snap.find((x) => x.id === did(1));
  assert.deepStrictEqual(s5.old_pii_enc, old, "old ciphertext preserved");
  assert.strictEqual(JSON.parse(decryptField(s5.old_pii_enc, aad(did(5)))).extraKey, "keep-me", "and it still decrypts");
  assert.ok(s1.old_pii_enc && s1.old_pii_enc.ct);
  const v5 = JSON.parse(decryptField(db.disputes.find((d) => d.id === did(5)).pii_enc, aad(did(5))));
  assert.strictEqual(v5.extraKey, "keep-me"); assert.strictEqual(v5.filedByName, FILER); assert.strictEqual(v5.inspectorName, INSP);
});

test("backfill: a row with no vault yet is still backfilled (old_pii_enc is null in the backup)", async () => {
  const db = mkDb();
  db.disputes.push({ id: did(6), pii_enc: null, filed_by_name: FILER, filed_by_email: EMAIL, inspector_name: null, property_address: null });
  const { S, backup } = await withBackfill(db, true);
  assert.strictEqual(S.updated, 2); assert.strictEqual(S.skipped_unreadable_vault, 0);
  assert.strictEqual(readBackup(backup).find((x) => x.id === did(6)).old_pii_enc, null);
});
