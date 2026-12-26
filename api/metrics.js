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
    const weekKey = `${isoWeekUTC(d)}|${role}|${isoDateUTC(d)}`;
    weekly.set(weekKey, (weekly.get(weekKey) || 0) + 1);
  }
  return { daily, weekly };
}

const KPI_K = 10;
const SUPPRESSED = "<10";

// k >= 10 suppression for signup cells, with complementary suppression.
// daily: Map "date|role" -> count. weeklyDays: Map "week|role|date" -> count.
// Rules (a suppressed value must not be recoverable from any shown value or from the unsuppressed
// total_users / reports_analyzed, which are not signup totals and are left alone):
//  1. Any role/day cell with 1..9 events is suppressed ("<10"). Zero is not an event count that identifies anyone.
//  2. Within each day, if exactly one role cell is suppressed, suppress the next-smallest shown cell of that day
//     (suppressSmallCells), so the suppressed value cannot be recovered from the day's role breakdown.
//  3. Weekly role cells are the sum of that role's daily cells in the week. A weekly cell is suppressed if it is
//     1..9, or if ANY of its daily cells is suppressed (otherwise week minus the shown days reveals the day).
//  4. Within each week, if exactly one role cell is suppressed, suppress the next-smallest shown role cell.
//  5. If a weekly role cell is suppressed, suppress all of that role's daily cells in that week (otherwise the
//     shown days sum to the hidden week value).
//  Steps 2-5 only add suppression, so iterate until stable.
function suppressSignupCells(daily, weeklyDays) {
  const { suppressSmallCells } = require("../server/privacy/kgate");
  const dayKeys = [...daily.keys()];
  const weekOf = new Map(); // "week|role" -> Map date -> count
  for (const [key, n] of weeklyDays) {
    const [week, role, date] = key.split("|");
    const wr = `${week}|${role}`;
    if (!weekOf.has(wr)) weekOf.set(wr, new Map());
    weekOf.get(wr).set(date, n);
  }
  const weekTotal = (wr) => [...weekOf.get(wr).values()].reduce((s, n) => s + n, 0);

  const hiddenDay = new Set(dayKeys.filter((k) => daily.get(k) > 0 && daily.get(k) < KPI_K));
  const hiddenWeek = new Set([...weekOf.keys()].filter((wr) => weekTotal(wr) > 0 && weekTotal(wr) < KPI_K));

  const groupComplement = (keys, hidden, valueOf) => {
    const shown = keys.filter((k) => !hidden.has(k));
    const hiddenCount = keys.length - shown.length;
    if (hiddenCount !== 1 || keys.length < 2) return;
    // Use kgate's complementary rule on the group; zero cells are eligible complements.
    const cells = {};
    for (const k of keys) cells[k] = hidden.has(k) ? 1 : Math.max(valueOf(k), KPI_K);
    const res = suppressSmallCells(cells, { k: KPI_K });
    for (const k of keys) if (res.cells[k] === null) hidden.add(k);
  };

  for (let iter = 0; iter < 50; iter++) {
    const before = hiddenDay.size + hiddenWeek.size;
    // 3: weekly hidden if any contributing day cell hidden
    for (const wr of weekOf.keys()) {
      const [week, role] = wr.split("|");
      for (const date of weekOf.get(wr).keys()) if (hiddenDay.has(`${date}|${role}`)) hiddenWeek.add(wr);
    }
    // 2: per day complementary
    const byDay = new Map();
    for (const k of dayKeys) { const d = k.split("|")[0]; if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(k); }
    for (const keys of byDay.values()) groupComplement(keys, hiddenDay, (k) => daily.get(k));
    // 4: per week complementary
    const byWeek = new Map();
    for (const wr of weekOf.keys()) { const w = wr.split("|")[0]; if (!byWeek.has(w)) byWeek.set(w, []); byWeek.get(w).push(wr); }
    for (const keys of byWeek.values()) groupComplement(keys, hiddenWeek, weekTotal);
    // 5: hidden weekly cell hides its daily cells
    for (const wr of hiddenWeek) {
      const [, role] = wr.split("|");
      for (const date of weekOf.get(wr).keys()) hiddenDay.add(`${date}|${role}`);
    }
    if (hiddenDay.size + hiddenWeek.size === before) break;
  }

  const dailyOut = dayKeys.map((k) => {
    const [date, role] = k.split("|");
    return { date, role, count: hiddenDay.has(k) ? SUPPRESSED : daily.get(k) };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.role.localeCompare(b.role));
  const weeklyOut = [...weekOf.keys()].map((wr) => {
    const [week, role] = wr.split("|");
    return { week, role, count: hiddenWeek.has(wr) ? SUPPRESSED : weekTotal(wr) };
  }).sort((a, b) => a.week.localeCompare(b.week) || a.role.localeCompare(b.role));
  return { signups_by_role_daily: dailyOut, signups_by_role_weekly: weeklyOut, k: KPI_K };
}

const EVENTS_PAGE = 1000;
const EVENTS_MAX_PAGES = 200; // hard stop at 200k rows; beyond that the result is flagged truncated

class AggregateError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// Reads every signup_completed event (role, created_at only), paging past PostgREST's row cap.
async function fetchAllSignupEvents(SB, headers) {
  const rows = [];
  let truncated = false;
  for (let page = 0; ; page++) {
    if (page >= EVENTS_MAX_PAGES) { truncated = true; break; }
    const from = page * EVENTS_PAGE;
    const r = await fetch(
      `${SB}/rest/v1/events?event_type=eq.signup_completed&select=role,created_at&order=created_at.asc,id.asc&limit=${EVENTS_PAGE}&offset=${from}`,
      { headers: { ...headers, Prefer: "count=exact" } }
    );
    if (!r.ok) throw new AggregateError("EVENTS_QUERY_FAILED");
    const body = await r.json().catch(() => null);
    if (!Array.isArray(body)) throw new AggregateError("EVENTS_QUERY_FAILED");
    rows.push(...body);
    const total = (() => {
      const cr = r.headers && typeof r.headers.get === "function" ? (r.headers.get("content-range") || "") : "";
      const m = String(cr).match(/\/(\d+)\s*$/);
      return m ? Number(m[1]) : null;
    })();
    if (body.length < EVENTS_PAGE) {
      if (total != null && rows.length < total) truncated = true;
      break;
    }
    if (total != null && rows.length >= total) break;
  }
  return { rows, truncated };
}

async function exactCount(url, headers, code) {
  const r = await fetch(url, { headers: { ...headers, Prefer: "count=exact", Range: "0-0" } });
  if (!r.ok) throw new AggregateError(code);
  const body = await r.json().catch(() => null);
  const cr = r.headers && typeof r.headers.get === "function" ? (r.headers.get("content-range") || "") : "";
  if (!/\/(\d+|\*)\s*$/.test(String(cr)) && !Array.isArray(body)) throw new AggregateError(code);
  if (/\/\*\s*$/.test(String(cr))) throw new AggregateError(code);
  return readExactCount(r, body);
}

// Aggregate counts only. Called only after main's handler has already authorized an admin for kpis.
// Throws AggregateError on any query failure so the caller reports an explicit error instead of zeros.
async function kpiAggregateCounts() {
  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  const headers = { apikey: SK, Authorization: `Bearer ${SK}` };

  let signups;
  try { signups = await fetchAllSignupEvents(SB, headers); }
  catch (e) { throw e instanceof AggregateError ? e : new AggregateError("EVENTS_QUERY_FAILED"); }

  let total_users;
  try { total_users = await exactCount(`${SB}/rest/v1/profiles?select=id`, headers, "USERS_QUERY_FAILED"); }
  catch (e) { throw e instanceof AggregateError ? e : new AggregateError("USERS_QUERY_FAILED"); }

  let reports_analyzed;
  try { reports_analyzed = await exactCount(`${SB}/rest/v1/inspection_reports?status=eq.complete&select=id`, headers, "REPORTS_QUERY_FAILED"); }
  catch (e) { throw e instanceof AggregateError ? e : new AggregateError("REPORTS_QUERY_FAILED"); }

  const buckets = bucketSignups(signups.rows);
  const suppressed = suppressSignupCells(buckets.daily, buckets.weekly);
  return {
    signups_by_role_daily: suppressed.signups_by_role_daily,
    signups_by_role_weekly: suppressed.signups_by_role_weekly,
    k: KPI_K,
    total_users,
    reports_analyzed,
    truncated: signups.truncated,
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
  let aggregatesError = null;
  try { aggregates = await kpiAggregateCounts(); }
  catch (e) {
    aggregates = null;
    aggregatesError = e && typeof e.code === "string" && /^[A-Z_]+$/.test(e.code) ? e.code : "AGGREGATES_FAILED";
    safeLog("error", "kpis aggregates failed", { route: "/api/metrics", action: "kpis", code: aggregatesError });
  }
  // main's fields first, unchanged. On failure: aggregates null plus an explicit aggregatesError code.
  let out = payload;
  if (!Object.prototype.hasOwnProperty.call(payload, "aggregates")) {
    out = aggregatesError ? { ...payload, aggregates: null, aggregatesError } : { ...payload, aggregates };
  }
  return res.status(code).json(out);
};
