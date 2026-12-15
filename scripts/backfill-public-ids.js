#!/usr/bin/env node
// Backfill inspection_reports.public_id = HMAC publicId("rpt", id) for rows created before migration 0003.
// Usage: node scripts/backfill-public-ids.js            (dry run: prints counts only)
//        node scripts/backfill-public-ids.js --confirm  (writes)
// Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, PUBLIC_ID_HMAC_KEY_B64. Prints counts only (no ids, no PII).
const { publicId } = require("../server/privacy/crypto");
(async () => {
  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) { console.error("SUPABASE_URL / SUPABASE_SERVICE_KEY required"); process.exit(1); }
  publicId("rpt", "probe"); // throws if the key is missing (fail closed)
  const confirm = process.argv.includes("--confirm");
  const H = { apikey: SK, Authorization: `Bearer ${SK}`, "Content-Type": "application/json" };
  let done = 0, failed = 0, seen = 0;
  for (;;) {
    const r = await fetch(`${SB}/rest/v1/inspection_reports?public_id=is.null&select=id&limit=500`, { headers: H });
    if (!r.ok) { console.error("read failed", r.status); process.exit(1); }
    const rows = await r.json();
    seen += rows.length;
    if (!confirm || !rows.length) break;
    for (const row of rows) {
      const p = await fetch(`${SB}/rest/v1/inspection_reports?id=eq.${encodeURIComponent(row.id)}&public_id=is.null`, { method: "PATCH", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify({ public_id: publicId("rpt", row.id) }) });
      if (p.ok) done++; else failed++;
    }
    if (rows.length < 500 || failed) break;
  }
  console.log(JSON.stringify({ mode: confirm ? "write" : "dry-run", rows_without_public_id: seen, updated: done, failed }));
})();
