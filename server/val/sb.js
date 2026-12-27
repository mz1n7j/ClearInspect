// Minimal service-role PostgREST + Storage client for VAL. Never logs bodies, paths or values.
const { safeLog } = require("../privacy/log");
const { encPath } = require("../privacy/photoStore");

function client({ SB, SK }) {
  const H = (extra) => ({ apikey: SK, Authorization: `Bearer ${SK}`, ...extra });
  const ok = () => !!(SB && SK);
  const fail = (op, status) => { safeLog("error", "val db op failed", { route: "/api/val", code: `DB_${op}`, status }); };
  return {
    async get(path) {
      if (!ok()) return null;
      try { const r = await fetch(`${SB}/rest/v1/${path}`, { headers: H() }); if (!r.ok) { fail("GET", r.status); return null; } const d = await r.json(); return Array.isArray(d) ? d : null; }
      catch (_) { fail("GET"); return null; }
    },
    async insert(table, row) {
      if (!ok()) return null;
      try {
        const r = await fetch(`${SB}/rest/v1/${table}`, { method: "POST", headers: H({ "Content-Type": "application/json", Prefer: "return=representation" }), body: JSON.stringify(row) });
        if (!r.ok) { fail("INSERT", r.status); return null; }
        const d = await r.json(); return Array.isArray(d) ? d[0] || null : d;
      } catch (_) { fail("INSERT"); return null; }
    },
    async insertMinimal(table, row) {
      if (!ok()) return false;
      try { const r = await fetch(`${SB}/rest/v1/${table}`, { method: "POST", headers: H({ "Content-Type": "application/json", Prefer: "return=minimal" }), body: JSON.stringify(row) }); return r.ok; }
      catch (_) { return false; }
    },
    // Returns the updated rows ([] when the filter matched nothing), or null on error.
    async patch(path, row) {
      if (!ok()) return null;
      try {
        const r = await fetch(`${SB}/rest/v1/${path}`, { method: "PATCH", headers: H({ "Content-Type": "application/json", Prefer: "return=representation" }), body: JSON.stringify(row) });
        if (!r.ok) { fail("PATCH", r.status); return null; }
        const d = await r.json(); return Array.isArray(d) ? d : [];
      } catch (_) { fail("PATCH"); return null; }
    },
    storage: {
      // Signed upload URL (Supabase: POST /object/upload/sign/{bucket}/{path}). x-upsert false => one object only.
      // The returned URL already includes the token in the query string, so the browser PUT only needs
      // Content-Type and x-upsert (never Authorization).
      async signUpload(bucket, path) {
        if (!ok()) return null;
        try {
          const r = await fetch(`${SB}/storage/v1/object/upload/sign/${encPath(bucket, path)}`, { method: "POST", headers: H({ "Content-Type": "application/json", "x-upsert": "false" }), body: "{}" });
          if (!r.ok) return null;
          return buildSignedUploadUrl(SB, await r.json());
        } catch (_) { return null; }
      },
      async get(bucket, path) {
        if (!ok()) return null;
        try { const r = await fetch(`${SB}/storage/v1/object/authenticated/${encPath(bucket, path)}`, { headers: H() }); if (!r.ok) return null; return Buffer.from(await r.arrayBuffer()); }
        catch (_) { return null; }
      },
      async put(bucket, path, bytes, contentType = "application/octet-stream") {
        if (!ok()) return false;
        try { const r = await fetch(`${SB}/storage/v1/object/${encPath(bucket, path)}`, { method: "POST", headers: H({ "Content-Type": contentType, "x-upsert": "false" }), body: bytes }); return r.ok; }
        catch (_) { return false; }
      },
      async remove(bucket, paths) {
        if (!ok() || !paths.length) return false;
        try { const r = await fetch(`${SB}/storage/v1/object/${encodeURIComponent(bucket)}`, { method: "DELETE", headers: H({ "Content-Type": "application/json" }), body: JSON.stringify({ prefixes: paths }) }); return r.ok; }
        catch (_) { return false; }
      },
    },
  };
}

const q = (v) => encodeURIComponent(String(v));

// Assemble a PUT URL that already carries the token as a query param. Accepts the usual
// Supabase shapes (relative /object/..., /storage/v1/..., or an absolute URL, plus a
// separate `token` field). Returns null when the token is missing — the client will not
// send Authorization.
function buildSignedUploadUrl(SB, d) {
  if (!SB || !d || typeof d !== "object") return null;
  const rel = d.url || d.signedURL || d.signedUrl;
  if (!rel || typeof rel !== "string") return null;
  let url;
  try {
    if (/^https?:\/\//i.test(rel)) url = new URL(rel);
    else {
      const pathPart = rel.startsWith("/") ? rel : `/${rel}`;
      url = new URL(pathPart.startsWith("/storage/v1/") ? `${SB}${pathPart}` : `${SB}/storage/v1${pathPart}`);
    }
  } catch (_) { return null; }
  const token = typeof d.token === "string" ? d.token : "";
  if (token && !url.searchParams.get("token")) url.searchParams.set("token", token);
  if (!url.searchParams.get("token")) return null;
  return url.toString();
}

module.exports = { client, q, buildSignedUploadUrl };
