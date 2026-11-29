// Shared authn/authz helpers (replaces per-route copy/paste; several routes only checked that a token string was non-empty).
async function requireUser(req, res, { SB, SK }) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) { res.status(401).json({ error: "AUTH_REQUIRED" }); return null; }
  try {
    const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SK, Authorization: `Bearer ${token}` } });
    const u = r.ok ? await r.json() : null;
    if (u && u.id) return u;
  } catch (_) {}
  res.status(401).json({ error: "SESSION_INVALID" }); return null;
}
async function requireRole(user, roles, { SB, SK }) {
  const r = await fetch(`${SB}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role`, { headers: { apikey: SK, Authorization: `Bearer ${SK}` } });
  const row = r.ok ? (await r.json())[0] : null;
  return row && roles.includes(row.role) ? row.role : null;
}
module.exports = { requireUser, requireRole };
