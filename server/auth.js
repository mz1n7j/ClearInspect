// Shared authn/authz helpers. Delegates to server/authz.js (P0 hotfix) so every route gets the
// strict Bearer parse (empty / malformed / non-Bearer => 401) and the fail-closed DB role lookup.
const { getBearer, verifyUser, getRole } = require("./authz");
const { noStore } = require("./http");

async function requireUser(req, res, { SB, SK }) {
  noStore(res);
  const token = getBearer(req);
  if (!token) { res.status(401).json({ error: "AUTH_REQUIRED" }); return null; }
  const u = await verifyUser(SB, SK, token);
  if (u) return u;
  res.status(401).json({ error: "SESSION_INVALID" }); return null;
}

// Role always comes from profiles (service key), never from the client. null on any failure.
async function requireRole(user, roles, { SB, SK }) {
  const role = user && user.id ? await getRole(SB, SK, user.id) : null;
  return role && roles.includes(role) ? role : null;
}

module.exports = { requireUser, requireRole };
