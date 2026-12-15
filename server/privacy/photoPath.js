// Storage-object path helpers. Two deliberately different modes:
//
//  * LENIENT (normalizeStoragePath / referenceKeys): used to decide whether an object is REFERENCED. It resolves
//    leading slashes, the bucket prefix, URL encoding, backslashes, "./" and "../" segments, and ?query / #fragment,
//    and returns every plausible variant so a referenced photo is never mistaken for an orphan (over-matching is safe).
//  * STRICT (strictPhotoKey / allowedPhotoKey / isAllowedPhotoPath): used to decide whether a client may ATTACH a
//    path (P10). Anything odd is rejected: "./" or "../" segments, backslashes, "?", "#", control characters, empty
//    segments, characters outside [A-Za-z0-9._-/], over-encoding, or a length over MAX_PHOTO_PATH_LEN.
//
// Never logs or returns the raw path in an error message.

const MAX_PHOTO_PATH_LEN = 256;
const MAX_PHOTO_PATHS = 100;

function decodeOnce(s, plusAsSpace) {
  try { return decodeURIComponent(plusAsSpace ? s.replace(/\+/g, "%20") : s); } catch (_) { return s; }
}

function decodePath(p, { plusAsSpace = false, rounds = 3 } = {}) {
  let cur = String(p == null ? "" : p);
  for (let i = 0; i < rounds; i++) {
    const next = decodeOnce(cur, plusAsSpace);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

function stripBucket(p, bucket) {
  if (!bucket) return p;
  let out = p;
  for (let i = 0; i < 3; i++) {
    if (out === bucket) return "";
    if (out.startsWith(bucket + "/")) out = out.slice(bucket.length + 1).replace(/^\/+/, ""); else break;
  }
  return out;
}

function lenientKey(raw, bucket, { plusAsSpace = false, keepQuery = false } = {}) {
  let p = decodePath(String(raw == null ? "" : raw).trim(), { plusAsSpace, rounds: 5 }).replace(/[\u0000-\u001f\u007f]/g, "").replace(/\\/g, "/");
  const m = p.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/);
  if (m) {
    if (bucket && m[1] !== bucket) return "";
    p = decodePath(m[2], { plusAsSpace, rounds: 5 }).replace(/\\/g, "/");
  }
  if (!keepQuery) p = p.replace(/[?#].*$/, "");
  const stack = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { stack.pop(); continue; }
    stack.push(seg);
  }
  return stripBucket(stack.join("/"), bucket);
}

// Canonical object key for comparison (leading slashes, bucket prefix, URL encoding, backslashes, ./ ../, ?/# removed).
function normalizeStoragePath(path, bucket = "") { return lenientKey(path, bucket); }

// All keys under which this path might be stored or referenced.
function referenceKeys(path, bucket = "") {
  const raw = String(path == null ? "" : path).trim();
  const keys = new Set();
  for (const plusAsSpace of [false, true]) for (const keepQuery of [false, true]) {
    const k = lenientKey(raw, bucket, { plusAsSpace, keepQuery });
    if (k) keys.add(k);
  }
  const bare = stripBucket(raw.replace(/^\/+/, ""), bucket);
  if (bare) keys.add(bare);
  return keys;
}

function pathPrefix(path, bucket) {
  const n = normalizeStoragePath(path, bucket);
  return n ? n.split("/")[0] : "";
}

// Strict canonical key, or "" if the path is not acceptable for attaching.
function strictPhotoKey(raw, bucket = "") {
  if (typeof raw !== "string" || !raw.length || raw.length > MAX_PHOTO_PATH_LEN) return "";
  let p = decodePath(raw.trim(), { rounds: 3 });
  if (/%[0-9a-fA-F]{2}/.test(p)) return ""; // still encoded after 3 rounds: over-encoded, refuse
  if (p.length > MAX_PHOTO_PATH_LEN || /[\\?#\u0000-\u001f\u007f]/.test(p)) return "";
  p = stripBucket(p.replace(/^\/+/, ""), bucket);
  if (!p || !/^[A-Za-z0-9._\-/]+$/.test(p)) return "";
  if (p.split("/").some((s) => s === "" || s === "." || s === "..")) return "";
  return p;
}

// Canonical key if the path is under the caller's user id, or (once a report exists) under the report's internal or
// public id; otherwise "". Used by upload_photo and analyze attach (P10).
function allowedPhotoKey(path, { userId, reportId, publicId, bucket } = {}) {
  const n = strictPhotoKey(path, bucket);
  if (!n || n.indexOf("/") < 1) return "";
  const prefixes = [userId, reportId, publicId].filter(Boolean).map((id) => String(id) + "/");
  return prefixes.some((pre) => n.startsWith(pre)) ? n : "";
}
function isAllowedPhotoPath(path, ctx = {}) { return !!allowedPhotoKey(path, ctx); }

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

module.exports = { MAX_PHOTO_PATH_LEN, MAX_PHOTO_PATHS, decodePath, normalizeStoragePath, referenceKeys, pathPrefix, strictPhotoKey, allowedPhotoKey, isAllowedPhotoPath, parseUtc };
