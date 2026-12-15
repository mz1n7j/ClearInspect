// /api/unsubscribe — public, no auth. CAN-SPAM opt-out for outreach email.
//  GET  ?t=<token>  -> minimal confirmation page with a button. GET NEVER suppresses (link scanners prefetch GETs).
//  POST ?t=<token>  -> suppresses. Body "List-Unsubscribe=One-Click" (RFC 8058) is the mail-client one-click; the page button is the same POST.
// Tokens never expire (CAN-SPAM: link must keep working). The address is never in the URL or in logs; only its blind index is stored.
// No rate-limit helper exists in this codebase; every write needs a valid HMAC token, so unauthenticated callers cannot write.
const { noStore } = require("../server/http");
const { safeLog } = require("../server/privacy/log");
const { verifyToken, addSuppression } = require("../server/unsubscribe");

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function page(title, inner) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>
<style>body{font-family:Arial,Helvetica,sans-serif;background:#f6f6f4;color:#1a1a1a;margin:0}main{max-width:480px;margin:12vh auto;background:#fff;padding:32px;border-radius:10px;border:1px solid #e3e3df}h1{font-size:20px;margin:0 0 12px}p{font-size:15px;line-height:1.6;color:#333}button{background:#C8A84B;color:#0e0e0e;border:0;border-radius:8px;font-size:15px;font-weight:700;padding:12px 24px;cursor:pointer}</style></head>
<body><main><h1>${esc(title)}</h1>${inner}</main></body></html>`;
}
const INVALID = page("Link not recognized", "<p>This unsubscribe link isn't valid. If you'd like to stop receiving emails from InspectorTrust, reply to any message from us and we'll remove you.</p>");
const FAILED = page("Something went wrong", "<p>We couldn't process your request. Please try again in a few minutes, or reply to any email from us and we'll remove you.</p>");

function isOneClick(body) {
  if (body == null) return false;
  if (Buffer.isBuffer(body)) body = body.toString("utf8");
  if (typeof body === "string") return /(^|&)List-Unsubscribe=One-Click(&|$)/i.test(body.trim());
  if (typeof body === "object") return String(body["List-Unsubscribe"] || "").toLowerCase() === "one-click";
  return false;
}

function send(res, code, html, type = "text/html; charset=utf-8") {
  noStore(res);
  res.setHeader("Content-Type", type);
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  return res.status(code).send(html);
}

module.exports = async function handler(req, res) {
  noStore(res);
  const method = req.method;
  if (method !== "GET" && method !== "POST" && method !== "HEAD") { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ error: "Method not allowed" }); }
  const SB = process.env.SUPABASE_URL, SK = process.env.SUPABASE_SERVICE_KEY;

  const t = req.query && typeof req.query.t === "string" ? req.query.t : (() => { try { return new URL(req.url || "", "http://x").searchParams.get("t") || ""; } catch (_) { return ""; } })();

  let claims;
  try { claims = verifyToken(t); }
  catch (_) { safeLog("error", "unsubscribe key not configured", { route: "unsubscribe", code: "KEY_MISSING" }); return send(res, 500, FAILED); }
  if (!claims) return send(res, 400, INVALID);

  if (method === "HEAD") return send(res, 200, "");
  if (method === "GET") {
    return send(res, 200, page("Unsubscribe from InspectorTrust emails",
      `<p>Confirm below to stop receiving outreach emails from InspectorTrust at the address this link was sent to.</p><form method="POST" action="/api/unsubscribe?t=${esc(t)}"><button type="submit">Unsubscribe</button></form>`));
  }

  // POST
  if (!SB || !SK) return send(res, 500, FAILED);
  const oneClick = isOneClick(req.body);
  try { await addSuppression(SB, SK, claims.bidx, oneClick ? "one_click" : "link"); }
  catch (_) { safeLog("error", "unsubscribe write failed", { route: "unsubscribe", code: "WRITE_FAILED" }); return send(res, 500, FAILED); }
  safeLog("info", "unsubscribe recorded", { route: "unsubscribe", action: oneClick ? "one_click" : "link" });
  if (oneClick) return send(res, 200, "OK", "text/plain; charset=utf-8");
  return send(res, 200, page("You're unsubscribed", "<p>You won't receive any more outreach emails from InspectorTrust. This takes effect immediately.</p>"));
};
