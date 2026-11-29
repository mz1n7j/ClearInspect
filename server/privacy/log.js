// Log scrubber: use instead of console.*. Never log request bodies, upstream response bodies, emails, tokens or report text.
const { redact } = require("./redact");
const SAFE_KEYS = new Set(["route", "action", "status", "code", "requestId", "userId", "reportPublicId", "durationMs", "eventType"]);
function safeLog(level, msg, fields = {}) {
  const out = { level, msg: redact(String(msg)).slice(0, 200), at: new Date().toISOString() };
  for (const [k, v] of Object.entries(fields)) if (SAFE_KEYS.has(k) && (typeof v === "string" || typeof v === "number")) out[k] = typeof v === "string" ? redact(v).slice(0, 80) : v;
  (level === "error" ? console.error : console.log)(JSON.stringify(out));
}
// Errors to clients: generic message + requestId only (no `details`, no upstream text, no err.message).
const publicError = (code, requestId) => ({ error: code, requestId });
module.exports = { safeLog, publicError };
