#!/usr/bin/env node
// Backfill disputes.inspector_name, disputes.property_address, disputes.filed_by_email and disputes.filed_by_name
// into pii_enc, then null the plaintext. Run ONLY after the matching code is merged and deployed (api/disputes.js
// hydrates filed_by_name from the vault), so production staff reads do not regress to empty fields.
//
// Usage:
//   node scripts/backfill-disputes-pii.js            # dry-run (counts only; no writes, no values printed)
//   node scripts/backfill-disputes-pii.js --confirm  # write: backup, encrypt, decrypt round-trip, then null plaintext
//
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_KEY, PII_KEK_B64 (or /workspace/secure-keys/vercel-prod-keys.env).
// Never prints PII or ciphertext contents. Encrypted backup is appended under /workspace/secure-keys (mode 600).

const fs = require("fs");
const path = require("path");
const { encryptField, decryptField } = require("../server/privacy/crypto");

const DEFAULT_BACKUP = "/workspace/secure-keys/legacy-disputes-pii-backup.enc";
const AAD_BACKUP = "legacy-disputes-pii-backup:v1";
const piiAad = (id) => "disputes:" + id + ":pii";
const COLS = "id,inspector_name,property_address,filed_by_email,filed_by_name,pii_enc";

function loadKeys() {
  const envFile = "/workspace/secure-keys/vercel-prod-keys.env";
  if (fs.existsSync(envFile) && !process.env.PII_KEK_B64) {
    for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  }
  encryptField("probe", "probe"); // fail closed if PII_KEK_B64 is missing
}

async function sb(method, pathAndQuery, body) {
  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  if (!SB || !SK) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_KEY not configured");
  const r = await fetch(SB + "/rest/v1/" + pathAndQuery, {
    method,
    headers: {
      apikey: SK, Authorization: "Bearer " + SK, "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error("supabase " + method + " " + r.status);
  return text ? JSON.parse(text) : [];
}

// An existing pii_enc that cannot be decrypted (wrong key, tampered, bad AAD) is NOT treated as empty: rewriting the vault
// from plaintext alone would destroy whatever it holds. Callers skip such rows.
function readVault(row) {
  if (row.pii_enc == null || row.pii_enc === "") return { ok: true, vault: {} };
  try {
    const enc = typeof row.pii_enc === "string" ? JSON.parse(row.pii_enc) : row.pii_enc;
    const v = JSON.parse(decryptField(enc, piiAad(row.id)));
    return v && typeof v === "object" && !Array.isArray(v) ? { ok: true, vault: v } : { ok: false, vault: {} };
  } catch (_) { return { ok: false, vault: {} }; }
}

function mergeIdentity(row) {
  const vault = readVault(row).vault;
  return {
    ...vault, // keep any other vault keys; only the four identity fields are (re)derived below
    filedByEmail: vault.filedByEmail || row.filed_by_email || null,
    filedByName: vault.filedByName || row.filed_by_name || null,
    inspectorName: vault.inspectorName || row.inspector_name || null,
    propertyAddress: vault.propertyAddress || row.property_address || null,
  };
}

function needsBackfill(row) {
  return !!(row.inspector_name || row.property_address || row.filed_by_email || row.filed_by_name);
}

async function run({ confirm = false, backup = DEFAULT_BACKUP } = {}) {
  loadKeys();
  const rows = await sb("GET", "disputes?select=" + COLS);
  const candidates = (Array.isArray(rows) ? rows : []).filter(needsBackfill);
  const pending = candidates.filter((r) => readVault(r).ok);
  const summary = { mode: confirm ? "write" : "dry-run", scanned: Array.isArray(rows) ? rows.length : 0, pending: pending.length, skipped_unreadable_vault: candidates.length - pending.length, updated: 0, failed: 0 };
  if (!confirm) { console.log(JSON.stringify(summary)); return summary; }

  // Encrypted backup of the original plaintext+existing vault, appended as a JSON array envelope.
  const snapshot = pending.map((row) => ({
    id: row.id,
    old_pii_enc: row.pii_enc == null ? null : row.pii_enc, // previous ciphertext, kept so the old vault can be restored
    identity: mergeIdentity(row),
    had_plaintext: { inspector_name: !!row.inspector_name, property_address: !!row.property_address, filed_by_email: !!row.filed_by_email, filed_by_name: !!row.filed_by_name },
  }));
  const blob = encryptField(JSON.stringify(snapshot), AAD_BACKUP);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  const prev = fs.existsSync(backup) ? fs.readFileSync(backup, "utf8") : "";
  fs.writeFileSync(backup, (prev ? prev + "\n" : "") + JSON.stringify({ v: 1, at: new Date().toISOString(), blob }), { mode: 0o600 });
  fs.chmodSync(backup, 0o600);

  for (const row of pending) {
    try {
      const identity = mergeIdentity(row);
      const pii_enc = encryptField(JSON.stringify(identity), piiAad(row.id));
      const check = JSON.parse(decryptField(pii_enc, piiAad(row.id)));
      if (check.inspectorName !== identity.inspectorName || check.propertyAddress !== identity.propertyAddress ||
          check.filedByEmail !== identity.filedByEmail || check.filedByName !== identity.filedByName) {
        throw new Error("round-trip mismatch");
      }
      const patched = await sb("PATCH", "disputes?id=eq." + encodeURIComponent(row.id), {
        pii_enc, inspector_name: null, property_address: null, filed_by_email: null, filed_by_name: null,
      });
      if (!patched || (Array.isArray(patched) && !patched.length)) throw new Error("patch matched 0");
      summary.updated += 1;
    } catch (_) {
      summary.failed += 1;
    }
  }
  console.log(JSON.stringify(summary));
  return summary;
}

module.exports = { run, mergeIdentity, needsBackfill, readVault };
if (require.main === module) {
  run({ confirm: process.argv.includes("--confirm") })
    .then((s) => { if (s.failed) process.exitCode = 4; })
    .catch((e) => { console.error(JSON.stringify({ error: "BACKFILL_FAILED", code: e && e.code || "ERROR" })); process.exit(1); });
}
