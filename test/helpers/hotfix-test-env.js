// Test-only defaults for hotfix/at-rest-limits-and-email-confirm-v2 (loaded via node --require).
// 1. Rate limiter + AI spend ledger use the in-memory backend (the Postgres tables come from migration 0006).
// 2. A positive daily AI spend cap, which the hotfix requires before AI_ANALYSIS_ENABLED takes effect.
// 3. Mock Supabase auth responses that do not mention email_confirmed_at describe a CONFIRMED account, which is
//    what every pre-hotfix fixture assumed. A mock that sets email_confirmed_at (including null) is left as is,
//    so tests for unconfirmed accounts still exercise the EMAIL_UNCONFIRMED checks.
const crypto = require("crypto");
if (!process.env.RATE_LIMIT_BACKEND) process.env.RATE_LIMIT_BACKEND = "memory";
if (!process.env.AI_DAILY_SPEND_CAP_USD) process.env.AI_DAILY_SPEND_CAP_USD = "1000";

const CONFIRMED_AT = "2026-01-01T00:00:00Z";
function fillUser(u) {
  if (u && typeof u === "object" && typeof u.id === "string" && !("email_confirmed_at" in u)) u.email_confirmed_at = CONFIRMED_AT;
  return u;
}
const realFetch = global.fetch;
global.fetch = async function (...args) {
  const res = await realFetch.apply(this, args);
  try {
    const u = String(args[0] && args[0].url ? args[0].url : args[0]);
    if (!res || !res.ok || typeof res.json !== "function") return res;
    if (u.includes("/auth/v1/user")) {
      const orig = res.json.bind(res);
      res.json = async () => fillUser(await orig());
    } else if (u.includes("/auth/v1/token")) {
      const orig = res.json.bind(res);
      res.json = async () => { const j = await orig(); if (j && typeof j === "object") fillUser(j.user); return j; };
    }
  } catch (_) { /* leave response untouched */ }
  return res;
};
void crypto;
