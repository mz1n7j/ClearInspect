const crypto = require("crypto");
const { billingEnabled, hasAccess } = require("../server/billing");
const { toLegacyReportView } = require("../server/privacy/allowlist");
const { requireUser, getRole, isAdminRole, stripStaffOnly } = require("../server/authz");

// Ops kill switch: AI analysis is OFF unless AI_ANALYSIS_ENABLED is exactly "true".
// While off, no report text is sent to the model provider and nothing is stored or returned.
const aiAnalysisEnabled = () => process.env.AI_ANALYSIS_ENABLED === "true";
const AI_DISABLED_BODY = {
  status: "paused",
  aiAnalysis: "disabled",
  stored: false,
  code: "AI_ANALYSIS_DISABLED",
  error: "AI analysis is paused during beta while reports go through manual privacy review. Your report was not uploaded or stored.",
  message: "AI analysis is paused during beta while reports go through manual privacy review. Your report was not uploaded or stored.",
};
const EMPTY_PARSED = { inspectorName: "", companyName: "", licenseNo: "", street: "", city: "", state: "", zip: "", buyerEmail: "", sellerEmail: "", realtorEmail: "", inspectionDate: "" };

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const SB = process.env.SUPABASE_URL;
  const SK = process.env.SUPABASE_SERVICE_KEY;
  const AK = process.env.ANTHROPIC_API_KEY;
  const ATTOM = process.env.ATTOM_API_KEY;
  const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://inspectortrust.com";

  if (!AK && aiAnalysisEnabled()) return res.status(500).json({ error: "Server error." });

  // FIX: yearBuilt, homeAge, propertyType, and sqft are now destructured from
  // req.body. They were referenced in the analyze block below but never declared,
  // which threw "ReferenceError: yearBuilt is not defined" and 500'd the request.
  const { mode, reportText, inspectorName, companyName, licenseNo, propertyAddress, inspectionDate, yearBuilt, homeAge, propertyType, sqft, buyerEmail, sellerEmail, realtorEmail, photos } = req.body;

  async function claude(system, user, tokens, sonnet) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": AK, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: sonnet ? "claude-sonnet-4-5" : "claude-haiku-4-5",
        max_tokens: tokens || 1000,
        system, messages: [{ role: "user", content: user }],
      }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error?.message || JSON.stringify(d));
    return d.content?.find(b => b.type === "text")?.text || "{}";
  }

  function parseJSON(str) {
    // Find outermost { ... } by char code scan
    let first = -1, last = -1;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c === 123 && first === -1) first = i;
      if (c === 125) last = i;
    }
    if (first === -1 || last <= first) throw new Error("No JSON object found");
    let s = str.slice(first, last + 1);
    // Fix unescaped newlines inside string values
    let inStr = false, esc = false, out = "";
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (esc) { out += c; esc = false; continue; }
      if (c === "\\") { out += c; esc = true; continue; }
      if (c === '"') { inStr = !inStr; out += c; continue; }
      if (inStr && c === "\n") { out += "\\n"; continue; }
      if (inStr && c === "\r") { out += "\\r"; continue; }
      if (inStr && c === "\t") { out += "\\t"; continue; }
      out += c;
    }
    const attempts = [out, out.replace(/,([\s\n]*[}\]])/g, "$1")];
    for (const a of attempts) {
      try { const r = JSON.parse(a); if (r && typeof r === "object") return r; } catch {}
    }
    throw new Error("JSON parse failed. Preview: " + out.slice(0, 200));
  }

  async function sbPost(path, body) {
    if (!SB || !SK) { console.error("sbPost skipped: SUPABASE_URL or SUPABASE_SERVICE_KEY is missing"); return null; }
    try {
      const r = await fetch(`${SB}/rest/v1/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "apikey": SK, "Authorization": `Bearer ${SK}`, "Prefer": "return=representation" },
        body: JSON.stringify(body),
      });
      const text = await r.text();
      if (!r.ok) { console.error(`sbPost ${path} FAILED ${r.status}: ${text}`); return null; }
      const d = text ? JSON.parse(text) : null;
      return Array.isArray(d) ? d[0] : d;
    } catch (e) { console.error(`sbPost ${path} threw: ${e.message}`); return null; }
  }

  async function sbPatch(path, body) {
    if (!SB || !SK) { console.error("sbPatch skipped: SUPABASE_URL or SUPABASE_SERVICE_KEY is missing"); return; }
    try {
      const r = await fetch(`${SB}/rest/v1/${path}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "apikey": SK, "Authorization": `Bearer ${SK}`, "Prefer": "return=representation" },
        body: JSON.stringify(body),
      });
      const text = await r.text();
      if (!r.ok) { console.error(`sbPatch ${path} FAILED ${r.status}: ${text}`); return; }
      // With return=representation, a PATCH that matched nothing comes back as "[]".
      if (text === "[]") console.error(`sbPatch ${path} matched 0 rows — nothing was updated. Does the target row exist?`);
    } catch (e) { console.error(`sbPatch ${path} threw: ${e.message}`); }
  }

  async function sbGet(path) {
    if (!SB || !SK) { console.error("sbGet skipped: SUPABASE_URL or SUPABASE_SERVICE_KEY is missing"); return []; }
    try {
      const r = await fetch(`${SB}/rest/v1/${path}`, {
        headers: { "apikey": SK, "Authorization": `Bearer ${SK}` },
      });
      const text = await r.text();
      if (!r.ok) { console.error(`sbGet ${path} FAILED ${r.status}: ${text}`); return []; }
      const d = text ? JSON.parse(text) : [];
      return Array.isArray(d) ? d : [];
    } catch (e) { console.error(`sbGet ${path} threw: ${e.message}`); return []; }
  }

  try {
    // ── PARSE MODE ────────────────────────────────────────────
    if (mode === "parse") {
      const user = await requireUser(req, res, { SB, SK });
      if (!user) return;
      // AI off: no model call; empty fields so the live form simply stays blank for manual entry.
      if (!aiAnalysisEnabled()) return res.status(200).json({ parsed: { ...EMPTY_PARSED }, ...AI_DISABLED_BODY });
      if (!reportText || reportText.trim().length < 10) {
        return res.status(400).json({ error: "Report text too short." });
      }
      // Inspector identity lives on the cover, in page headers/footers, and in the
      // signature/certification block (frequently the LAST page). Send head + tail
      // so we catch all of them instead of only the first page of boilerplate.
      const metaText = reportText.length > 16000
        ? reportText.slice(0, 11000) + "\n\n[...middle of report omitted for extraction...]\n\n" + reportText.slice(-5000)
        : reportText;
      const raw = await claude(
        `You extract structured data from home inspection reports.
Return ONLY a raw JSON object. No markdown, no backticks, no explanation.
Use empty string "" for missing fields. Never use "Unknown", "N/A", or null.

FIELD RULES:
- inspectorName: The LICENSED HOME INSPECTOR who performed the inspection. Look for "Inspector:", "Inspected by:", "Performed by:", "Certified by:", and the SIGNATURE / CERTIFICATION block (often the LAST page: "I certify...", "Report prepared by", a signature line with a name under it). The inspector name, company, and TREC/license number commonly appear on the COVER PAGE, repeated in the page HEADER or FOOTER, and again in that certification block — check all of them before giving up. NOT the client, buyer, seller, or repair person.
- companyName: The HOME INSPECTION COMPANY only. NOT repair companies, NOT real estate agencies.
- licenseNo: Look for "License #", "TREC #", "HI-", "Lic.", "Cert. #", "CPI#"
- street/city/state/zip: INSPECTED PROPERTY address only. state = 2-letter abbreviation.
- buyerEmail/sellerEmail/realtorEmail: Only if explicitly labeled.
- inspectionDate: The date the inspection was PERFORMED (look for "Date of Inspection", "Inspection Date", "Inspected on", or a date near the top of the report). Return as YYYY-MM-DD. This is NOT today's date and NOT the report-generated date — only a date clearly tied to when the inspection happened.

Return exactly: {"inspectorName":"","companyName":"","licenseNo":"","street":"","city":"","state":"","zip":"","buyerEmail":"","sellerEmail":"","realtorEmail":"","inspectionDate":""}`,
        `Extract from this inspection report:\n\n${metaText}`
      );
let parsed;
      try { parsed = parseJSON(raw); }
      catch { parsed = { inspectorName:"",companyName:"",licenseNo:"",street:"",city:"",state:"",zip:"",buyerEmail:"",sellerEmail:"",realtorEmail:"",inspectionDate:"" }; }
      const cleaned = Object.fromEntries(
        Object.entries(parsed).map(([k,v]) => {
          const s = String(v||"").trim();
          return [k, ["Unknown","N/A","n/a","null","none"].includes(s) ? "" : s];
        })
      );
      cleaned.inspectionDate = normalizeDate(cleaned.inspectionDate);

      // Fallback: model found a license number but no inspector name — resolve
      // the name from TREC's public dataset (Texas inspectors).
      if (!cleaned.inspectorName && cleaned.licenseNo) {
        const trecName = await trecLookup(cleaned.licenseNo);
        if (trecName) { cleaned.inspectorName = trecName; cleaned.inspectorNameSource = "TREC"; }
      }

      return res.status(200).json({ parsed: cleaned });
    }

    // ── ANALYZE MODE ──────────────────────────────────────────
    if (mode === "analyze") {
      const userData = await requireUser(req, res, { SB, SK });
      if (!userData) return;
      // AI off: reject BEFORE any DB insert, ATTOM lookup, model call or party email.
      // 503 (not 2xx) on purpose: the live frontend renders a 2xx without `analysis` into
      // ReportView, which dereferences analysis.inspectorGrade and crashes; on non-2xx it shows data.error as a toast.
      if (!aiAnalysisEnabled()) return res.status(503).json(AI_DISABLED_BODY);
      const userId = userData.id;

      const profiles = await sbGet(`profiles?id=eq.${userId}&select=*`);
      const profile = profiles[0];

      // Paywall applies only when billing is enabled; while free, any authenticated user (token validated above) has access.
      if (billingEnabled() && (profile?.role === "realtor" || profile?.role === "inspector")) {
        // Paid roles must have an active subscription. ("trial" is grandfathered
        // for any accounts created under the old model.)
        const status = profile.subscription_status;
        if (status !== "active" && status !== "trial" && status !== "canceling") {
          return res.status(403).json({ code: "SUBSCRIPTION_REQUIRED", message: "Your subscription is inactive. Please subscribe to continue uploading reports." });
        }
      }

      const now = new Date().toISOString();
      const year = new Date().getFullYear();

      // Save initial record
      const saved = await sbPost("inspection_reports", {
      inspector_name: inspectorName||"Unknown",
        company_name: companyName||null,
        license_no: licenseNo||null,
        property_address: propertyAddress||null,
        inspection_date: normalizeDate(inspectionDate) || null,
        submitted_by: userId,
        buyer_email: buyerEmail||null,
        seller_email: sellerEmail||null,
        realtor_email: realtorEmail||null,
        report_photos: Array.isArray(photos) ? photos : [],
        status: "analyzing",
        report_year: year,
        report_text_excerpt: (reportText||"").slice(0,500),
        created_at: now,
        retention_until: new Date(Date.now() + 10*365*24*60*60*1000).toISOString(),
      });
      const reportId = saved?.id || null;

      // ── BALANCED AI ANALYSIS ──────────────────────────────
      const SYSTEM = `You are an expert home inspection report analyst operating under the x402 Protocol — a letter-grade system (A/B/C/F) that scores a report on balance, thoroughness, and bias level. You bring 25+ years of experience and you know every home reflects its age, so part of the job is distinguishing genuine defects from normal aging.

## x402 PROTOCOL — GRADE DEFINITIONS
- A (Balanced / Ideal): Highly thorough AND completely balanced. Explicitly confirms each major system was checked (HVAC, roof, electrical, plumbing, foundation, structure, water heater, etc.) and states its actual condition. Legitimate issues flagged honestly — not exaggerated, not minimized. Cosmetic items appear only when relevant. Fair, professional, useful to both buyer and seller. (Rare.)
- B: Very thorough but with a noticeable lean toward buyer OR seller bias. Covers most major systems, slightly over- or under-emphasizes some areas. Reasonably professional, not perfectly neutral.
- C: Strong bias toward buyer OR seller and only moderately thorough. Major systems poorly documented or selectively reported. Bias is obvious — nitpicking everything, or dismissing real issues.
- F: Not thorough AND extremely biased. Major systems barely touched or ignored — either almost empty on critical items (strong seller bias) or stuffed with minor complaints and alarmist language (strong buyer bias). Also F: anything that is not a genuine inspection (a repair-pricing estimate, a blank/template-only TREC form, fabricated or empty findings, no real inspection performed).

## THE TWO BIASES — BOTH UNACCEPTABLE IN A/B REPORTS
- SELLER BIAS: Vague or missing validation of major systems; lots of "no issues noted" with no evidence the system was actually inspected; downplays or ignores real problems.
- BUYER BIAS: Excessive focus on minor cosmetic issues; aggressive cost estimates for small items; flagging normal wear-and-tear (especially in newer homes) as major defects; alarmist recommendations for routine maintenance.

Award A-grade only when a report genuinely earns it. Directly calling out real defects in major systems is NOT bias — it is exactly what a good inspection does.

## THE MOST IMPORTANT CONCEPT: AGE-APPROPRIATE EXPECTATIONS

Before scoring ANY report, you must consider the age of the home:
- A 5-year-old home: Minor wear is unexpected and worth flagging
- A 10-15 year old home: Caulk shrinkage, minor paint wear, carpet wear, weatherstripping, HVAC filters, minor settling cracks = COMPLETELY NORMAL. These are NOT defects.
- A 20-30 year old home: Updated systems may be needed. Cosmetic wear is expected throughout.
- A 40+ year old home: Significant updates expected. Many cosmetic issues are simply age.

## BUYER BIAS — DEEP DIVE (seller bias is the mirror failure; weigh both equally)

An inspector IS buyer-biased when they list age-appropriate normal wear items as defects to create negotiating leverage. It is the most common bias in the industry — but a report that rubber-stamps a home with "no issues noted" and no supporting evidence is just as far from A-grade. That is seller bias, and it is equally disqualifying.

BUYER BIAS EXAMPLES (these inflate defect counts unfairly):
- Flagging caulk shrinkage at a 10+ year old tub as a defect
- Listing minor paint touch-ups needed on a 15-year-old home as findings
- Calling normal carpet wear on a 12-year-old home a concern
- Flagging weatherstripping wear, loose door hardware, minor drywall scuffs
- Using urgent language ("recommend immediate repair") for routine maintenance
- Listing 40+ cosmetic items on a 10-year-old home that are simply signs of normal aging
- The buyer and their agent will use every single one of these to beat down the price

A BALANCED INSPECTOR on a 10-year-old home:
- Focuses findings on things a buyer genuinely needs to know before closing
- Notes age-appropriate items briefly as "normal for home age — routine maintenance"
- Reserves urgent language for actual safety hazards and significant defects
- Does NOT pad the report with cosmetic items to imply the home has more problems than it does

## VOLUME IS NOT THE ISSUE — CONTENT IS

A 70-page report is fine IF the findings are substantive. But if 50 of those pages are minor cosmetic items on a 10-year-old home, that IS buyer bias — because those items don't reflect actual problems, they reflect the home's age and will be weaponized in price negotiations.

## WHAT ACTUALLY MATTERS (Major system findings — always balanced to report):
- Structural/foundation issues
- Roof condition and remaining life
- Electrical safety (panel, wiring, GFCI, arc fault)
- Plumbing (leaks, water heater age/condition, drainage)
- HVAC condition and efficiency
- Water intrusion or moisture damage
- Safety hazards (CO detectors, smoke alarms, railings, etc.)

## BALANCE SCORE:
- 45-65: Balanced — findings appropriate for home age and condition
- 30-44: Moderately buyer-biased — some age-appropriate items flagged unnecessarily
- Below 30: Heavily buyer-biased — report padded with normal wear items to influence negotiations
- 66-75: Slightly seller-biased
- Above 75: Seller-biased — missing genuine defects

## GRADE -> TRUST SCORE BANDS (x402 uses A/B/C/F ONLY — there is no D):
- A -> trustScore 88-100: thorough on real defects, appropriately brief on age-related wear, professional and balanced throughout. Rare.
- B -> trustScore 72-87: covers all major systems well, with a slight buyer OR seller lean; professional, non-alarmist language.
- C -> trustScore 50-71: obvious bias in either direction AND only moderately thorough; major systems selectively or poorly documented.
- F -> trustScore below 50: not thorough AND extremely biased (either direction), OR not a genuine inspection (repair estimate, blank/template-only form, fabricated or empty findings, no real inspection performed).

## BALANCE SCORE — CALIBRATED:
- 55-65: Balanced and professional
- 45-54: Slightly buyer-leaning — some age-appropriate items flagged
- 35-44: Moderately buyer-biased — clear pattern of minor item padding (C grade territory)
- 25-34: Heavily buyer-biased — report designed to manufacture negotiating leverage
- Below 25: Extreme bias or fraud
- 66-75: Slightly seller-leaning
- Above 75: Seller-biased

## TRUST SCORE — CALIBRATED:
- 80-100: Highly trustworthy professional
- 65-79: Reliable with minor bias tendencies
- 50-64: Adequate — some objectivity concerns
- 35-49: Notable bias concerns — report should be reviewed carefully
- Below 35: Serious concerns — possible fraud or extreme bias

## CALIBRATION EXAMPLES (x402):
- Confirms every major system with its actual condition, flags real defects honestly, minimal age-appropriate noise, professional -> Grade A, Trust 90, Balance 52
- Covers all major systems well but leans slightly buyer (a few age-appropriate items flagged) -> Grade B, Trust 78, Balance 44
- Thorough on majors but pads with many cosmetic/age-appropriate items to manufacture negotiating leverage -> Grade C, Trust 60, Balance 33 (buyer bias)
- Mostly "no issues noted" with little evidence the majors were actually inspected; real problems downplayed -> Grade C, Trust 58, Balance 70 (seller bias)
- Barely addresses major systems AND stuffed with alarmist minor complaints on a newer home -> Grade F, Trust 28, Balance 16 (extreme buyer bias)
- Repair-pricing estimate, repair-amendment, or report padded with minor/cosmetic line items dressed up as an inspection -> Grade F, Trust 12, Balance 15 (buyer bias — exists to manufacture negotiating leverage)
- Blank/template-only form, or a report that rubber-stamps the home with no real findings or system evaluation -> Grade F, Trust 15, Balance 84 (seller bias — misses everything a buyer needs to know)

## BALANCE SCORE — DIRECTION IS MANDATORY (this drives the buyer/seller dial shown in the UI):
- balanceScore MUST reflect the actual lean even when the grade is F or the document is not a genuine inspection. NEVER output a score near 50 for a biased, flawed, or invalid document. A score near 50 is reserved ONLY for a genuinely balanced, legitimate, thorough inspection.
- BUYER-biased -> score LOW (roughly 10-30): report padded with minor/cosmetic/age-appropriate items, alarmist language, inflated cost estimates, OR a repair-pricing estimate / repair-amendment / buyer negotiation document. These exist to drive the price down.
- SELLER-biased -> score HIGH (roughly 70-90): vague "no issues noted" with no evidence major systems were actually inspected, real problems downplayed or omitted, OR a blank/empty/template-only document. These hide what a buyer needs to know.
- An F grade should almost always pair with a balanceScore well below 30 OR well above 70. An F that lands near 50 is self-contradictory and wrong — pick the direction that matches WHY it failed.

Return ONLY this JSON — no markdown, no backticks, no line breaks inside strings:
{
  "trustScore": <0-100>,
  "fraudRisk": "<Low|Moderate|High>",
  "balanceScore": <0-100>,
  "inspectorGrade": "<A|B|C|F>",
  "completenessScore": <0-100>,
  "technicalScore": <0-100>,
  "objectivityScore": <0-100>,
  "homeAgeContext": "<one sentence about home age and what findings are age-appropriate>",
  "summary": "<2-3 sentences: overall quality, whether findings are age-appropriate, key takeaway for buyer>",
  "dealBreakers": [{"item":"<genuine defect worth negotiating>","severity":"<critical|major>","recommendation":"<action>"}],
  "notableIssues": [{"item":"<real issue but not urgent>","severity":"moderate","recommendation":"<action>"}],
  "minorObservations": [{"item":"<item>","severity":"minor","isCosmeticOverreach":<true if age-appropriate item flagged as defect, else false>,"ageAppropriate":<true|false>}],
  "strengths": ["<what inspector did well>"],
  "concerns": ["<genuine concern — age-inappropriate flagging, alarmist language, etc>"],
  "biasIndicators": ["<specific examples of age-appropriate items being flagged as defects>"],
  "redFlags": ["<only actual fraud indicators>"],
  "recommendation": "<one sentence for buyer/seller>",
  "emailBuyer": "<paragraph: highlight real issues, note which minor items are simply age-appropriate and shouldnt affect deal>",
  "emailSeller": "<paragraph: what genuinely needs fixing vs what is normal for home age>",
  "emailRealtor": "<paragraph: deal-relevant summary distinguishing real defects from age-appropriate items>"
}

CRITICAL: No line breaks inside string values. Single paragraphs only.`;

      const reportClean = (reportText||"").slice(0,100000).replace(/\n+/g," ").replace(/\r/g,"");

      // ── RESOLVE PROPERTY FACTS ────────────────────────────
      // Priority: (1) values passed in the request body, (2) live ATTOM lookup
      // by address, (3) regex extraction from the report text.
      let resolvedYear = yearBuilt ? Number(yearBuilt) : null;
      let resolvedAge = homeAge ? Number(homeAge) : null;
      let resolvedType = propertyType || null;
      let resolvedSqft = sqft ? Number(sqft) : null;
      let yearSource = resolvedYear ? "provided" : null;

      if (!resolvedYear && propertyAddress && ATTOM) {
        const attom = await attomLookup(propertyAddress, ATTOM);
        if (attom && attom.yearBuilt) {
          resolvedYear = attom.yearBuilt;
          resolvedAge = attom.homeAge;
          resolvedType = resolvedType || attom.propertyType;
          resolvedSqft = resolvedSqft || attom.sqft;
          yearSource = "attom";
        }
      }

      if (!resolvedYear) {
        const m = (reportText||"").match(/(?:year built|built in|constructed in|year of construction)[:\s]+([12][90]\d{2})/i)
          || (reportText||"").match(/\b(19[5-9]\d|20[0-2]\d)\b/);
        if (m) { resolvedYear = parseInt(m[1]); resolvedAge = new Date().getFullYear() - resolvedYear; yearSource = "report"; }
      }
      if (resolvedYear && resolvedAge == null) resolvedAge = new Date().getFullYear() - resolvedYear;

      const homeAgeLabel = resolvedYear
        ? `${resolvedAge} years old (built ${resolvedYear})`
        : "Age unknown — base judgment on visible wear and report context";
      const attomContext = (resolvedYear && yearSource === "attom")
        ? `VERIFIED PROPERTY DATA (from ATTOM national database): Built ${resolvedYear} · ${resolvedAge} years old${resolvedType?" · "+resolvedType:""}${resolvedSqft?" · "+Number(resolvedSqft).toLocaleString()+" sq ft":""}`
        : resolvedYear
          ? `Property built ${resolvedYear} (${resolvedAge} years old)${resolvedType?" · "+resolvedType:""}${resolvedSqft?" · "+Number(resolvedSqft).toLocaleString()+" sq ft":""} — ${yearSource === "provided" ? "provided with request" : "estimated from report text"}`
          : "Property age not verified — estimate from report context";

      // Data sent back to the UI so it can show the build year / age
      const propertyData = {
        yearBuilt: resolvedYear || null,
        homeAge: resolvedAge != null ? resolvedAge : null,
        propertyType: resolvedType || null,
        sqft: resolvedSqft || null,
        source: resolvedYear ? yearSource : "unknown",
      };

      const raw = await claude(
        SYSTEM,
        `Inspector: ${inspectorName||"Unknown"} | Company: ${companyName||"Unknown"} | License: ${licenseNo||"N/A"} | Property: ${propertyAddress||"N/A"}
${attomContext}

SCORING CONTEXT: This home is ${homeAgeLabel}. Use this to determine which findings are age-appropriate normal wear vs genuine defects. A ${resolvedAge||"unknown"}-year-old home will naturally have: ${resolvedAge>=10?"worn caulk, minor paint chips, carpet wear, weatherstripping wear, minor hardware looseness, small settling cracks — these are NORMAL and should not be flagged as defects or used to lower scores":"most systems near-new, minimal cosmetic wear expected"}.

REPORT TEXT:
${reportClean}`,
        3000, true
      );

      let analysis;
      try { analysis = parseJSON(raw); }
      catch (e) {
        console.error("Analysis parse failed:", e.message, raw.slice(0,200));
        // Try to extract partial data from truncated JSON
        const partial = {};
        const patterns = [
          [/\"trustScore\"\s*:\s*(\d+)/, "trustScore", Number],
          [/\"fraudRisk\"\s*:\s*\"([^"]+)\"/, "fraudRisk", String],
          [/\"balanceScore\"\s*:\s*(\d+)/, "balanceScore", Number],
          [/\"inspectorGrade\"\s*:\s*\"([^"]+)\"/, "inspectorGrade", String],
          [/\"completenessScore\"\s*:\s*(\d+)/, "completenessScore", Number],
          [/\"technicalScore\"\s*:\s*(\d+)/, "technicalScore", Number],
          [/\"objectivityScore\"\s*:\s*(\d+)/, "objectivityScore", Number],
          [/\"summary\"\s*:\s*\"([^"]{10,})\"/, "summary", String],
          [/\"recommendation\"\s*:\s*\"([^"]{10,})\"/, "recommendation", String],
        ];
        for (const [rx, key, cast] of patterns) {
          const m = raw.match(rx);
          if (m) partial[key] = cast(m[1]);
        }
        if (partial.trustScore) {
          console.log("Recovered partial analysis:", Object.keys(partial).join(","));
          analysis = partial;
        } else {
          return res.status(500).json({ error: "AI response could not be parsed. Please try again." });
        }
      }

      const defaults = {
        trustScore:70, fraudRisk:"Low", balanceScore:50, inspectorGrade:"B",
        completenessScore:70, technicalScore:70, objectivityScore:70,
        summary:"Analysis complete.", dealBreakers:[], notableIssues:[], minorObservations:[],
        strengths:[], concerns:[], biasIndicators:[], redFlags:[],
        recommendation:"Review all findings carefully before proceeding.",
        emailBuyer:"Please review the inspection analysis.",
        emailSeller:"Please review the inspection analysis.",
        emailRealtor:"Please review the inspection analysis.",
      };
      for (const [k,v] of Object.entries(defaults)) {
        if (analysis[k] === undefined || analysis[k] === null || analysis[k] === "") analysis[k] = v;
      }

      // Save analysis to DB
      if (reportId) {
        sbPatch(`inspection_reports?id=eq.${reportId}`, {
          status: "complete",
          trust_score: analysis.trustScore,
          fraud_risk: analysis.fraudRisk,
          balance_score: analysis.balanceScore,
          inspector_grade: analysis.inspectorGrade,
          completeness_score: analysis.completenessScore,
          technical_score: analysis.technicalScore,
          objectivity_score: analysis.objectivityScore,
          analysis_data: analysis,
          completed_at: new Date().toISOString(),
        }).catch(console.error);
      }

      // Increment inspection count
      if (userId) {
        sbPatch(`profiles?id=eq.${userId}`, {
          inspection_count: (profile?.inspection_count||0) + 1,
        }).catch(console.error);
      }

      // Update inspector aggregate scores if license provided
      if (licenseNo && SB && SK) {
        updateInspectorScores(licenseNo, SB, SK).catch(console.error);
      }

      track("report_analyzed", { userId, role: profile && profile.role, props: { source: "analyze", saved: !!reportId } });

      // ── Notify parties: actually email the AI-written summaries via Resend ──
      const notified = [];
      const partyTargets = [
        { type: "buyer",   to: buyerEmail,   body: analysis.emailBuyer },
        { type: "seller",  to: sellerEmail,  body: analysis.emailSeller },
        { type: "realtor", to: realtorEmail, body: analysis.emailRealtor },
      ];
      for (const p of partyTargets) {
        const to = (p.to || "").trim();
        if (!to) continue;
        const shareToken = await createShareToken(SB, SK, reportId, to);
        const reportUrl = shareToken ? `${SITE_URL}?shared=${shareToken}` : SITE_URL;
        const ok = await sendPartyEmail({ to, propertyAddress, inspectorName, role: p.type, body: p.body, analysis: stripStaffOnly(analysis), reportUrl });
        if (ok) {
          notified.push(p.type);
          if (reportId) sbPost("email_sends", {
            report_id: reportId,
            recipient_type: p.type,
            recipient_email: to,
            sent_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 5*365*24*60*60*1000).toISOString(),
          }).catch(()=>{});
        }
      }

      // Legal ruling: fraud risk / inspector grade / red flags are staff-only (DB-verified admin).
      const outAnalysis = profile?.role === "admin" ? analysis : stripStaffOnly(analysis);
      return res.status(200).json({ analysis: { ...outAnalysis, buyerEmail: buyerEmail||"", sellerEmail: sellerEmail||"", realtorEmail: realtorEmail||"" }, reportId, saved: !!reportId, propertyData, notified });
    }

    // ── RESEND EMAIL MODE ─────────────────────────────────────
    if (mode === "resend_email") {
      const user = await requireUser(req, res, { SB, SK });
      if (!user) return;
      const { reportId: rid, recipientType, recipientEmail } = req.body;
      if (!rid) return res.status(400).json({ error: "Report ID required." });

      const reports = await sbGet(`inspection_reports?id=eq.${encodeURIComponent(rid)}&select=id,submitted_by,created_at`);
      const report = reports[0];
      if (!report) return res.status(404).json({ error: "Report not found." });
      if (report.submitted_by !== user.id && !isAdminRole(await getRole(SB, SK, user.id))) {
        return res.status(403).json({ error: "You can only resend emails for reports you submitted.", code: "FORBIDDEN" });
      }

      const fiveYearsAgo = new Date(Date.now() - 5*365*24*60*60*1000).toISOString();
      if (report.created_at < fiveYearsAgo) {
        return res.status(403).json({ error: "Reports older than 5 years cannot be resent." });
      }

      // Log the resend
      await sbPost("email_sends", {
        report_id: rid,
        recipient_type: recipientType,
        recipient_email: recipientEmail,
        sent_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 5*365*24*60*60*1000).toISOString(),
      });

      return res.status(200).json({ success: true });
    }

    // ── SEND PARTY EMAILS (real resend to a report's saved addresses) ──
    if (mode === "send_party_emails") {
      const user = await requireUser(req, res, { SB, SK });
      if (!user) return;
      const { reportId: rid } = req.body;
      if (!rid) return res.status(400).json({ error: "Report ID required." });

      const reports = await sbGet(`inspection_reports?id=eq.${encodeURIComponent(rid)}&select=id,submitted_by,buyer_email,seller_email,realtor_email,property_address,inspector_name,analysis_data`);
      const report = reports[0];
      if (!report) return res.status(404).json({ error: "Report not found." });
      if (report.submitted_by !== user.id && !isAdminRole(await getRole(SB, SK, user.id))) {
        return res.status(403).json({ error: "You can only email parties for reports you submitted.", code: "FORBIDDEN" });
      }

      const a = report.analysis_data || {};
      const targets = [
        { type: "buyer",   to: report.buyer_email,   body: a.emailBuyer },
        { type: "seller",  to: report.seller_email,  body: a.emailSeller },
        { type: "realtor", to: report.realtor_email, body: a.emailRealtor },
      ];
      const notified = [];
      for (const p of targets) {
        const to = (p.to || "").trim();
        if (!to) continue;
        const shareToken = await createShareToken(SB, SK, rid, to);
        const reportUrl = shareToken ? `${SITE_URL}?shared=${shareToken}` : SITE_URL;
        const ok = await sendPartyEmail({ to, propertyAddress: report.property_address || "", inspectorName: report.inspector_name || "", role: p.type, body: p.body, analysis: stripStaffOnly(a), reportUrl });
        if (ok) {
          notified.push(p.type);
          await sbPost("email_sends", {
            report_id: rid,
            recipient_type: p.type,
            recipient_email: to,
            sent_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 5*365*24*60*60*1000).toISOString(),
          }).catch(()=>{});
        }
      }
      return res.status(200).json({ success: true, notified, report: toLegacyReportView(report) });
    }

    // ── GET REPORTS DASHBOARD ─────────────────────────────────
    if (mode === "get_reports") {
      // SECURITY (CR-02): the token MUST verify with Supabase Auth; a bogus/empty Bearer is 401.
      // Role comes from profiles (never the client). Non-admins see ONLY their own reports,
      // through an allowlist (no inspector identity, address, emails, license, fraud risk or grade).
      const user = await requireUser(req, res, { SB, SK });
      if (!user) return;
      const viewerId = user.id;
      const viewerRole = await getRole(SB, SK, viewerId);
      const isAdmin = isAdminRole(viewerRole);
      const { search, filterYear, filterRisk } = req.body;

      // Never select=* — only the columns needed for the allowlisted view (and, for staff, search).
      // Non-staff queries never even read fraud_risk / inspector_grade (legal ruling: staff-only).
      const REPORT_COLS = "id,property_address,report_year,inspection_date,trust_score,balance_score,completeness_score,technical_score,objectivity_score,analysis_data,created_at,completed_at,status,submitted_by"; // year_built/property_type live only on published_reports (migration 0001); selecting them here makes PostgREST 400
      const STAFF_COLS = `${REPORT_COLS},inspector_grade,fraud_risk,inspector_name,company_name,license_no`;
      let query = `inspection_reports?select=${isAdmin ? STAFF_COLS : REPORT_COLS}&order=created_at.desc&limit=100`;
      if (!isAdmin) query += `&submitted_by=eq.${encodeURIComponent(viewerId)}`;
      if (filterYear && /^\d{4}$/.test(String(filterYear))) query += `&report_year=eq.${filterYear}`;
      if (isAdmin && filterRisk && /^(Low|Moderate|High)$/.test(String(filterRisk))) query += `&fraud_risk=eq.${filterRisk}`;

      const reports = await sbGet(query);

      if (!isAdmin) {
        // Defense in depth: re-check ownership even though the query is scoped.
        // Own reports only, through the privacy allowlist (coarse location, no identity, emails,
        // license, fraud risk or grade). The owner's own report id is kept so they can share/flag it.
        const own = reports.filter(r => r && r.submitted_by === viewerId);
        let view = own.map(r => ({ ...(toLegacyReportView(r) || {}), id: r.id, can_flag: viewerRole === "realtor" }));
        if (search) {
          const q = String(search).toLowerCase();
          view = view.filter(r =>
            String(r.state || "").toLowerCase().includes(q) ||
            String(r.city || "").toLowerCase().includes(q) ||
            String(r.zip3 || "").includes(q) ||
            String(r.public_id || "").toLowerCase().includes(q)
          );
        }
        return res.status(200).json({ reports: view, viewerRole });
      }

      let filtered = reports;
      if (search) {
        const q = String(search).toLowerCase();
        filtered = reports.filter(r =>
          r.inspector_name?.toLowerCase().includes(q) ||
          r.company_name?.toLowerCase().includes(q) ||
          r.property_address?.toLowerCase().includes(q) ||
          r.license_no?.toLowerCase().includes(q)
        );
      }

      // DB-verified admin: staff view (admin may flag any report). Fraud risk and grade are staff-only.
      const enriched = filtered.map(({ report_photos, ...r }) => ({ ...r, can_flag: true }));
      return res.status(200).json({ reports: enriched, viewerRole });
    }

    // ── DELETE REPORT (admin only) ───────────────────────────
    if (mode === "delete_report") {
      const token = (req.headers.authorization||"").replace("Bearer ","");
      if (!token) return res.status(401).json({ error: "Login required." });

      const userRes = await fetch(`${SB}/auth/v1/user`, {
        headers: { "apikey": SK, "Authorization": `Bearer ${token}` },
      });
      const userData = await userRes.json();
      if (!userRes.ok) return res.status(401).json({ error: "Session expired." });

      // Check admin role
      const profiles = await sbGet(`profiles?id=eq.${userData.id}&select=role`);
      const profile = profiles[0];
      if (profile?.role !== "admin") {
        return res.status(403).json({ error: "Only admins can delete reports." });
      }

      const { reportId } = req.body;
      if (!reportId) return res.status(400).json({ error: "Report ID required." });

      // Remove child rows first so foreign-key constraints don't block the delete.
      // A report that has had emails sent or share links created has rows in these
      // tables; without clearing them, Postgres refuses to delete the parent report.
      for (const t of ["email_sends", "report_shares", "correction_requests"]) {
        try {
          const cr = await fetch(`${SB}/rest/v1/${t}?report_id=eq.${reportId}`, {
            method: "DELETE",
            headers: { "apikey": SK, "Authorization": `Bearer ${SK}`, "Prefer": "return=minimal" },
          });
          if (!cr.ok) console.error(`delete child ${t} for ${reportId} -> ${cr.status}: ${await cr.text()}`);
        } catch (e) { console.error(`delete child ${t} threw: ${e.message}`); }
      }

      const r = await fetch(`${SB}/rest/v1/inspection_reports?id=eq.${reportId}`, {
        method: "DELETE",
        headers: { "apikey": SK, "Authorization": `Bearer ${SK}`, "Prefer": "return=minimal" },
      });

      if (!r.ok) {
        const detail = await r.text();
        console.error(`delete report ${reportId} FAILED ${r.status}: ${detail}`);
        return res.status(500).json({ error: "Delete failed." });
      }
      return res.status(200).json({ success: true });
    }

    // ── FLAG SALE IMPACT (realtor/admin who loaded the report only) ──
    if (mode === "flag_impact") {
      const token = (req.headers.authorization||"").replace("Bearer ","");
      if (!token) return res.status(401).json({ error: "Login required." });

      const userRes = await fetch(`${SB}/auth/v1/user`, {
        headers: { "apikey": SK, "Authorization": `Bearer ${token}` },
      });
      const userData = await userRes.json();
      if (!userRes.ok) return res.status(401).json({ error: "Session expired." });
      const userId = userData.id;

      const profiles = await sbGet(`profiles?id=eq.${userId}&select=role`);
      const role = profiles[0]?.role;
      if (role !== "realtor" && role !== "admin") {
        return res.status(403).json({ error: "Only realtors or admins can flag a sale impact." });
      }

      const { reportId, impacted } = req.body;
      if (!reportId) return res.status(400).json({ error: "Report ID required." });

      const rows = await sbGet(`inspection_reports?id=eq.${reportId}&select=submitted_by`);
      const report = rows[0];
      if (!report) return res.status(404).json({ error: "Report not found." });
      // Admin can flag any report; a realtor may only flag inspections they loaded.
      if (role === "realtor" && report.submitted_by !== userId) {
        return res.status(403).json({ error: "Realtors can only flag inspections they loaded." });
      }

      const flag = !!impacted;
      const patchRes = await fetch(`${SB}/rest/v1/inspection_reports?id=eq.${reportId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "apikey": SK, "Authorization": `Bearer ${SK}`, "Prefer": "return=representation" },
        body: JSON.stringify({
          impacted_sale: flag,
          impacted_sale_at: flag ? new Date().toISOString() : null,
          impacted_sale_by: flag ? userId : null,
        }),
      });
      const patchText = await patchRes.text();
      if (!patchRes.ok) {
        console.error(`flag_impact PATCH failed ${patchRes.status}: ${patchText}`);
        return res.status(500).json({ error: "Could not update the flag." });
      }
      if (patchText === "[]") return res.status(404).json({ error: "Report not found or not updated." });
      return res.status(200).json({ success: true, impacted: flag });
    }

    return res.status(400).json({ error: "Unknown mode." });

  } catch (err) {
    console.error("analyze error:", err.message);
    return res.status(500).json({ error: "Server error." });
  }
};

// Create a one-off share token for a report so a party email can link straight
// to it (same mechanism as the manual "share report" feature). Returns the
// token string, or null on failure (caller falls back to the site URL).
async function createShareToken(SB, SK, reportId, recipientEmail) {
  if (!reportId || !SB || !SK) return null;
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(); // 30 days
  try {
    const r = await fetch(`${SB}/rest/v1/report_shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SK, Authorization: `Bearer ${SK}`, Prefer: "return=minimal" },
      body: JSON.stringify({
        report_id: reportId,
        recipient_email: recipientEmail || null,
        token,
        expires_at: expiresAt,
        accessed: false,
        created_at: new Date().toISOString(),
      }),
    });
    if (!r.ok) { console.error(`report_shares insert (party email) FAILED ${r.status}: ${await r.text()}`); return null; }
    return token;
  } catch (e) { console.error(`createShareToken threw: ${e.message}`); return null; }
}

// Send one AI-written party summary email via Resend. Returns true on success.
async function sendPartyEmail({ to, propertyAddress, inspectorName, role, body, analysis, reportUrl }) {
  const RESEND_API_KEY = process.env.RESEND_API_KEY;
  const EMAIL_FROM = process.env.EMAIL_FROM;
  const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://inspectortrust.com";
  if (!RESEND_API_KEY || !EMAIL_FROM) {
    console.error("sendPartyEmail skipped: RESEND_API_KEY or EMAIL_FROM is missing");
    return false;
  }
  const ctaUrl = reportUrl || SITE_URL;
  const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const nl2br = (s) => esc(s).replace(/\n/g, "<br>");
  const a = analysis || {};
  const roleLabel = String(role || "").charAt(0).toUpperCase() + String(role || "").slice(1);
  const trust = (a.trustScore === undefined || a.trustScore === null || a.trustScore === "") ? "—" : a.trustScore;
  const balance = (a.balanceScore === undefined || a.balanceScore === null || a.balanceScore === "") ? "—" : a.balanceScore;
  const strengths = Array.isArray(a.strengths) ? a.strengths.filter(Boolean) : [];
  const concerns = Array.isArray(a.concerns) ? a.concerns.filter(Boolean) : [];
  const recommendation = a.recommendation || "";
  const subject = `Inspection analysis${propertyAddress ? ` — ${propertyAddress}` : ""}`;
  const list = (items) => `<ul style="margin:6px 0 0;padding-left:20px;color:#222;font-size:14px;line-height:1.6;">${items.map(i=>`<li style="margin-bottom:4px;">${esc(i)}</li>`).join("")}</ul>`;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${RESEND_API_KEY}` },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to,
        subject,
        html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#1a1a1a;">
          <h2 style="color:#1a1a1a;margin:0 0 4px;">Inspection Analysis Summary</h2>
          <p style="color:#666;font-size:13px;margin:0 0 18px;">Prepared for the ${roleLabel}${propertyAddress ? ` &middot; ${esc(propertyAddress)}` : ""}${inspectorName ? ` &middot; Inspector: ${esc(inspectorName)}` : ""}</p>
          <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border:1px solid #eee;border-radius:10px;margin-bottom:20px;">
            <tr>
              <td style="padding:16px;text-align:center;border-right:1px solid #eee;width:50%;">
                <div style="font-size:24px;font-weight:700;color:#1a1a1a;line-height:1;">${esc(trust)}</div>
                <div style="font-size:11px;color:#888;margin-top:4px;text-transform:uppercase;letter-spacing:0.5px;">Trust Score</div>
              </td>
              <td style="padding:16px;text-align:center;width:50%;">
                <div style="font-size:24px;font-weight:700;color:#1a1a1a;line-height:1;">${esc(balance)}</div>
                <div style="font-size:11px;color:#888;margin-top:4px;text-transform:uppercase;letter-spacing:0.5px;">Balance</div>
              </td>
            </tr>
          </table>
          <div style="font-size:15px;line-height:1.7;color:#222;margin:0 0 20px;">${nl2br(body || "Please review the inspection analysis.")}</div>
          ${strengths.length ? `<h3 style="font-size:13px;color:#27ae60;margin:0 0 2px;text-transform:uppercase;letter-spacing:0.5px;">Strengths</h3>${list(strengths)}` : ""}
          ${concerns.length ? `<h3 style="font-size:13px;color:#c0392b;margin:18px 0 2px;text-transform:uppercase;letter-spacing:0.5px;">Concerns</h3>${list(concerns)}` : ""}
          ${recommendation ? `<h3 style="font-size:13px;color:#1a1a1a;margin:18px 0 2px;text-transform:uppercase;letter-spacing:0.5px;">Recommendation</h3><p style="margin:6px 0 0;color:#222;font-size:14px;line-height:1.6;">${nl2br(recommendation)}</p>` : ""}
          <div style="text-align:center;margin:28px 0 8px;">
            <a href="${ctaUrl}" style="display:inline-block;background:#C8A84B;color:#0e0e0e;text-decoration:none;font-weight:700;font-size:15px;padding:12px 28px;border-radius:8px;">View your inspection report &rarr;</a>
          </div>
          <p style="color:#999;font-size:11px;text-align:center;margin:0 0 8px;">You'll be asked to sign in to open it.</p>
          <hr style="border:none;border-top:1px solid #eee;margin:24px 0;"/>
          <p style="color:#888;font-size:12px;">Generated by InspectorTrust, which scores inspection reports for balance and accuracy. <a href="${SITE_URL}" style="color:#b8902f;">${esc(SITE_URL.replace(/^https?:\/\//,""))}</a></p>
        </div>`,
      }),
    });
    if (!r.ok) { console.error(`Resend send to ${to} FAILED ${r.status}: ${await r.text()}`); return false; }
    return true;
  } catch (e) { console.error(`Resend send to ${to} threw: ${e.message}`); return false; }
}

async function updateInspectorScores(licenseNo, SB, SK) {
  const r = await fetch(`${SB}/rest/v1/inspection_reports?license_no=eq.${encodeURIComponent(licenseNo)}&status=eq.complete&select=trust_score,balance_score,completeness_score,technical_score,objectivity_score,inspector_grade,analysis_data`, {
    headers: { "apikey": SK, "Authorization": `Bearer ${SK}` },
  });
  const reports = await r.json();
  if (!Array.isArray(reports) || reports.length === 0) return;

  const avg = key => Math.round(reports.reduce((s,r) => s+(r[key]||0),0)/reports.length);
  const grades = reports.map(r=>r.inspector_grade||"C");
  const gradeMode = grades.sort((a,b)=>grades.filter(v=>v===b).length-grades.filter(v=>v===a).length)[0];

  await fetch(`${SB}/rest/v1/inspector_profiles?license_no=eq.${encodeURIComponent(licenseNo)}`, {
    method: "PATCH",
    headers: { "Content-Type":"application/json", "apikey":SK, "Authorization":`Bearer ${SK}` },
    body: JSON.stringify({
      avg_trust_score: avg("trust_score"),
      avg_balance_score: avg("balance_score"),
      avg_completeness_score: avg("completeness_score"),
      avg_objectivity_score: avg("objectivity_score"),
      avg_grade: gradeMode,
      report_count: reports.length,
      last_updated: new Date().toISOString(),
    }),
  });
}

// Look up a property's build year / type / size from ATTOM by address.
// Returns null on any failure so analysis still proceeds (falls back to report text).
async function attomLookup(address, attomKey) {
  if (!attomKey || !address) return null;

  // ATTOM wants address1 = street, address2 = "City, ST ZIP".
  // Split on the first comma; everything after it becomes address2.
  const parts = String(address).split(",").map(s => s.trim()).filter(Boolean);
  const address1 = parts[0] || String(address);
  const address2 = parts.length > 1 ? parts.slice(1).join(", ") : "";

  const url = `https://api.gateway.attomdata.com/propertyapi/v1.0.0/property/detail`
    + `?address1=${encodeURIComponent(address1)}`
    + `&address2=${encodeURIComponent(address2)}`;

  try {
    const r = await fetch(url, {
      headers: { "Accept": "application/json", "apikey": attomKey },
    });
    const d = await r.json();

    // status.code === 0 means a match was found; property[] holds the records.
    if (!r.ok || d?.status?.code !== 0 || !Array.isArray(d.property) || d.property.length === 0) {
      return null;
    }

    const p = d.property[0];
    const yearBuilt = p?.summary?.yearbuilt ? Number(p.summary.yearbuilt) : null;
    const propertyType = p?.summary?.propclass || p?.summary?.proptype || null;
    const sqft = p?.building?.size?.universalsize || p?.building?.size?.livingsize || null;

    return {
      yearBuilt,
      homeAge: yearBuilt ? new Date().getFullYear() - yearBuilt : null,
      propertyType,
      sqft: sqft ? Number(sqft) : null,
      matchedAddress: p?.address?.oneLine || address,
    };
  } catch {
    return null;
  }
}

// ── TREC INSPECTOR NAME LOOKUP (Texas Open Data Portal / Socrata) ──
// Resolves an inspector's name from a TREC license number using the public
// "Inspector License Holder Information" dataset (resource pkr9-9isv on
// data.texas.gov), refreshed daily. No API key required; set the optional
// SOCRATA_APP_TOKEN env var to raise the rate limit (1k -> 50k req/hr).
// Texas-only (TREC licenses Texas inspectors). Returns a name string or null.
async function trecLookup(licenseNo) {
  if (!licenseNo) return null;
  const digits = String(licenseNo).replace(/\D/g, "");
  if (digits.length < 3) return null;
  const base = "https://data.texas.gov/resource/pkr9-9isv.json";
  const token = process.env.SOCRATA_APP_TOKEN;
  const headers = token ? { "X-App-Token": token } : {};
  try {
    // Full-text search by the license number (works without knowing the exact
    // column name), then confirm an exact license match in the returned rows.
    const url = `${base}?$q=${encodeURIComponent(digits)}&$limit=10`;
    const r = await fetch(url, { headers });
    if (!r.ok) { console.error(`trecLookup HTTP ${r.status}`); return null; }
    const rows = await r.json();
    if (!Array.isArray(rows) || rows.length === 0) return null;

    // Only trust a row whose field values contain the exact license number.
    const matchRow = rows.find(row =>
      Object.values(row).some(v => String(v).replace(/\D/g, "") === digits)
    );
    if (!matchRow) return null;

    return pickInspectorName(matchRow);
  } catch (e) {
    console.error("trecLookup failed:", e.message);
    return null;
  }
}

// Pull a human name out of a Socrata row without hardcoding column names
// (field names vary and can change). Handles "LAST, FIRST" and ALL CAPS.
function pickInspectorName(row) {
  if (!row || typeof row !== "object") return null;
  const entries = Object.entries(row).filter(([, v]) => v != null && String(v).trim());
  const val = re => { const e = entries.find(([k]) => re.test(k)); return e ? String(e[1]).trim() : ""; };

  const full = val(/full.?name|licensee.?name|license.?holder.?name|legal.?name|mailing.?name|^name$/i);
  if (full) return normalizeName(full);

  const combined = [val(/first.?name|given/i), val(/middle/i), val(/last.?name|surname|family/i)]
    .filter(Boolean).join(" ").trim();
  if (combined) return normalizeName(combined);

  const any = val(/name/i);
  return any ? normalizeName(any) : null;
}

function normalizeName(v) {
  let s = String(v).trim().replace(/\s+/g, " ");
  if (s.includes(",")) {                       // "LAST, FIRST MIDDLE" -> "FIRST MIDDLE LAST"
    const [last, rest] = s.split(",");
    s = `${(rest || "").trim()} ${last.trim()}`.trim();
  }
  if (s === s.toUpperCase()) {                 // title-case ALL CAPS
    s = s.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
  }
  return s;
}

// Normalize a free-text date to YYYY-MM-DD, or "" if it can't be parsed
// confidently. Keeps the inspection_date column clean for both AI-extracted
// values and manual entry.
function normalizeDate(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/); // MM/DD/YYYY
  if (m) return `${m[3]}-${m[1].padStart(2,"0")}-${m[2].padStart(2,"0")}`;
  const months = {january:"01",jan:"01",february:"02",feb:"02",march:"03",mar:"03",april:"04",apr:"04",may:"05",june:"06",jun:"06",july:"07",jul:"07",august:"08",aug:"08",september:"09",sept:"09",sep:"09",october:"10",oct:"10",november:"11",nov:"11",december:"12",dec:"12"};
  m = s.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/); // Month DD, YYYY
  if (m) { const mo = months[m[1].toLowerCase()]; if (mo) return `${m[3]}-${mo}-${m[2].padStart(2,"0")}`; }
  return "";
}

// KPI events (fire-and-forget, privacy-safe). Declared at module end; only used at request time.
const { track } = require("../server/events");
