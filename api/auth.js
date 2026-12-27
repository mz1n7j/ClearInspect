const { cors, sendError, noStore } = require("../server/http");
const { billingEnabled } = require("../server/billing");
const crypto = require("crypto");
const { safeSignupRole, requireUser, getRole, toPublicProfile, PUBLIC_PROFILE_FIELDS, isEmailConfirmed } = require("../server/authz");
const { rateLimit, clientKey } = require("../server/rateLimit");

module.exports = async function handler(req, res) {
  if (cors(req, res, { methods: "POST, OPTIONS" })) return;
  noStore(res);
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY;
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return res.status(500).json({ error: "Server configuration error." });
  }
  const { action, email, password, name, role, licenseNumber } = req.body || {};
  try {
    // ── ME: server-truthful profile for gating UI. Role comes from profiles.role, never the client. ──
    if (action === "me") {
      const user = await requireUser(req, res, { SB: SUPABASE_URL, SK: SUPABASE_KEY });
      if (!user) return;
      const userRole = await getRole(SUPABASE_URL, SUPABASE_KEY, user.id); // null on any failure (fail closed)
      let publicUserId = null; // HMAC pseudonym (same scheme as backend-pipeline-hardening); null if key unset
      const k = Buffer.from(process.env.PUBLIC_ID_HMAC_KEY_B64 || "", "base64");
      if (k.length === 32) publicUserId = `usr_${crypto.createHmac("sha256", k).update(String(user.id)).digest("base64url").slice(0, 22)}`;
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ role: userRole, public_user_id: publicUserId, email: user.email || null });
    }
    if (action === "signup") {
      const rl = await rateLimit({ SB: SUPABASE_URL, SK: SUPABASE_KEY, bucket: "auth", key: clientKey(req, String(email || "").toLowerCase()), limit: 10, windowMs: 15 * 60_000 });
      if (!rl.ok) return res.status(429).json({ error: "RATE_LIMITED" });
      // CR-04: privileged roles (admin, dispute_analyst, ...) are never self-assignable; they fall back to buyer.
      const safeRole = safeSignupRole(role);
      // Realtors and inspectors are licensed professionals — require a license number.
      if ((safeRole === "realtor" || safeRole === "inspector") && !licenseNumber) {
        return res.status(400).json({ error: "Realtors and inspectors must provide a license number." });
      }
      const signupRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_KEY,
          "Authorization": `Bearer ${SUPABASE_KEY}`,
        },
        body: JSON.stringify({
          email, password,
          email_confirm: false,
          user_metadata: { name, role: safeRole, licenseNumber: licenseNumber || null },
        }),
      });
      const signupData = await signupRes.json();
      if (!signupRes.ok) return res.status(400).json({ error: signupData.message || signupData.error || "Signup failed" });
      const userId = signupData.id;
      // Billing off (default): mark free_beta so we never claim a paid subscription. hasAccess still grants authenticated users access while the flag is off.
      await fetch(`${SUPABASE_URL}/rest/v1/profiles`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_KEY,
          "Authorization": `Bearer ${SUPABASE_KEY}`,
          "Prefer": "return=minimal",
        },
        body: JSON.stringify({
          id: userId,
          email,
          name: name || "",
          role: safeRole,
          license_number: licenseNumber || null,
          trial_started_at: null,
          inspection_count: 0,
          subscription_status: billingEnabled() ? "active" : "free_beta",
        }),
      });
      // Record terms acceptance (best-effort; harmless if the columns don't exist).
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}`, "Prefer": "return=minimal" },
          body: JSON.stringify({ terms_accepted_at: new Date().toISOString(), terms_version: "1.1" }),
        });
      } catch (_) {}
      // KPI events: awaited (bounded), never throws.
      // Both writes run in parallel under one bounded wait (or one waitUntil), so a hanging events table
      // costs at most one EVENTS_TRACK_TIMEOUT_MS, not two.
      await trackMany([
        ["signup_completed", { userId, role: safeRole }],
        ["terms_accepted", { userId, role: safeRole, props: { terms_version: "1.1", source: "signup" } }],
      ]);
      await sendSignupConfirmation({ email, SUPABASE_URL, SUPABASE_KEY });
      // Free beta: account is created, but the client must wait for email confirmation (no session is issued).
      return res.status(200).json({
        success: true,
        needsEmailConfirmation: true,
        message: "Check your email to confirm your account before signing in.",
      });
    }
    if (action === "signin") {
      const rl = await rateLimit({ SB: SUPABASE_URL, SK: SUPABASE_KEY, bucket: "auth", key: clientKey(req, String(email || "").toLowerCase()), limit: 10, windowMs: 15 * 60_000 });
      if (!rl.ok) return res.status(429).json({ error: "RATE_LIMITED" });
      const signinRes = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY },
        body: JSON.stringify({ email, password }),
      });
      const signinData = await signinRes.json();
      if (!signinRes.ok) return res.status(401).json({ error: "Invalid email or password." });
      if (!isEmailConfirmed(signinData.user)) {
        return res.status(403).json({ error: "EMAIL_UNCONFIRMED", code: "EMAIL_UNCONFIRMED", message: "Check your email to confirm your account before signing in." });
      }
      const accessToken = signinData.access_token;
      const userId = signinData.user?.id;
      const select = PUBLIC_PROFILE_FIELDS.join(",");
      const profileRes = await fetch(
        `${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}&select=${select}`,
        { headers: { "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}` } }
      );
      const profiles = await profileRes.json();
      const profile = toPublicProfile((Array.isArray(profiles) && profiles[0]) || null);
      // Best-effort engagement metrics (never block login on failure). Counters stay server-side; not returned.
      if (profile && userId) {
        try {
          const nowIso = new Date().toISOString();
          // Read-modify the counters in a second, counters-only request so the public select never fetches them.
          const curRes = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}&select=login_count,session_count`, {
            headers: { "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}` },
          });
          const cur = (curRes.ok ? await curRes.json() : [])[0] || {};
          await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}`, "Prefer": "return=minimal" },
            body: JSON.stringify({ login_count: (cur.login_count || 0) + 1, session_count: (cur.session_count || 0) + 1, last_login_at: nowIso, last_seen_at: nowIso }),
          });
        } catch (e) { console.error("login metric error:", e.message); }
      }
      return res.status(200).json({ session: { access_token: accessToken }, profile });
    }
    if (action === "accept_terms") {
      const t = (req.body && req.body.token) || (req.headers.authorization || "").replace("Bearer ", "");
      if (!t) return res.status(401).json({ error: "Not authenticated." });
      const uRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: { "apikey": SUPABASE_KEY, "Authorization": `Bearer ${t}` },
      });
      const u = await uRes.json();
      if (!uRes.ok || !u?.id) return res.status(401).json({ error: "Session expired. Please sign back in." });
      const up = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${u.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}`, "Prefer": "return=minimal" },
        body: JSON.stringify({ terms_accepted_at: new Date().toISOString(), terms_version: "1.1" }),
      });
      if (!up.ok) { console.error(`accept_terms PATCH ${up.status}: ${await up.text()}`); return res.status(500).json({ error: "Could not record acceptance. Please try again." }); }
      await track("terms_accepted", { userId: u.id, props: { terms_version: "1.1", source: "accept_terms" } });
      return res.status(200).json({ success: true });
    }
    if (action === "request_password_reset") {
      const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://inspectortrust.com";
      const RESEND_API_KEY = process.env.RESEND_API_KEY;
      const EMAIL_FROM = process.env.EMAIL_FROM;
      const FEEDBACK_EMAIL = process.env.FEEDBACK_EMAIL || "inspectortrustfeedback@gmail.com";
      if (!email) return res.status(400).json({ error: "Email is required." });
      try {
        // Supabase mints a secure recovery link (no email sent by Supabase); we email it ourselves.
        const genRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/generate_link`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}` },
          body: JSON.stringify({ type: "recovery", email, redirect_to: SITE_URL }),
        });
        const gen = await genRes.json();
        const link = gen.action_link || (gen.properties && gen.properties.action_link);
        if (genRes.ok && link && RESEND_API_KEY && EMAIL_FROM) {
          await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${RESEND_API_KEY}` },
            body: JSON.stringify({
              from: EMAIL_FROM,
              to: email,
              reply_to: FEEDBACK_EMAIL,
              subject: "Reset your InspectorTrust password",
              html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#1a1a1a;">
                <div style="margin-bottom:16px;"><img src="${SITE_URL}/inspectortrust-logo.png" alt="InspectorTrust" width="110" style="display:block;border:0;outline:none;"></div>
                <h2 style="margin:0 0 8px;">Reset your password</h2>
                <p style="color:#444;font-size:14px;line-height:1.6;">We received a request to reset the password for your InspectorTrust account. Click the button below to choose a new password. If you didn't request this, you can safely ignore this email.</p>
                <div style="text-align:center;margin:24px 0;">
                  <a href="${link}" style="display:inline-block;background:#C8A84B;color:#0e0e0e;text-decoration:none;font-weight:700;font-size:15px;padding:12px 28px;border-radius:8px;">Reset password &rarr;</a>
                </div>
                <p style="color:#888;font-size:12px;">This link expires shortly for your security. If the button doesn't work, copy and paste this URL into your browser:<br>${link}</p>
              </div>`,
            }),
          });
        } else if (!genRes.ok) {
          console.error(`generate_link ${genRes.status}: ${JSON.stringify(gen)}`);
        }
      } catch (e) { console.error("request_password_reset error:", e.message); }
      // Always return success so we never reveal whether an account exists.
      return res.status(200).json({ success: true });
    }
    if (action === "update_password") {
      const { token, password } = req.body;
      if (!token || !password) return res.status(400).json({ error: "Missing token or password." });
      if (String(password).length < 6) return res.status(400).json({ error: "Password must be at least 6 characters." });
      const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY, "Authorization": `Bearer ${token}` },
        body: JSON.stringify({ password }),
      });
      if (!r.ok) { console.error(`update_password ${r.status}: ${await r.text()}`); return res.status(400).json({ error: "Your reset link has expired or is invalid. Please request a new one." }); }
      return res.status(200).json({ success: true });
    }
    return res.status(400).json({ error: "Unknown action." });
  } catch (err) {
    console.error("auth error:", err);
    return sendError(res, 500, "SERVER_ERROR");
  }
};

// KPI events (fire-and-forget, privacy-safe). Declared at module end; only used at request time.
const { track, trackMany } = require("../server/events");

async function sendSignupConfirmation({ email, SUPABASE_URL, SUPABASE_KEY }) {
  const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://inspectortrust.com";
  const RESEND_API_KEY = process.env.RESEND_API_KEY;
  const EMAIL_FROM = process.env.EMAIL_FROM;
  const FEEDBACK_EMAIL = process.env.FEEDBACK_EMAIL || "inspectortrustfeedback@gmail.com";
  try {
    const genRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/generate_link`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
      body: JSON.stringify({ type: "signup", email, redirect_to: SITE_URL }),
    });
    const gen = await genRes.json();
    const link = gen.action_link || (gen.properties && gen.properties.action_link);
    if (genRes.ok && link && RESEND_API_KEY && EMAIL_FROM) {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${RESEND_API_KEY}` },
        body: JSON.stringify({
          from: EMAIL_FROM, to: email, reply_to: FEEDBACK_EMAIL,
          subject: "Confirm your InspectorTrust account",
          html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#1a1a1a;">
            <h2 style="margin:0 0 8px;">Confirm your email</h2>
            <p style="color:#444;font-size:14px;line-height:1.6;">Welcome to InspectorTrust. Please confirm your email to finish creating your account and sign in.</p>
            <div style="text-align:center;margin:24px 0;">
              <a href="${link}" style="display:inline-block;background:#C8A84B;color:#0e0e0e;text-decoration:none;font-weight:700;font-size:15px;padding:12px 28px;border-radius:8px;">Confirm email &rarr;</a>
            </div>
          </div>`,
        }),
      });
      return;
    }
    await fetch(`${SUPABASE_URL}/auth/v1/resend`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY },
      body: JSON.stringify({ type: "signup", email }),
    });
  } catch (e) { console.error("sendSignupConfirmation error:", e.message); }
}
