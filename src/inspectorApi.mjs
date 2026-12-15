// Client calls for /api/inspector. Every call carries the Bearer session token.
// The server reads the user from that token (never from the body) for
// register_checkout, confirm and delete_inspector, and returns 401 without it.
//
// Not wired to any screen: the paid inspector directory is off (billing is
// disabled server-side and the directory returns INSPECTOR_DIRECTORY_UNAVAILABLE).
// With billing off, register_checkout answers { freeBeta:true, billing:"disabled" }
// and confirm does the same for an authenticated caller.

export function inspectorRequest(token, body) {
  if (typeof token !== "string" || !token) throw new Error("AUTH_REQUIRED");
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body || {}),
  };
}

async function call(token, body, fetchImpl) {
  const f = fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!f) throw new Error("NO_FETCH");
  const res = await f("/api/inspector", inspectorRequest(token, body));
  const data = await res.json().catch(() => ({}));
  return { ok: !!res.ok, status: res.status, data };
}

/** Start registration. Resolves { freeBeta:true } while billing is off, or { url } for a Stripe checkout. */
export async function registerCheckout(token, fields, fetchImpl) {
  const f = fields && typeof fields === "object" ? fields : {};
  const out = await call(token, {
    action: "register_checkout",
    name: f.name, companyName: f.companyName, licenseNo: f.licenseNo,
    city: f.city, state: f.state, phone: f.phone, bio: f.bio,
  }, fetchImpl);
  if (out.ok && out.data && out.data.freeBeta === true) return { ...out, freeBeta: true };
  return { ...out, freeBeta: false, url: out.ok && typeof out.data.url === "string" ? out.data.url : null };
}

/** Confirm a paid registration by Stripe checkout session id (cs_...). */
export async function confirmRegistration(token, sessionId, fetchImpl) {
  return call(token, { action: "confirm", sessionId }, fetchImpl);
}

/** Admin only. The server checks the token's role; no admin id is sent. */
export async function deleteInspector(token, licenseNo, fetchImpl) {
  return call(token, { action: "delete_inspector", licenseNo }, fetchImpl);
}
