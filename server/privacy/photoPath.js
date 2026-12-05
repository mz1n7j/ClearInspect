// Storage-object path helpers. Used to decide whether a photo is referenced, orphaned, or
// allowed to be attached. Never logs or returns the raw path to a client error message.
function decodePath(p) {
  let cur = String(p || "");
  for (let i = 0; i < 3; i++) {
    let next = cur;
    try { next = decodeURIComponent(cur.replace(/\+/g, "%20")); } catch (_) { break; }
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

// Canonical object key inside a bucket: no leading slash, no bucket prefix, URL-decoded.
// Returns "" if the path is empty or contains a ".." segment (rejected, never treated as a reference).
function normalizeStoragePath(path, bucket = "") {
  let p = decodePath(String(path == null ? "" : path).trim());
  if (!p) return "";
  const m = p.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/([^?]+)/);
  if (m) p = m[1] === bucket ? decodePath(m[2]) : "";
  p = p.replace(/^\/+/, "");
  if (bucket && (p === bucket || p.startsWith(bucket + "/"))) p = p.slice(bucket.length).replace(/^\/+/, "");
  if (!p || p.split("/").some((s) => s === ".." || s === "")) return "";
  return p;
}

function pathPrefix(path, bucket) {
  const n = normalizeStoragePath(path, bucket);
  return n ? n.split("/")[0] : "";
}

// True when the object key is under the caller's user id, or (once a report exists) under the
// report's internal or public id. Used by upload_photo and analyze attach (P10).
function isAllowedPhotoPath(path, { userId, reportId, publicId, bucket } = {}) {
  const n = normalizeStoragePath(path, bucket);
  if (!n || n.indexOf("/") < 1) return false;
  const prefixes = [userId, reportId, publicId].filter(Boolean).map((id) => String(id) + "/");
  return prefixes.some((pre) => n.startsWith(pre));
}

// Zone-less timestamps (no Z / no offset) are UTC (R5b). Date-only values are midnight UTC.
function parseUtc(s) {
  const t = String(s == null ? "" : s).trim();
  if (!t) return NaN;
  if (/[zZ]$/.test(t) || /[+-]\d{2}:\d{2}$/.test(t) || /[+-]\d{4}$/.test(t)) return Date.parse(t);
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return Date.parse(t + "T00:00:00.000Z");
  const m = t.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/);
  if (m) return Date.parse(`${m[1]}T${m[2]}${m[2].length === 5 ? ":00" : ""}Z`);
  return Date.parse(t);
}

module.exports = { decodePath, normalizeStoragePath, pathPrefix, isAllowedPhotoPath, parseUtc };
