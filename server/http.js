// Shared HTTP helpers: CORS allowlist + generic errors (contract §0.3, §0.6).
const crypto = require("crypto");

// Production origins. Preview/dev origins come from CORS_ALLOWED_ORIGINS (comma-separated, exact match).
const DEFAULT_ORIGINS = ["https://www.inspectortrust.com", "https://inspectortrust.com"];
function allowedOrigins() {
  const extra = String(process.env.CORS_ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return new Set([...DEFAULT_ORIGINS, ...extra]);
}

// Sets CORS headers only for allowlisted origins (never "*"). Returns true when the request was fully handled
// (preflight or disallowed-origin preflight), so callers do `if (cors(req, res)) return;`.
// Authenticated /api responses must not be cached by browsers or shared caches.
function noStore(res) {
  if (res && typeof res.setHeader === "function") res.setHeader("Cache-Control", "no-store");
  return res;
}

function cors(req, res, { methods = "POST, OPTIONS" } = {}) {
  const origin = (req.headers && (req.headers.origin || req.headers.Origin)) || "";
  const ok = origin && allowedOrigins().has(origin);
  if (ok) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", methods);
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  }
  if (req.method === "OPTIONS") { res.status(ok ? 204 : 403).end(); return true; }
  return false;
}

const newRequestId = () => crypto.randomUUID();
// Generic error body: code + requestId only. Never details, upstream text, err.message or stacks.
function sendError(res, status, code, requestId = newRequestId()) {
  noStore(res);
  return res.status(status).json({ error: code, requestId });
}

module.exports = { cors, allowedOrigins, sendError, newRequestId, noStore, DEFAULT_ORIGINS };
