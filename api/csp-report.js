// /api/csp-report — CSP report-only sink.
// POST only. No auth, no DB, no email, no CORS. Never logs the raw body.
const MAX_BODY = 8 * 1024;
const MAX_FIELD = 300;
const ALLOWED_TYPES = new Set(["application/csp-report", "application/reports+json"]);

function mediaType(header) {
  return String(header || "").split(";")[0].trim().toLowerCase();
}

function tooLarge() {
  const err = new Error("too large");
  err.code = "TOO_LARGE";
  return err;
}

function readBody(req, limit) {
  const len = Number(req.headers && req.headers["content-length"]);
  if (Number.isFinite(len) && len > limit) return Promise.reject(tooLarge());

  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    const onData = (chunk) => {
      if (done) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > limit) {
        if (typeof req.pause === "function") req.pause();
        if (typeof req.removeListener === "function") req.removeListener("data", onData);
        if (typeof req.resume === "function") req.resume();
        return fail(tooLarge());
      }
      chunks.push(buf);
    };
    req.on("data", onData);
    req.on("end", () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks, size));
    });
    req.on("error", fail);
  });
}

function firstString(...vals) {
  for (const v of vals) {
    if (typeof v === "string" && v) return v;
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return "";
}

function trunc(s) {
  const t = String(s || "");
  return t.length > MAX_FIELD ? t.slice(0, MAX_FIELD) : t;
}

// Keywords / non-URLs stay as-is. http(s) URLs reduce to scheme+host (port if present).
function originOrKeyword(value) {
  const s = String(value || "");
  if (!s) return "";
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return trunc(s);
  try {
    const u = new URL(s);
    if (u.protocol === "http:" || u.protocol === "https:") {
      return trunc(`${u.protocol}//${u.host}`);
    }
    return trunc(u.protocol.replace(/:$/, "") || s);
  } catch {
    return trunc(s);
  }
}

// Path only — no origin, query string, or fragment.
function pathOnly(value) {
  const s = String(value || "");
  if (!s) return "";
  try {
    const u = new URL(s);
    return trunc(u.pathname || "/");
  } catch {
    const noHash = s.split("#")[0];
    const path = noHash.split("?")[0];
    return trunc(path);
  }
}

// Returns an array of report objects, or null if the JSON shape is not a known CSP format.
function extractReports(parsed) {
  if (Array.isArray(parsed)) {
    return parsed
      .filter((item) => item && typeof item === "object" && item.type === "csp-violation")
      .map((item) => (item.body && typeof item.body === "object" ? item.body : item));
  }
  if (parsed && typeof parsed === "object" && parsed["csp-report"] && typeof parsed["csp-report"] === "object") {
    return [parsed["csp-report"]];
  }
  return null;
}

function logReport(r) {
  if (!r || typeof r !== "object") return;
  const directive = firstString(
    r["effective-directive"],
    r["violated-directive"],
    r.effectiveDirective,
    r.violatedDirective
  );
  const blockedRaw = firstString(r["blocked-uri"], r.blockedURL, r.blockedUri);
  const documentRaw = firstString(r["document-uri"], r.documentURL, r.documentUri);
  console.warn(JSON.stringify({
    directive: trunc(directive),
    blocked: originOrKeyword(blockedRaw),
    document: pathOnly(documentRaw),
  }));
}

async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).end();
  }
  if (!ALLOWED_TYPES.has(mediaType(req.headers && req.headers["content-type"]))) {
    return res.status(415).end();
  }
  let raw;
  try {
    raw = await readBody(req, MAX_BODY);
  } catch (e) {
    if (e && e.code === "TOO_LARGE") return res.status(413).end();
    return res.status(400).end();
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.status(400).end();
  }
  const reports = extractReports(parsed);
  if (reports === null) return res.status(400).end();
  for (const r of reports) logReport(r);
  return res.status(204).end();
}

handler.config = { api: { bodyParser: false } };
module.exports = handler;
module.exports.config = handler.config;
