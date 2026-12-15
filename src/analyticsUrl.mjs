// Privacy-safe URL handling for Vercel Web Analytics (Privacy Policy section 9).
// Only origin + pathname is ever reported: the query string and hash are dropped entirely
// (share tokens, recovery tokens, ?view= params, emails), and any path segment that looks like a
// token, an email, or a report id is replaced with ":id". Unparseable URLs are not sent at all.

const REDACTED = ":id";

export function isSensitiveSegment(segment) {
  if (!segment) return false;
  let s = segment;
  try { s = decodeURIComponent(segment); } catch { /* keep raw */ }
  if (/[@%\s]/.test(s)) return true;                         // emails, odd encodings, whitespace
  if (/^rpt[_-]/i.test(s)) return true;                       // report ids
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return true; // uuid
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(s) && s.length >= 20) return true; // jwt-like
  if (/^[0-9a-f]{16,}$/i.test(s)) return true;                // long hex
  if (/^[A-Za-z0-9_-]{24,}$/.test(s)) return true;           // long opaque token
  if (/^[0-9]{6,}$/.test(s)) return true;                    // long numeric ids
  if (/^[A-Za-z0-9_-]{12,}$/.test(s) && /[0-9]/.test(s) && /[A-Za-z]/.test(s)) return true; // mixed token-ish
  return false;
}

export function sanitizeAnalyticsUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const path = u.pathname.split("/").map((seg) => (isSensitiveSegment(seg) ? REDACTED : seg)).join("/");
  return u.origin + path;
}

// Vercel Analytics beforeSend: return the event with a sanitized url, or null to drop it.
export function analyticsBeforeSend(event) {
  if (!event || typeof event !== "object") return null;
  const url = sanitizeAnalyticsUrl(event.url);
  if (!url) return null;
  return { ...event, url };
}
