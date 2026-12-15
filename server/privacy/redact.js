// Deterministic PII scrubber + release-blocking scanner (layer 1 of 3).
// Layer 2 = NER/LLM name pass; layer 3 = MANDATORY human review before publish. Regexes alone are NOT
// sufficient (they cannot catch every free-text personal name), so `scan()` findings block publication and
// a clean scan never replaces the human review step (see api/analyze.js review_approve).
//
// Every pattern is bounded (no nested unbounded quantifiers) so scan/redact stay linear-time (B4).
// Patterns avoid regex inline modifiers so they compile on every supported Node runtime.

// scan/redact cap: never run regexes over more than the report size limit.
const MAX_TEXT = 100000;

// Case-insensitive literal for use inside an otherwise case-sensitive regex (names must stay Capitalized).
const ci = (word) => word.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`).replace(/ /g, "\\s+");

// A capitalized name token (Title case or ALLCAPS) or an initial.
const NAME_TOK = "(?:[A-Z][A-Za-z'\\u2019-]{1,30}|[A-Z]\\.)";
const NAME_SEQ = `${NAME_TOK}(?:[ \\t]+${NAME_TOK}){0,3}`;
const OF_ORG = `(?:[ \\t]+(?:of|with|from|at)[ \\t]+${NAME_TOK}(?:[ \\t]+${NAME_TOK}){0,4})?`;
// Words that introduce a person in narrative text ("inspected by Pat Doe", "call Pat", "Signed Pat Doe").
const NAME_TRIGGERS = [
  "inspected by", "performed by", "prepared by", "prepared for", "conducted by", "completed by", "reviewed by",
  "written by", "certified by", "reported by", "work by", "done by", "signed by", "signed", "call", "contact",
  "ask", "dear", "hi", "hello", "thanks", "thank you", "attn", "attention", "client", "buyer", "seller", "owner",
  "agent", "realtor", "inspector", "occupant", "tenant", "homeowner", "mr.", "mrs.", "ms.", "dr.", "miss",
].map((w) => ci(w).replace(/\./g, "\\.")).join("|");
// Common capitalized non-name words that may follow a trigger ("call HVAC", "contact The seller").
const NAME_STOP = new Set(["HVAC", "The", "A", "An", "Your", "Our", "This", "That", "A/C", "AC", "If", "Licensed",
  "Qualified", "Professional", "Seller", "Buyer", "Owner", "Agent", "Realtor", "Inspector", "Client", "Me", "Us",
  "Them", "Him", "Her", "Roofer", "Plumber", "Electrician", "Contractor", "Pest", "Before", "After", "Today", "ASAP",
  "TREC", "Texas", "Report", "Name", "Removed", "REMOVED"]);

const COMPANY_SUFFIX = "(?:LLC|L\\.L\\.C\\.|Inc\\.?|Incorporated|Corp\\.?|Corporation|Co\\.|Company|Ltd\\.?|LLP|PLLC|Group|Services|Inspections?|Inspectors|Associates|Partners|Enterprises|Realty|Properties|Holdings)";

const MONTHS = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";

const PATTERNS = {
  // Linear-time email: bounded labels, no nested unbounded backtracking (B4).
  email: /[A-Z0-9](?:[A-Z0-9._%+-]{0,62}[A-Z0-9])?@(?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+[A-Z]{2,24}/gi,
  // Obfuscated email: "jane at example dot com", "jane (at) example [dot] com"
  email_obfuscated: /\b[A-Z0-9][A-Z0-9._%+-]{0,63}[ \t]*[([]?[ \t]*at[ \t]*[)\]]?[ \t]*[A-Z0-9][A-Z0-9-]{0,62}(?:[ \t]*[([]?[ \t]*dot[ \t]*[)\]]?[ \t]*[A-Z]{2,24}){1,3}\b/gi,
  phone: /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g,
  // 7-digit local phone: 555-0142 / 555.0142 (not part of a longer number or date)
  phone7: /(?<![\d-])\b\d{3}[.-]\d{4}\b(?![-\d])/g,
  ssn: /\b\d{3}-\d{2}-\d{4}\b/g,
  url: /\bhttps?:\/\/[^\s)]+|\bwww\.[^\s)]+/gi,
  // street address: number + words + street suffix
  street: /\b\d{1,6}\s+(?:[NSEW]\.?\s+)?(?:[A-Z0-9][\w.'-]*\s+){1,4}(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Blvd|Boulevard|Ct|Court|Way|Pl|Place|Cir|Circle|Trl|Trail|Pkwy|Parkway|Hwy|Highway|Loop|Pass|Run|Xing|Crossing|Bend|Cove|Cv|Hollow|Holw|Ridge|Terrace|Ter|Square|Sq|Row|Path|Point|Pt)\b\.?(?:\s+(?:#|Apt|Unit|Ste|Suite)\.?\s*\w+)?/gi,
  // street without a suffix: "1429 Oak Hollow" (house number + 1-3 Capitalized words). Over-redacts by design.
  street_nosuffix: /\b\d{2,6}[ \t]+(?:[NSEW]\.?[ \t]+)?[A-Z][a-z]{2,20}(?:[ \t]+[A-Z][a-z]{2,20}){0,2}\b/g,
  po_box: /\b(?:P\.?[ \t]?O\.?|Post[ \t]+Office)[ \t]*Box[ \t]*#?[ \t]*\d{1,8}\b/gi,
  unit: /\b(?:Apt|Apartment|Unit|Suite|Ste)\.?[ \t]*#?[ \t]*[A-Z0-9]{1,6}\b/g,
  zip4: /\b\d{5}-\d{4}\b/g,
  // "Canaryville, TX" / "Round Rock, Texas": city is a quasi-identifier; the state is passed separately.
  city_state: /\b[A-Z][a-z]{2,24}(?:[ \t]+[A-Z][a-z]{2,24}){0,2},[ \t]*(?:[A-Z]{2}|Texas|Tx)\b/g,
  // labeled people / signature lines (incl. "CLIENT NAME: JANE Q PUBLIC")
  labeled: /\b(?:(?:client|buyer|seller|owner|agent|realtor|inspector|occupant|tenant|company|business)(?:'?s)?[ \t]+name|name|client|buyer|seller|owner|agent|realtor|inspector|inspected by|prepared (?:for|by)|signed|signature|certified by|occupant|company|firm)[ \t]*[:#-][ \t]*[^\n,;|]{2,60}/gi,
  // "License TREC #12345", "Lic No. 12345", "TREC #12345", "Lic. #AB-1234". Intervening tokens are
  // only license keywords / no/# /number — never arbitrary text (so "licensed roofer ... 1987" is safe).
  license: /\b(?:lic(?:ense)?\.?|trec|cpi|cert(?:ificate|ification)?\.?|registration)(?:[ \t]+(?:lic(?:ense)?\.?|trec|cpi|no\.?|number|#))*[ \t]*[:#]?[ \t]*[A-Z]{0,4}-?\d{3,9}\b/gi,
  // After a known-value scrub left a placeholder: "License [REDACTED] #12345"
  license_tail: /\b(?:lic(?:ense)?\.?|trec|cpi|cert(?:ificate|ification)?\.?|registration)\b(?:[ \t]+\[[A-Za-z ]{1,32}\])*[ \t]*[:#]?[ \t]*[A-Z]{0,4}-?\d{3,9}\b/gi,
  // lone ZIP5: any free-standing 5-digit number not part of money, measurements or longer numbers
  zip5: /(?<![\d$,.#-])\b\d{5}\b(?!\d|[.,]\d|[ \t]*(?:sq|square|ft|feet|btu|sf|dollars|lbs?|psi|gal|watts?|amps?|volts?|cfm)\b)/gi,
  // GPS coordinates: "30.2672, -97.7431"
  gps: /[-+]?\b\d{1,3}\.\d{3,8}[ \t]*,[ \t]*[-+]?\d{1,3}\.\d{3,8}\b/g,
  // Parcel / APN / tax account ids
  parcel: /\b(?:parcel|APN|assessor'?s?[ \t]+parcel|tax[ \t]+(?:id|account)|property[ \t]+id|geo[ \t]*id|legal[ \t]+description|lot[ \t]+\d{1,5}[ \t]*,?[ \t]*block)[ \t]*(?:id|no\.?|number|#)?[ \t]*[:#]?[ \t]*[A-Z]{0,4}[ -]?\d[\dA-Z.\-\/]{2,30}/gi,
  // Exact dates (quasi-identifier): April 12, 2026 / 12 April 2026 / 04/12/2026 / 2026-04-12
  date: new RegExp(`\\b(?:${MONTHS}\\.?[ \\t]+\\d{1,2}(?:st|nd|rd|th)?,?[ \\t]+\\d{4}|\\d{1,2}[ \\t]+${MONTHS}\\.?,?[ \\t]+\\d{4}|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2})\\b`, "gi"),
  // Company names ending in a business suffix: "Lone Star Pro Inspections LLC"
  company: new RegExp(`\\b(?:[A-Z][A-Za-z&'\\u2019-]{1,30}[ \\t]+){1,5}${COMPANY_SUFFIX}(?:[ \\t]+(?:LLC|Inc\\.?|Co\\.?))?(?![A-Za-z])`, "g"),
  // Narrative names after a trigger word, optionally with "of <Org>": "Inspected by Pat Doe of Lone Star Pro"
  person: new RegExp(`(?:\\b(?:${NAME_TRIGGERS}))[ \\t]*:?[ \\t]+(${NAME_SEQ}${OF_ORG})`, "g"),
  // Honorific + surname without trigger words handled above; "Mrs. Doe" etc are in triggers.
};

// person/company patterns need a post-filter so "call HVAC" or "contact The seller" are not names.
function isLikelyName(captured) {
  const toks = String(captured).split(/[ \t]+/).filter(Boolean);
  if (!toks.length) return false;
  return !NAME_STOP.has(toks[0].replace(/[.,]$/, ""));
}

function eachMatch(type, rx, s, fn) {
  rx.lastIndex = 0;
  let m;
  while ((m = rx.exec(s))) {
    if (m[0].length === 0) { rx.lastIndex++; continue; }
    if (type === "person") {
      if (!isLikelyName(m[1])) continue;
      fn(m.index + m[0].length - m[1].length, m[1].length);
    } else {
      fn(m.index, m[0].length);
    }
  }
}

function scan(text) {
  const findings = [];
  const s = String(text || "").slice(0, MAX_TEXT);
  for (const [type, rx] of Object.entries(PATTERNS)) eachMatch(type, rx, s, (index, length) => findings.push({ type, index, length }));
  return findings; // never include the matched text: findings are safe to log
}

const LABEL = (type) => `[${type.replace(/[_\d].*$/, "").toUpperCase()} REMOVED]`;

function redactOnce(s) {
  for (const [type, rx] of Object.entries(PATTERNS)) {
    const spans = [];
    eachMatch(type, rx, s, (index, length) => spans.push([index, length]));
    if (!spans.length) continue;
    let out = "", pos = 0;
    for (const [i, l] of spans) { if (i < pos) continue; out += s.slice(pos, i) + LABEL(type); pos = i + l; }
    s = out + s.slice(pos);
  }
  return s;
}

// Repeat until stable (a later pattern's placeholder can't leave an earlier pattern matchable). Max 3 passes.
function redact(text) {
  let s = String(text || "").slice(0, MAX_TEXT);
  for (let i = 0; i < 3; i++) { const next = redactOnce(s); if (next === s) break; s = next; }
  return s;
}

// Remove exact known identity values (inspector/company/license/street/party emails/name parts) that the
// regexes might miss. Values come from the server-side ingest context only; never logged or returned.

// Obfuscated / character-spaced forms of an email so re-redaction cannot leave "j o h n @ e x a m p l e . t e s t"
// or "john at example dot test". Bounded: one optional separator between each fixed character (linear time).
function emailForms(email) {
  const raw = String(email || "").trim();
  if (raw.length < 5 || !raw.includes("@")) return [];
  const e = raw.toLowerCase();
  const at = e.indexOf("@");
  const local = e.slice(0, at), domain = e.slice(at + 1);
  if (!local || !domain) return [];
  const spaced = (s, sep) => s.split("").join(sep);
  return [
    spaced(e, " "), spaced(e, "."), spaced(e, " . "),
    `${local} at ${domain}`,
    `${local} at ${domain.replace(/\./g, " dot ")}`,
    `${spaced(local, " ")} at ${spaced(domain, " ")}`,
    `${local} [at] ${domain.replace(/\./g, " [dot] ")}`,
    `${local} (at) ${domain.replace(/\./g, " (dot) ")}`,
  ].filter((f) => f.length >= 5);
}

// ── Folding ────────────────────────────────────────────────────────────────────────────────────────────────
// Lets known-value matching see through cosmetic obfuscation: fullwidth / compatibility characters (NFKC: ＠ ． ｊ …),
// zero-width and soft-hyphen characters, whitespace runs, and encoded "@" / "." (%40, =40, &#64;, &commat; …). Returns the
// folded (lower-case) text plus, for every folded char, the [start, end) span it came from in the original, so a
// match on the folded text is redacted in the original. Linear time; callers cap input at MAX_TEXT.
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/;
const AT_ENC = /^(?:%40|=40|&#0*64;|&#x0*40;|&commat;)/i;
const DOT_ENC = /^(?:%2e|=2e|&#0*46;|&#x0*2e;|&period;)/i;
const SOFT_BREAK = /^=\r?\n/;
function foldText(src) {
  const s = String(src == null ? "" : src);
  const chars = [], starts = [], ends = [];
  const push = (ch, a, b) => { for (let k = 0; k < ch.length; k++) { chars.push(ch[k]); starts.push(a); ends.push(b); } };
  let i = 0;
  while (i < s.length) {
    const c0 = s.charCodeAt(i);
    if (c0 === 0x25 || c0 === 0x3d || c0 === 0x26) { // only "%", "=", "&" can start an encoded form
      const tail = s.slice(i, i + 14);
      let m;
      if ((m = AT_ENC.exec(tail))) { push("@", i, i + m[0].length); i += m[0].length; continue; }
      if ((m = DOT_ENC.exec(tail))) { push(".", i, i + m[0].length); i += m[0].length; continue; }
      if ((m = SOFT_BREAK.exec(tail))) { i += m[0].length; continue; }
    }
    const cp = s.codePointAt(i), ch = String.fromCodePoint(cp), len = ch.length;
    if (INVISIBLE.test(ch)) { i += len; continue; }
    if (/\s/.test(ch)) {
      if (chars.length && chars[chars.length - 1] === " ") ends[ends.length - 1] = i + len; else push(" ", i, i + len);
      i += len; continue;
    }
    const f = (ch === "\u3002" || ch === "\uff61" ? "." : ch.normalize("NFKC")).toLowerCase().replace(INVISIBLE, "");
    if (f) push(f, i, i + len);
    i += len;
  }
  return { text: chars.join(""), starts, ends };
}

// Regex for an email whose characters may be separated (spaces / dots / dashes / underscores / asterisks, up to 4 each
// time) and whose "@" and "." may be written "at" / "dot" (optionally bracketed). Run against FOLDED text.
function emailCharPattern(email) {
  const e = foldText(String(email || "").trim()).text.trim();
  if (e.length < 5 || !e.includes("@") || e.length > 128) return null;
  const AT = "(?:@| ?[\\[(]? ?at ?[\\])]? ?)", DOT = "(?:\\.| ?[\\[(]? ?dot ?[\\])]? ?)", SEP = "[ .\\-_*]{0,4}";
  return e.split("").map((c) => (c === "@" ? AT : c === "." ? DOT : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join(SEP);
}

function expandKnown(known = []) {
  const out = [];
  for (const v of known) {
    out.push(v);
    out.push(...emailForms(v));
  }
  return out;
}

function scrubKnown(text, known = []) {
  let s = String(text == null ? "" : text);
  const needles = [];
  const emails = [];
  for (const v of expandKnown(known)) {
    const t = String(v || "").trim();
    if (t.length < 3) continue;
    needles.push(t);
    if (String(v || "").includes("@") && !emails.includes(String(v).trim())) emails.push(String(v).trim());
    // Individual name / company words (>= 4 chars, not common words) so "Pat Doe" also catches "Doe".
    // Do not split emails on dots (that would push "com", "test", etc.).
    if (!t.includes("@") && !/\bat\b/i.test(t)) {
      for (const part of t.split(/[\s,]+/)) if (part.length >= 4 && !/^(?:inspection|inspections|services|home|homes|company|group|texas|llc|inc)$/i.test(part)) needles.push(part);
    }
  }
  needles.sort((a, b) => b.length - a.length);
  // Folded pass FIRST so an obfuscated email is removed as one unit (before its parts are redacted piecemeal).
  s = redactFolded(s, needles, emails);
  for (const n of needles) {
    const rx = new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    s = s.replace(rx, "[REDACTED]");
  }
  return s;
}

function redactFolded(s, needles, emails) {
  const folded = foldText(s);
  const spans = [];
  for (const n of needles) {
    const f = foldText(n).text.trim();
    if (f.length < 3) continue;
    for (let at = folded.text.indexOf(f); at !== -1; at = folded.text.indexOf(f, at + f.length)) spans.push([folded.starts[at], folded.ends[at + f.length - 1]]);
  }
  for (const e of emails) {
    const pat = emailCharPattern(e);
    if (!pat) continue;
    const rx = new RegExp(pat, "g");
    let m;
    while ((m = rx.exec(folded.text))) {
      if (!m[0].length) { rx.lastIndex++; continue; }
      spans.push([folded.starts[m.index], folded.ends[m.index + m[0].length - 1]]);
    }
  }
  if (!spans.length) return s;
  spans.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  const merged = [];
  for (const [a, b] of spans) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else merged.push([a, b]);
  }
  let out = "", pos = 0;
  for (const [a, b] of merged) { out += s.slice(pos, a) + "[REDACTED]"; pos = b; }
  return out + s.slice(pos);
}


// Deep redact every string in a JSON-able value (model output, findings, etc.).
// Party-email drafts sometimes land in recommendation / summary. Bounded and conservative:
// strip (1) greeting + "Subject:" blocks, and (2) line-starting salutations ("Dear buyer,",
// "Dear <name>,") through a sign-off line. Ordinary report prose without a sign-off is left intact.
const SIGN_OFF = "(?:Sincerely|Best regards|Kind regards|Warm regards|Best wishes|Yours truly|Yours sincerely|Cordially|Respectfully|Thank you|Thanks|Regards|Best)\\s*,?";
function stripEmailDrafts(text) {
  let s = String(text == null ? "" : text);
  if (!s) return s;
  if (/\b(?:Dear|Hello|Hi)\b/i.test(s) && /\bSubject\s*:/i.test(s)) {
    s = s.replace(/\b(?:Dear|Hello|Hi)\b[\s\S]{0,4000}?\bSubject\s*:[\s\S]{0,8000}/gi, "[EMAIL REMOVED]");
  }
  // Salutation at start-of-string or start-of-line, short addressee, required comma; then body;
  // then a sign-off that occupies its own line (optional short name line after). No sign-off => no strip.
  const letter = new RegExp(
    "(?:^|\\n)[ \\t]*(?:Dear|Hello|Hi)\\b[^\\n]{0,80},[ \\t]*\\n[\\s\\S]{0,8000}?\\n[ \\t]*" + SIGN_OFF + "[ \\t]*(?:\\n[ \\t]*[^\\n]{0,80})?(?=\\n|$)",
    "gi"
  );
  s = s.replace(letter, "\n[EMAIL REMOVED]");
  return s;
}

// Deep redact every string in a JSON-able value (model output, findings, etc.).
// Structured patterns run first so a license keyword + number is removed as a unit (otherwise
// scrubKnown("TREC") leaves "License [REDACTED] #12345" and the digits survive).
function redactDeep(value, known = []) {
  if (typeof value === "string") {
    // Requester emails first, so an obfuscated form ("b u y e r @ …", "… at … dot …", fullwidth, %40) is removed whole
    // before the generic patterns or the per-word needles can chew on part of it.
    const emailsOnly = known.filter((v) => String(v || "").includes("@"));
    const pre = emailsOnly.length ? scrubKnown(value, emailsOnly) : value;
    return redact(scrubKnown(redact(pre), known));
  }
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, known));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, known);
    return out;
  }
  return value;
}

// True if any known identity value (case-insensitive) appears anywhere in the payload.
function containsKnown(value, known = []) {
  // Values only: object KEYS (e.g. "emailBuyer") are schema, not content, and must not trip the gate.
  const vals = [];
  (function walk(v) {
    if (typeof v === "string") vals.push(v);
    else if (typeof v === "number") vals.push(String(v));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  })(value);
  const blob = vals.join("\n").toLowerCase();
  return known.some((v) => { const t = String(v || "").trim().toLowerCase(); return t.length >= 3 && blob.includes(t); });
}

// Deep-scan any JSON-able value; returns list of {path,type}. Used by the API response tests and publish gate.
function scanDeep(value, path = "$") {
  const out = [];
  if (typeof value === "string") for (const f of scan(value)) out.push({ path, type: f.type });
  else if (Array.isArray(value)) value.forEach((v, i) => out.push(...scanDeep(v, `${path}[${i}]`)));
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) out.push(...scanDeep(v, `${path}.${k}`));
  return out;
}

// Publish gate: throws unless the payload is clean (regex scan AND no known identity values). Fail closed.
function assertPublishable(payload, known = []) {
  const hits = scanDeep(payload);
  if (containsKnown(payload, known)) hits.push({ path: "$", type: "known_identity" });
  if (hits.length) {
    const err = new Error(`PII gate blocked publish: ${hits.length} finding(s)`);
    err.code = "PII_GATE_BLOCKED";
    err.findings = hits; // types + paths only
    throw err;
  }
}

// Image metadata policy: files must be re-encoded (decode -> pixels -> new JPEG/PNG) so EXIF/XMP/IPTC/PDF info are gone.
// Faces: run detection/blur before publish; no raw image is ever served. (Implement with sharp + a face detector; not stubbed here.)

module.exports = { scan, redact, redactDeep, scrubKnown, stripEmailDrafts, containsKnown, scanDeep, assertPublishable, emailForms, emailCharPattern, expandKnown, foldText, PATTERNS, MAX_TEXT };
