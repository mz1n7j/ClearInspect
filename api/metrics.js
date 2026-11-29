// /api/metrics — engagement metrics.
//   action "ping"  : any signed-in user; accrues active session time (visible-tab heartbeat).
//   action "kpis"  : ADMIN only (requireRole); aggregate counts only, never per-user PII.

const { requireRole } = require("../server/auth");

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

function bucketSignups(rows) {
  const daily = new Map();
  const weekly = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const d = row && row.created_at ? new Date(row.created_at) : null;
    if (!d || Number.isNaN(d.getTime())) continue;
    const role = typeof row.role === "string" && row.role ? row.role : "unknown";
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

module.exports = async function handler(req, res) {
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

  // ── KPIs: admin only, aggregate counts only (no emails, names, IPs, or addresses) ──
  if (action === "kpis") {
    const role = await requireRole({ id: userId }, ["admin"], { SB, SK });
    if (!role) return res.status(403).json({ error: "Admin access required." });

    try {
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
      } catch (e) { console.error("kpis events error:", e.message); }

      let total_users = 0;
      try {
        const ur = await fetch(`${SB}/rest/v1/profiles?select=id`, { headers: countHeaders });
        const ub = await ur.json().catch(() => []);
        total_users = readExactCount(ur, ub);
      } catch (e) { console.error("kpis users error:", e.message); }

      // Query the real table (inspection_reports), never the mistyped "reports" relation.
      let reports_analyzed = 0;
      try {
        const rr = await fetch(`${SB}/rest/v1/inspection_reports?status=eq.complete&select=id`, { headers: countHeaders });
        const rb = await rr.json().catch(() => []);
        reports_analyzed = readExactCount(rr, rb);
      } catch (e) { console.error("kpis reports error:", e.message); }

      const buckets = bucketSignups(signups);
      return res.status(200).json({
        signups_by_role_daily: buckets.signups_by_role_daily,
        signups_by_role_weekly: buckets.signups_by_role_weekly,
        total_users,
        reports_analyzed,
      });
    } catch (e) { console.error("kpis error:", e.message); return res.status(500).json({ error: "Could not load metrics." }); }
  }

  return res.status(400).json({ error: "Unknown action." });
};
