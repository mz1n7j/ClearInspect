const { noStore } = require("../server/http");
// /api/metrics — engagement metrics.
//   action "ping"  : any signed-in user; accrues active session time (visible-tab heartbeat).
//   action "kpis"  : ADMIN only; returns per-user engagement data for the Insights page.
module.exports = async function handler(req, res) {
  noStore(res);
  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!SB || !SK) return res.status(500).json({ error: "Server is not configured." });

  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "Login required." });
  const { action } = req.body || {};

  // Verify the caller.
  let userId;
  try {
    const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SK, Authorization: `Bearer ${token}` } });
    const ud = await u.json();
    if (!u.ok || !ud?.id) return res.status(401).json({ error: "Session expired. Please sign back in." });
    userId = ud.id;
  } catch (e) { return res.status(401).json({ error: "Could not verify session." }); }

  // ── Heartbeat: accrue active time (delta since last_seen, capped at 2 min so idle/closed gaps don't count) ──
  if (action === "ping") {
    try {
      const pr = await fetch(`${SB}/rest/v1/profiles?id=eq.${userId}&select=active_seconds,last_seen_at`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });
      const p = (await pr.json())[0] || {};
      const now = Date.now();
      const last = p.last_seen_at ? new Date(p.last_seen_at).getTime() : now;
      const delta = Math.min(Math.max(Math.round((now - last) / 1000), 0), 120);
      await fetch(`${SB}/rest/v1/profiles?id=eq.${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", apikey: SK, Authorization: `Bearer ${SK}`, Prefer: "return=minimal" },
        body: JSON.stringify({ active_seconds: (p.active_seconds || 0) + delta, last_seen_at: new Date(now).toISOString() }),
      });
    } catch (e) { console.error("ping error:", e.message); }
    return res.status(200).json({ ok: true });
  }

  // ── KPIs: admin only ──
  if (action === "kpis") {
    let role = null;
    try {
      const r = await fetch(`${SB}/rest/v1/profiles?id=eq.${userId}&select=role`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });
      role = (await r.json())[0]?.role || null;
    } catch (e) { console.error("kpis role error:", e.message); }
    if (role !== "admin") return res.status(403).json({ error: "Admin access required." });

    try {
      const pr = await fetch(`${SB}/rest/v1/profiles?select=id,email,name,role,subscription_status,login_count,session_count,active_seconds,last_login_at,last_seen_at,outreach_sent,outreach_batches`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });
      // A failed profiles query (e.g. PostgREST 400) must be an error, not a silently empty users list.
      if (!pr.ok) { console.error("kpis profiles query failed:", pr.status); return res.status(500).json({ error: "Could not load metrics." }); }
      const profiles = await pr.json();

      // profiles has no created_at column in prod; the signup time lives on auth.users. Read it with the service role
      // (admin-only endpoint) and join by id. Best-effort: if it fails, created_at is null and the list still loads.
      const createdById = {};
      try {
        for (let page = 1; page <= 50; page++) {
          const ar = await fetch(SB + "/auth/v1/admin/users?page=" + page + "&per_page=1000", { headers: { apikey: SK, Authorization: "Bearer " + SK } });
          if (!ar.ok) break;
          const aj = await ar.json();
          const list = Array.isArray(aj && aj.users) ? aj.users : Array.isArray(aj) ? aj : [];
          for (const u of list) if (u && u.id && u.created_at) createdById[u.id] = u.created_at;
          if (list.length < 1000) break;
        }
      } catch (e) { console.error("kpis auth users error:", e.message); }

      // reports uploaded per user
      const repMap = {};
      try {
        const rr = await fetch(`${SB}/rest/v1/inspection_reports?select=submitted_by&limit=10000`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });
        const reps = await rr.json();
        if (Array.isArray(reps)) for (const r of reps) { if (r.submitted_by) repMap[r.submitted_by] = (repMap[r.submitted_by] || 0) + 1; }
      } catch (e) { console.error("kpis reports error:", e.message); }

      const users = (Array.isArray(profiles) ? profiles : []).map(p => ({
        email: p.email, name: p.name, role: p.role, created_at: p.created_at || createdById[p.id] || null, subscription_status: p.subscription_status,
        login_count: p.login_count || 0,
        avg_session_seconds: p.session_count ? Math.round((p.active_seconds || 0) / p.session_count) : 0,
        active_seconds: p.active_seconds || 0,
        last_login_at: p.last_login_at, last_seen_at: p.last_seen_at,
        outreach_sent: p.outreach_sent || 0, outreach_batches: p.outreach_batches || 0,
        reports_count: repMap[p.id] || 0,
      }));
      return res.status(200).json({ users });
    } catch (e) { console.error("kpis error:", e.message); return res.status(500).json({ error: "Could not load metrics." }); }
  }

  return res.status(400).json({ error: "Unknown action." });
};

// KPI aggregates (privacy-safe). Declared at module end; only used at request time.
// action "kpis": main's handler above runs FIRST and decides auth. Its response is returned unchanged,
// including the admin-only per-user `users` list the Insights page reads (admin-only and no-store as on main).
// Only when main's handler answered 200 are aggregate counts added under a new `aggregates` key:
// signups by role per day/week, total users, and reports analyzed. Any non-200 (401/403/...) is returned
// exactly as main produced it, with no aggregates. No field main returns is renamed or removed.
// ping and every other action go straight to main's handler.
const { safeLog } = require("../server/privacy/log");
const kpiInnerMetricsHandler = module.exports;

function readExactCount(res, body) {
  const get = res.headers && typeof res.headers.get === "function"
    ? (k) => res.headers.get(k) || res.headers.get(k.toLowerCase())
    : () => null;
  const cr = get("content-range") || get("Content-Range") || "";
  const m = String(cr).match(/\/(\d+)/);
  if (m) return Number(m[1]);
  return Array.isArray(body) ? body.length : 0;
}

function isoDateUTC(d) {
  return d.toISOString().slice(0, 10);
}

function isoWeekUTC(d) {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const KNOWN_ROLES = new Set(["buyer", "seller", "realtor", "inspector", "admin", "dispute_analyst"]);

function bucketSignups(rows) {
  const daily = new Map();
  const weekly = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const d = row && row.created_at ? new Date(row.created_at) : null;
    if (!d || Number.isNaN(d.getTime())) continue;
    const role = typeof row.role === "string" && KNOWN_ROLES.has(row.role) ? row.role : "unknown";
    const dayKey = `${isoDateUTC(d)}|${role}`;
    daily.set(dayKey, (daily.get(dayKey) || 0) + 1);
    const weekKey = `${isoWeekUTC(d)}|${role}`;
    weekly.set(weekKey, (weekly.get(weekKey) || 0) + 1);
  }
  const toList = (map, keyName) => [...map].map(([k, count]) => {
    const [bucket, role] = k.split("|");
    return { [keyName]: bucket, role, count };
  }).sort((a, b) => String(a[keyName]).localeCompare(b[keyName]) || a.role.localeCompare(b.role));
  return {
    signups_by_role_daily: toList(daily, "date"),
    signups_by_role_weekly: toList(weekly, "week"),
  };
}

// Aggregate counts only. Called only after main's handler has already authorized an admin for kpis.
async function kpiAggregateCounts() {
  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  const headers = { apikey: SK, Authorization: `Bearer ${SK}` };
  const countHeaders = { ...headers, Prefer: "count=exact", Range: "0-0" };

  let signups = [];
  try {
    const ev = await fetch(
      `${SB}/rest/v1/events?event_type=eq.signup_completed&select=role,created_at&order=created_at.asc&limit=10000`,
      { headers }
    );
    const body = ev.ok ? await ev.json() : [];
    signups = Array.isArray(body) ? body : [];
  } catch (_) { safeLog("error", "kpis events query failed", { route: "/api/metrics", action: "kpis" }); }

  let total_users = 0;
  try {
    const ur = await fetch(`${SB}/rest/v1/profiles?select=id`, { headers: countHeaders });
    const ub = await ur.json().catch(() => []);
    total_users = readExactCount(ur, ub);
  } catch (_) { safeLog("error", "kpis users query failed", { route: "/api/metrics", action: "kpis" }); }

  // Count completed rows in inspection_reports; only ids are read and nothing row-level is returned.
  let reports_analyzed = 0;
  try {
    const rr = await fetch(`${SB}/rest/v1/inspection_reports?status=eq.complete&select=id`, { headers: countHeaders });
    const rb = await rr.json().catch(() => []);
    reports_analyzed = readExactCount(rr, rb);
  } catch (_) { safeLog("error", "kpis reports query failed", { route: "/api/metrics", action: "kpis" }); }

  const buckets = bucketSignups(signups);
  return {
    signups_by_role_daily: buckets.signups_by_role_daily,
    signups_by_role_weekly: buckets.signups_by_role_weekly,
    total_users,
    reports_analyzed,
  };
}

module.exports = async function handler(req, res) {
  const action = req && req.body && req.body.action;
  if (req.method !== "POST" || action !== "kpis" || typeof res.json !== "function" || typeof res.status !== "function") {
    return kpiInnerMetricsHandler(req, res);
  }

  // Capture main's response instead of sending it, so aggregates can be attached only to a 200.
  const origStatus = res.status;
  const origJson = res.json;
  let code = 200;
  let captured = false;
  let payload;
  res.status = function (c) { code = c; return this; };
  res.json = function (body) { captured = true; payload = body; return this; };
  try {
    await kpiInnerMetricsHandler(req, res);
  } finally {
    res.status = origStatus;
    res.json = origJson;
  }
  if (!captured) return undefined;

  if (code !== 200 || !payload || typeof payload !== "object" || Array.isArray(payload)) {
    return res.status(code).json(payload);
  }
  let aggregates = null;
  try { aggregates = await kpiAggregateCounts(); }
  catch (_) { safeLog("error", "kpis aggregates failed", { route: "/api/metrics", action: "kpis" }); }
  // main's fields first, unchanged; aggregates added only when computed and the key is free.
  const out = aggregates && !Object.prototype.hasOwnProperty.call(payload, "aggregates") ? { ...payload, aggregates } : payload;
  return res.status(code).json(out);
};
