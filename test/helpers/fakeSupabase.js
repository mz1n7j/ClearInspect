// In-memory PostgREST + Storage + GoTrue stand-in for VAL tests. Synthetic data only.
// Supports the filter subset the VAL code uses: eq, neq, is.(null|true|false), not.is.null, in.(..), lt, lte, gte.
function parseFilters(qs) {
  const out = { filters: [], select: "*", order: null, limit: null };
  for (const part of qs.split("&").filter(Boolean)) {
    const i = part.indexOf("=");
    const k = decodeURIComponent(part.slice(0, i)), v = decodeURIComponent(part.slice(i + 1));
    if (k === "select") out.select = v;
    else if (k === "order") out.order = v;
    else if (k === "limit") out.limit = Number(v);
    else if (k === "on_conflict") continue;
    else out.filters.push([k, v]);
  }
  return out;
}
const cmp = (a, b) => (a == null ? -1 : b == null ? 1 : a < b ? -1 : a > b ? 1 : 0);
function match(row, [k, v]) {
  const x = row[k];
  if (v.startsWith("eq.")) return String(x) === v.slice(3);
  if (v.startsWith("neq.")) return String(x) !== v.slice(4);
  if (v === "is.null") return x == null;
  if (v === "not.is.null") return x != null;
  if (v === "is.true") return x === true;
  if (v === "is.false") return x === false;
  if (v.startsWith("in.(")) return v.slice(4, -1).split(",").includes(String(x));
  if (v.startsWith("lte.")) return x != null && (!isNaN(Date.parse(x)) ? Date.parse(x) <= Date.parse(v.slice(4)) : String(x) <= v.slice(4));
  if (v.startsWith("lt.")) return x != null && (typeof x === "number" ? x < Number(v.slice(3)) : Date.parse(x) < Date.parse(v.slice(3)));
  if (v.startsWith("gte.")) return x != null && Date.parse(x) >= Date.parse(v.slice(4));
  throw new Error("unsupported filter " + v);
}
const project = (row, select) => {
  if (select === "*") return { ...row };
  const o = {}; for (const c of select.split(",")) o[c] = row[c] === undefined ? null : row[c]; return o;
};

function makeFake({ users = {}, profiles = [] } = {}) {
  const db = { tables: { profiles: profiles.map((p) => ({ val_grant_cap: 3, val_banned_at: null, ...p })) }, objects: new Map(), calls: [], reads: [], signCount: 0 };
  const T = (n) => (db.tables[n] = db.tables[n] || []);
  const reply = (j, s = 200) => ({ ok: s < 400, status: s, text: async () => JSON.stringify(j), json: async () => j,
    arrayBuffer: async () => { const b = Buffer.from(JSON.stringify(j)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } });
  const bin = (buf) => ({ ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });
  let seq = 1;

  db.fetch = async (url, opts = {}) => {
    const u = String(url); const m = (opts.method || "GET").toUpperCase();
    db.calls.push({ url: u, method: m });
    if (u.includes("api.stripe.com")) throw new Error("unexpected Stripe call");
    if (u.includes("api.resend.com")) {
      db.emails = db.emails || [];
      let body = {};
      try { body = JSON.parse(opts.body || "{}"); } catch (_) {}
      db.emails.push(body);
      return reply({ id: "email-" + db.emails.length });
    }
    if (u.includes("/auth/v1/admin/users")) {
      let email = "";
      try { email = String(new URL(u).searchParams.get("email") || "").toLowerCase(); } catch (_) {}
      const found = Object.values(users).filter((x) => String(x.email || "").toLowerCase() === email);
      return reply({ users: found });
    }
    if (u.includes("/auth/v1/user")) {
      const t = String((opts.headers || {}).Authorization || "").replace(/^Bearer /, "");
      return users[t] ? reply(users[t]) : reply({}, 401);
    }
    let mm = u.match(/\/storage\/v1\/object\/upload\/sign\/([^/]+)\/(.+)$/);
    if (mm && m === "POST") { db.signCount++; return reply({ url: `/object/upload/sign/${mm[1]}/${mm[2]}?token=tok${db.signCount}` }); }
    mm = u.match(/\/storage\/v1\/object\/authenticated\/([^/]+)\/(.+)$/);
    if (mm) { const o = db.objects.get(`${decodeURIComponent(mm[1])}/${decodeURIComponent(mm[2])}`); return o ? bin(o) : reply({}, 404); }
    if (u.includes("/storage/v1/object/sign/")) return reply({ signedURL: "/object/sign/should-not-be-used" });
    mm = u.match(/\/storage\/v1\/object\/([^/]+)$/);
    if (mm && m === "DELETE") { for (const p of JSON.parse(opts.body).prefixes) db.objects.delete(`${decodeURIComponent(mm[1])}/${p}`); return reply([]); }
    mm = u.match(/\/storage\/v1\/object\/([^/]+)\/(.+)$/);
    if (mm && (m === "POST" || m === "PUT")) {
      const key = `${decodeURIComponent(mm[1])}/${mm[2].split("/").map(decodeURIComponent).join("/")}`;
      if (db.objects.has(key)) return reply({ error: "Duplicate" }, 409);
      db.objects.set(key, Buffer.from(opts.body)); return reply({ Key: key });
    }
    mm = u.match(/\/rest\/v1\/([a-z_]+)\??(.*)$/);
    if (!mm) return reply({}, 404);
    const table = mm[1], qs = parseFilters(mm[2] || "");
    const rows = T(table);
    if (m === "GET") {
      db.reads.push(table);
      let r = rows.filter((row) => qs.filters.every((f) => match(row, f)));
      if (qs.order) { const [c, dir] = qs.order.split("."); r = r.slice().sort((a, b) => (dir === "desc" ? -1 : 1) * cmp(a[c], b[c])); }
      if (qs.limit) r = r.slice(0, qs.limit);
      return reply(r.map((x) => project(x, qs.select)));
    }
    if (m === "POST") {
      const body = JSON.parse(opts.body);
      const list = Array.isArray(body) ? body : [body];
      for (const b of list) {
        if (table === "val_access_grants" && b.status === "active") {
          const prof = T("profiles").find((p) => p.id === b.account_id);
          const cap = prof && Number.isInteger(prof.val_grant_cap) ? prof.val_grant_cap : 3;
          const act = rows.filter((g) => g.account_id === b.account_id && g.status === "active");
          if (act.length >= cap) return reply({ message: "VAL_GRANT_CAP" }, 400);
          if (act.some((g) => g.address_hash === b.address_hash)) return reply({ message: "duplicate" }, 409);
        }
        if (table === "val_access_log") b.id = seq++;
        if (table === "api_rate_limits") { const ex = rows.find((x) => x.bucket === b.bucket && x.key === b.key && x.window_start === b.window_start); if (ex) { ex.count = b.count; continue; } }
        rows.push({ ...b });
      }
      return reply(list);
    }
    if (m === "PATCH") {
      if (table === "val_access_log" || table === "audit_log") return reply({ message: "append-only" }, 400);
      const patch = JSON.parse(opts.body);
      const hit = rows.filter((row) => qs.filters.every((f) => match(row, f)));
      for (const h of hit) Object.assign(h, patch);
      return reply(hit.map((x) => ({ ...x })));
    }
    if (m === "DELETE") return reply({ message: "not allowed" }, 400);
    return reply({}, 405);
  };
  return db;
}

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: undefined, headersSent: false };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = (s) => { res.statusCode = s; return res; };
  res.json = (b) => { res.body = b; res.headersSent = true; return res; };
  res.send = (b) => { res.body = b; res.headersSent = true; return res; };
  res.end = () => { res.headersSent = true; return res; };
  return res;
}

module.exports = { makeFake, mockRes };
