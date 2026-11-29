// Deterministic PII scrubber + release-blocking scanner (layer 1 of 3).
// Layer 2 = NER/LLM name pass; layer 3 = human review before publish. Regexes alone are NOT sufficient
// (they cannot catch free-text personal names), so `scan()` findings must block publication.

// scan/redact cap: never run regexes over more than the report size limit.
const MAX_TEXT = 100000;

const PATTERNS = {
  // Linear-time email: bounded labels, no nested unbounded backtracking (B4).
  // local (1-64) @ domain labels @ tld (2-24). Not a full RFC 5322 parser.
  email: /[A-Z0-9](?:[A-Z0-9._%+-]{0,62}[A-Z0-9])?@(?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+[A-Z]{2,24}/gi,
  phone: /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g,
  ssn: /\b\d{3}-\d{2}-\d{4}\b/g,
  url: /\bhttps?:\/\/[^\s)]+|\bwww\.[^\s)]+/gi,
  // street address: number + words + street suffix
  street: /\b\d{1,6}\s+(?:[NSEW]\.?\s+)?(?:[A-Z0-9][\w.'-]*\s+){1,4}(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Blvd|Boulevard|Ct|Court|Way|Pl|Place|Cir|Circle|Trl|Trail|Pkwy|Parkway|Hwy)\b\.?(?:\s+(?:#|Apt|Unit|Ste)\s*\w+)?/gi,
  zip4: /\b\d{5}-\d{4}\b/g,
  // labeled people / signature lines
  labeled: /\b(?:client|buyer|seller|owner|agent|realtor|inspector|inspected by|prepared (?:for|by)|signed|signature|certified by|occupant)\s*[:#-]\s*[^\n,;|]{2,60}/gi,
  license: /\b(?:lic(?:ense)?\.?|trec|cpi|cert\.?)\s*(?:no\.?|#|number)?\s*[:#]?\s*[A-Z]{0,4}-?\d{3,9}\b/gi,
};

function scan(text) {
  const findings = [];
  const s = String(text || "").slice(0, MAX_TEXT);
  for (const [type, rx] of Object.entries(PATTERNS)) {
    rx.lastIndex = 0;
    let m;
    while ((m = rx.exec(s))) findings.push({ type, index: m.index, length: m[0].length });
  }
  return findings; // never include the matched text: findings are safe to log
}

function redact(text) {
  let s = String(text || "").slice(0, MAX_TEXT);
  for (const [type, rx] of Object.entries(PATTERNS)) s = s.replace(rx, `[${type.toUpperCase()} REMOVED]`);
  return s;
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

// Publish gate: throws unless the redacted payload is clean. Fail closed.
function assertPublishable(payload) {
  const hits = scanDeep(payload);
  if (hits.length) {
    const err = new Error(`PII gate blocked publish: ${hits.length} finding(s)`);
    err.findings = hits;
    throw err;
  }
}

// Image metadata policy: files must be re-encoded (decode -> pixels -> new JPEG/PNG) so EXIF/XMP/IPTC/PDF info are gone.
// Faces: run detection/blur before publish; no raw image is ever served. (Implement with sharp + a face detector; not stubbed here.)

module.exports = { scan, redact, scanDeep, assertPublishable, PATTERNS, MAX_TEXT };
