const { safeLog } = require("../server/privacy/log");
const { cors, sendError, noStore } = require("../server/http");
// api/inspector.js — inspector registration, directory, profiles, conflict detection
const { billingEnabled, sendFreeBeta } = require("../server/billing");
const { requireUser, getRole, isAdminRole } = require("../server/authz");

module.exports = async function handler(req, res) {
  noStore(res);
  if (cors(req, res, { methods: "POST, GET, OPTIONS" })) return;

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY;
  const STRIPE_KEY = process.env.STRIPE_SECRET_KEY;
  const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://inspectortrust.com";

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error("inspector: SUPABASE_URL or SUPABASE_SERVICE_KEY is missing");
    return res.status(500).json({ error: "Database is not configured." });
  }

  const SB_HEADERS = { "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}` };

  // Helper: GET from Supabase, always returns an array, logs failures.
  async function sbGet(pathAndQuery) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, { headers: SB_HEADERS });
      const text = await r.text();
      if (!r.ok) { safeLog("error", "sbGet failed", { route: "/api/inspector", status: r.status }); return []; }
      const d = text ? JSON.parse(text) : [];
      return Array.isArray(d) ? d : [];
    } catch (e) { safeLog("error", "sbGet threw", { route: "/api/inspector" }); return []; }
  }

  const { action } = req.body || {};

  try {
    // ── REGISTER / CHECKOUT ──────────────────────────────────────
    if (action === "register_checkout") {
      // Bound to a signed-in user: the session carries their id (client_reference_id + metadata.userId).
      // Auth is checked before the free-beta short-circuit so an anonymous caller never gets a 200.
      const user = await requireUser(req, res, { SB: SUPABASE_URL, SK: SUPABASE_KEY });
      if (!user) return;
      if (!billingEnabled()) return sendFreeBeta(res);
      const { name, companyName, licenseNo, city, state, phone, bio } = req.body;
      const email = user.email;
      if (!name || !licenseNo || !email) return res.status(400).json({ error: "Name, license number, and email are required." });

      const params = new URLSearchParams({
        mode: "subscription",
        "payment_method_types[0]": "card",
        customer_email: email,
        client_reference_id: user.id,
        "metadata[kind]": "inspector_listing",
        "metadata[userId]": user.id,
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][product_data][name]": "InspectorTrust — Inspector Directory Listing",
        "line_items[0][price_data][product_data][description]": "Annual listing in the InspectorTrust verified inspector directory.",
        "line_items[0][price_data][unit_amount]": "5000",
        "line_items[0][price_data][recurring][interval]": "year",
        "line_items[0][quantity]": "1",
        "metadata[name]": name,
        "metadata[companyName]": companyName || "",
        "metadata[licenseNo]": licenseNo,
        "metadata[city]": city || "",
        "metadata[state]": state || "",
        "metadata[phone]": phone || "",
        "metadata[email]": email,
        "metadata[bio]": (bio || "").slice(0, 400),
        success_url: `${SITE_URL}?inspector_registered=true&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${SITE_URL}?inspector_registered=cancelled`,
      });

      const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: { "Authorization": `Bearer ${STRIPE_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString(),
      });
      const stripeData = await stripeRes.json();
      if (!stripeRes.ok) return res.status(400).json({ error: "CHECKOUT_FAILED" });
      return res.status(200).json({ url: stripeData.url });
    }

    // ── CONFIRM REGISTRATION (after Stripe payment) ──────────────
    if (action === "confirm") {
      const user = await requireUser(req, res, { SB: SUPABASE_URL, SK: SUPABASE_KEY });
      if (!user) return;
      if (!billingEnabled()) return sendFreeBeta(res);
      const { sessionId } = req.body;
      if (!/^cs_(?:test_|live_)?[A-Za-z0-9]{10,200}$/.test(String(sessionId || ""))) return res.status(400).json({ error: "INVALID_SESSION" });
      const sessionRes = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
        headers: { "Authorization": `Bearer ${STRIPE_KEY}` },
      });
      const session = await sessionRes.json();
      if (!sessionRes.ok) return res.status(400).json({ error: "Could not verify payment." });
      // Paid AND complete (was paid OR complete).
      if (session.payment_status !== "paid" || session.status !== "complete") {
        return res.status(400).json({ error: "Payment not completed." });
      }
      const m = session.metadata || {};
      // Bind to the caller: the session must have been created for THIS user (metadata + client_reference_id),
      // be an inspector-listing checkout, and belong to a Stripe customer whose email is the caller's.
      const custEmail = String((session.customer_details && session.customer_details.email) || session.customer_email || "").toLowerCase();
      if (m.kind !== "inspector_listing" || m.userId !== user.id || session.client_reference_id !== user.id
          || !session.customer || !custEmail || custEmail !== String(user.email || "").toLowerCase()) {
        safeLog("error", "inspector confirm: session not bound to caller", { route: "/api/inspector", code: "SESSION_NOT_OWNED" });
        return res.status(403).json({ error: "SESSION_NOT_OWNED" });
      }
      // Idempotent: a session is redeemed once. Same caller re-confirming gets success without a second write.
      const prior = await sbGet(`inspector_profiles?stripe_session_id=eq.${encodeURIComponent(sessionId)}&select=id`);
      if (prior.length) return res.status(200).json({ success: true, duplicate: true, saved: true });

      const conflicts = await sbGet(
        `profiles?license_number=eq.${encodeURIComponent(m.licenseNo)}&role=neq.inspector&select=id,role,email`
      );
      const hasConflict = conflicts.length > 0;

      // CRITICAL: this is the registry insert. It is now checked. If it fails,
      // we log the exact Supabase error and report it instead of falsely
      // returning success (which is what made registrations silently vanish).
      const insertRes = await fetch(`${SUPABASE_URL}/rest/v1/inspector_profiles`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json", "apikey": SUPABASE_KEY, "Authorization": `Bearer ${SUPABASE_KEY}`,
          // return=representation so we can confirm a row actually came back.
          // merge-duplicates requires a UNIQUE constraint on license_no (see notes).
          "Prefer": "resolution=merge-duplicates,return=representation",
        },
        body: JSON.stringify({
          name: m.name, company_name: m.companyName || null, license_no: m.licenseNo,
          city: m.city || null, state: m.state || null, phone: m.phone || null,
          email: user.email, bio: m.bio || null, user_id: user.id, stripe_customer_id: session.customer,
          verified: true, active: true,
          conflict_flag: hasConflict,
          stripe_session_id: sessionId,
          registered_at: new Date().toISOString(),
          subscription_expires_at: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
        }),
      });

      const insertText = await insertRes.text();
      if (!insertRes.ok) {
        safeLog("error", "inspector_profiles insert failed", { route: "/api/inspector", status: insertRes.status });
        // The customer paid, so this must NOT look like a success. Surface it.
        return res.status(500).json({
          error: "Payment succeeded but saving your directory profile failed. Our team has been notified.",
        });
      }

      let inserted = [];
      try { inserted = insertText ? JSON.parse(insertText) : []; } catch {}
      if (!Array.isArray(inserted) || inserted.length === 0) {
        safeLog("error", "inspector_profiles insert returned no row", { route: "/api/inspector" });
      }

      return res.status(200).json({ success: true, hasConflict, saved: Array.isArray(inserted) && inserted.length > 0 });
    }

    // ── SEARCH DIRECTORY ─────────────────────────────────────────
    if (action === "search" || req.method === "GET") {
      const user = await requireUser(req, res, { SB: SUPABASE_URL, SK: SUPABASE_KEY });
      if (!user) return;
      // Document 1 §5 / Document 4: no public or subscriber inspector directory, scores, grades or rankings.
      return res.status(403).json({ error: "INSPECTOR_DIRECTORY_UNAVAILABLE" });
    }

    // ── GET PROFILE + REPORT HISTORY ────────────────────────────
    if (action === "profile") {
      const user = await requireUser(req, res, { SB: SUPABASE_URL, SK: SUPABASE_KEY });
      if (!user) return;
      // No per-inspector pages or aggregates (including those keyed only by public_id).
      return res.status(403).json({ error: "INSPECTOR_DIRECTORY_UNAVAILABLE" });
    }

    // ── UPDATE AGGREGATE SCORES ──────────────────────────────────
    if (action === "update_scores") {
      const user = await requireUser(req, res, { SB: SUPABASE_URL, SK: SUPABASE_KEY });
      if (!user) return;
      if (!isAdminRole(await getRole(SUPABASE_URL, SUPABASE_KEY, user.id))) {
        return res.status(403).json({ error: "Forbidden. Admin access required.", code: "FORBIDDEN" });
      }
      const { licenseNo } = req.body;
      if (!licenseNo) return res.status(400).json({ error: "License number required." });

      const reports = await sbGet(`inspection_reports?license_no=eq.${encodeURIComponent(licenseNo)}&archived_at=is.null&select=analysis_data`);
      if (reports.length === 0) return res.status(200).json({ updated: false });

      const validReports = reports.filter(r => r.analysis_data);
      if (validReports.length === 0) return res.status(200).json({ updated: false });

      const avg = key => Math.round(validReports.reduce((sum, r) => sum + (r.analysis_data?.[key] || 0), 0) / validReports.length);
      const grades = validReports.map(r => r.analysis_data?.inspectorGrade || "C");
      const gradeMode = grades.sort((a, b) => grades.filter(v=>v===b).length - grades.filter(v=>v===a).length)[0];

      const patchRes = await fetch(`${SUPABASE_URL}/rest/v1/inspector_profiles?license_no=eq.${encodeURIComponent(licenseNo)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...SB_HEADERS, "Prefer": "return=representation" },
        body: JSON.stringify({
          avg_trust_score: avg("trustScore"),
          avg_balance_score: avg("balanceScore"),
          avg_completeness_score: avg("completenessScore"),
          avg_objectivity_score: avg("objectivityScore"),
          report_count: validReports.length,
          avg_grade: gradeMode,
          last_updated: new Date().toISOString(),
        }),
      });
      const patchText = await patchRes.text();
      if (!patchRes.ok) {
        safeLog("error", "update_scores patch failed", { route: "/api/inspector", status: patchRes.status });
        return sendError(res, 500, "UPDATE_SCORES_FAILED");
      }
      if (patchText === "[]") {
        safeLog("error", "update_scores matched 0 rows", { route: "/api/inspector" });
      }

      return res.status(200).json({ updated: true, reportCount: validReports.length });
    }

    // ── DELETE INSPECTOR (admin only) ────────────────────────────
    if (action === "delete_inspector") {
      // CR-10: admin identity comes from the verified token + profiles, never body.adminUserId.
      const user = await requireUser(req, res, { SB: SUPABASE_URL, SK: SUPABASE_KEY });
      if (!user) return;
      if (!isAdminRole(await getRole(SUPABASE_URL, SUPABASE_KEY, user.id))) {
        return res.status(403).json({ error: "Forbidden. Admin access required." });
      }
      const { licenseNo } = req.body;
      if (!licenseNo) return res.status(400).json({ error: "License number is required." });

      // Delete the inspector profile
      const deleteRes = await fetch(
        `${SUPABASE_URL}/rest/v1/inspector_profiles?license_no=eq.${encodeURIComponent(licenseNo)}`,
        { method: "DELETE", headers: SB_HEADERS }
      );

      if (!deleteRes.ok) {
        const t = await deleteRes.text();
        safeLog("error", "delete_inspector failed", { route: "/api/inspector", status: deleteRes.status });
        return res.status(500).json({ error: "Failed to delete inspector profile." });
      }

      return res.status(200).json({ success: true, message: `Inspector ${licenseNo} has been deleted.` });
    }

    return res.status(400).json({ error: "Unknown action." });
  } catch (err) {
    safeLog("error", "inspector error", { route: "/api/inspector", code: "SERVER_ERROR" });
    return sendError(res, 500, "SERVER_ERROR");
  }
};
