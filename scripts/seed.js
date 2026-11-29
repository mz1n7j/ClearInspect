#!/usr/bin/env node
// Seed SYNTHETIC dev data into a Supabase project (legacy tables used by the current app).
//   node scripts/seed.js --dry-run
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node scripts/seed.js --confirm-dev [--reset]
// Safety: refuses to run without --confirm-dev; refuses non-local URLs unless SEED_ALLOW_REMOTE=1 (use a DEV project only);
// never prints keys or passwords; test passwords come from SEED_TEST_PASSWORD or are random and written to .seed-credentials.json (gitignored).
const fs = require("fs"), crypto = require("crypto"), path = require("path");
const { users, inspectors, reports } = require("../db/seed/fixtures");
const args = new Set(process.argv.slice(2));

if (args.has("--dry-run")) {
  console.log(JSON.stringify({ users: users.map((u) => ({ email: u.email, role: u.role })), inspectors: inspectors.length, reports: reports.length }, null, 2));
  process.exit(0);
}
const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
if (!args.has("--confirm-dev")) { console.error("Refusing: pass --confirm-dev (dev projects only)."); process.exit(2); }
if (!SB || !SK) { console.error("SUPABASE_URL and SUPABASE_SERVICE_KEY required."); process.exit(2); }
const host = new URL(SB).hostname;
if (!/^(localhost|127\.0\.0\.1|host\.docker\.internal)$/.test(host) && process.env.SEED_ALLOW_REMOTE !== "1") {
  console.error(`Refusing remote host ${host}. Set SEED_ALLOW_REMOTE=1 only for a dedicated DEV project, never production.`); process.exit(2);
}
const H = { apikey: SK, Authorization: `Bearer ${SK}`, "Content-Type": "application/json" };
const rest = (p, o = {}) => fetch(`${SB}/rest/v1/${p}`, { ...o, headers: { ...H, Prefer: "return=representation", ...(o.headers || {}) } });

async function reset() {
  await rest("inspection_reports?license_no=like.SEED-*", { method: "DELETE" });
  await rest("inspector_profiles?license_no=like.SEED-*", { method: "DELETE" });
  for (const u of users) {
    const r = await rest(`profiles?email=eq.${encodeURIComponent(u.email)}&select=id`); const rows = r.ok ? await r.json() : [];
    for (const row of rows) { await fetch(`${SB}/auth/v1/admin/users/${row.id}`, { method: "DELETE", headers: H }); await rest(`profiles?id=eq.${row.id}`, { method: "DELETE" }); }
  }
}
(async () => {
  if (args.has("--reset")) await reset();
  const password = process.env.SEED_TEST_PASSWORD || crypto.randomBytes(15).toString("base64url") + "aA1!";
  const created = [];
  for (const u of users) {
    const ar = await fetch(`${SB}/auth/v1/admin/users`, { method: "POST", headers: H, body: JSON.stringify({ email: u.email, password, email_confirm: true, user_metadata: { name: u.name, role: u.role } }) });
    const a = await ar.json();
    if (!ar.ok) { console.error(`skip ${u.email}: ${a.msg || a.message || ar.status}`); continue; }
    await rest("profiles", { method: "POST", body: JSON.stringify({ id: a.id, email: u.email, name: u.name, role: u.role, license_number: u.license_number, inspection_count: 0, subscription_status: "active" }) });
    created.push({ email: u.email, role: u.role, id: a.id });
  }
  const submitter = created.find((c) => c.role === "realtor")?.id || null;
  console.log("inspector_profiles", (await rest("inspector_profiles?on_conflict=license_no", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(inspectors) })).status);
  console.log("inspection_reports", (await rest("inspection_reports", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(reports.map((r) => ({ ...r, submitted_by: submitter, created_at: new Date().toISOString() }))) })).status);
  if (created.length) {
    fs.writeFileSync(path.join(__dirname, "..", ".seed-credentials.json"), JSON.stringify({ password, accounts: created.map(({ email, role }) => ({ email, role })) }, null, 2), { mode: 0o600 });
    console.log(`created ${created.length} test accounts; credentials in .seed-credentials.json (gitignored)`);
  }
})().catch((e) => { console.error("seed failed:", e.message); process.exit(1); });
