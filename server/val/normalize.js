// VAL address normalization: canonical string -> blind index (equality lookups only; no fuzzy search anywhere).
// Canonical: us|{zip5}|{state}|{city}|{number}|{predir}|{street}|{suffix}|{postdir}|{unitDesignator}|{unit}
// Never include occupant / owner names. A unit-less address never equals a unit-bearing one.
const STATES = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA PR RI SC SD TN TX UT VT VA WA WV WI WY".split(" "));
const STATE_NAMES = { TEXAS: "TX", CALIFORNIA: "CA", FLORIDA: "FL", OKLAHOMA: "OK", LOUISIANA: "LA", "NEW MEXICO": "NM", ARKANSAS: "AR", ARIZONA: "AZ", COLORADO: "CO", GEORGIA: "GA" };
const SUFFIX = {
  STREET: "ST", ST: "ST", STR: "ST", AVENUE: "AVE", AVE: "AVE", AV: "AVE", ROAD: "RD", RD: "RD", DRIVE: "DR", DR: "DR",
  LANE: "LN", LN: "LN", BOULEVARD: "BLVD", BLVD: "BLVD", COURT: "CT", CT: "CT", CIRCLE: "CIR", CIR: "CIR", WAY: "WAY",
  PLACE: "PL", PL: "PL", HIGHWAY: "HWY", HWY: "HWY", PARKWAY: "PKWY", PKWY: "PKWY", TERRACE: "TER", TER: "TER",
  TRAIL: "TRL", TRL: "TRL", LOOP: "LOOP", COVE: "CV", CV: "CV", CROSSING: "XING", XING: "XING", PASS: "PASS", RUN: "RUN",
  BEND: "BND", BND: "BND", HOLLOW: "HOLW", HOLW: "HOLW", RIDGE: "RDG", RDG: "RDG", SQUARE: "SQ", SQ: "SQ", POINT: "PT", PT: "PT",
  PATH: "PATH", ROW: "ROW", EXPRESSWAY: "EXPY", EXPY: "EXPY", FREEWAY: "FWY", FWY: "FWY",
};
const DIRS = { N: "N", NORTH: "N", S: "S", SOUTH: "S", E: "E", EAST: "E", W: "W", WEST: "W", NE: "NE", NORTHEAST: "NE", NW: "NW", NORTHWEST: "NW", SE: "SE", SOUTHEAST: "SE", SW: "SW", SOUTHWEST: "SW" };
const UNIT_DES = { APT: "APT", APARTMENT: "APT", "#": "APT", UNIT: "UNIT", STE: "STE", SUITE: "STE", BLDG: "BLDG", BUILDING: "BLDG", FL: "FL", FLOOR: "FL", LOT: "LOT", SPC: "SPC", SPACE: "SPC", RM: "RM", ROOM: "RM" };

const clean = (s) => String(s == null ? "" : s).normalize("NFKD").replace(/[^\x20-\x7E]/g, "").toUpperCase()
  .replace(/[.,;:'"`]/g, " ").replace(/\s+/g, " ").trim();
const MAX_PART = 120;

// Typed parts from the request form. Returns { ok:true, parts, canonical } or { ok:false, code }.
function normalizeParts(input) {
  const a = input && typeof input === "object" ? input : {};
  for (const k of ["line1", "unit", "city", "state", "zip5"]) if (a[k] != null && String(a[k]).length > MAX_PART) return { ok: false, code: "ADDRESS_INVALID" };
  const line1 = clean(a.line1);
  let state = clean(a.state);
  state = STATE_NAMES[state] || state;
  const zipM = String(a.zip5 == null ? "" : a.zip5).trim().match(/^(\d{5})(?:-?\d{4})?$/);
  const city = clean(a.city).replace(/[^A-Z0-9 -]/g, "").trim();
  if (!line1 || !city || !STATES.has(state) || !zipM) return { ok: false, code: "ADDRESS_INVALID" };
  let toks = line1.replace(/#/g, " # ").split(" ").filter(Boolean);
  // Unit inside line1 ("123 Main St Apt 4B").
  let unitDes = "", unit = "";
  for (let i = 1; i < toks.length; i++) {
    if (UNIT_DES[toks[i]] && i + 1 < toks.length) {
      unitDes = UNIT_DES[toks[i]]; unit = toks.slice(i + 1).join("").replace(/[^A-Z0-9-]/g, ""); toks = toks.slice(0, i); break;
    }
  }
  const unitIn = clean(a.unit).replace(/#/g, " # ").split(" ").filter(Boolean);
  if (unitIn.length) {
    if (UNIT_DES[unitIn[0]] && unitIn.length > 1) { unitDes = UNIT_DES[unitIn[0]]; unit = unitIn.slice(1).join(""); }
    else { unitDes = unitDes || "APT"; unit = unitIn.filter((t) => !UNIT_DES[t]).join(""); }
    unit = unit.replace(/[^A-Z0-9-]/g, "");
  }
  if (!unit) unitDes = "";
  if (!/^\d{1,6}[A-Z]?$/.test(toks[0] || "")) return { ok: false, code: "ADDRESS_INVALID" };
  const number = toks.shift();
  let predir = "", postdir = "", suffix = "";
  if (toks.length > 1 && DIRS[toks[0]]) predir = DIRS[toks.shift()];
  if (toks.length > 1 && DIRS[toks[toks.length - 1]]) postdir = DIRS[toks.pop()];
  if (toks.length > 1 && SUFFIX[toks[toks.length - 1]]) suffix = SUFFIX[toks.pop()];
  const street = toks.map((t) => t.replace(/[^A-Z0-9-]/g, "")).filter(Boolean).join(" ");
  if (!street) return { ok: false, code: "ADDRESS_INVALID" };
  const zip5 = zipM[1];
  const parts = { number, predir, street, suffix, postdir, unitDes, unit, city, state, zip5 };
  return { ok: true, parts, canonical: canonicalOf(parts) };
}

function canonicalOf(p) {
  return ["us", p.zip5, p.state, p.city, p.number, p.predir, p.street, p.suffix, p.postdir, p.unitDes, p.unit].join("|");
}

function displayOf(p) {
  const line1 = [p.number, p.predir, p.street, p.suffix, p.postdir].filter(Boolean).join(" ");
  const unit = p.unit ? `${p.unitDes || "APT"} ${p.unit}` : "";
  const title = (s) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
  const L = title(line1), U = unit ? title(unit.split(" ")[0]) + " " + p.unit : "", C = title(p.city);
  return { display: `${L}${U ? ", " + U : ""}, ${C}, ${p.state} ${p.zip5}`, line1: L, unit: U || null, city: C, state: p.state, zip5: p.zip5 };
}

// Free-text vault address ("123 Example St, Apt 2, Austin, TX 78701"). Returns normalizeParts() output, or
// { ok:false } when the parse is incomplete (those reports stay 'unconfirmed' and out of VAL until staff confirm).
function parseFreeAddress(text) {
  const s = String(text || "").trim();
  if (!s || s.length > 300) return { ok: false, code: "ADDRESS_INVALID" };
  const segs = s.split(",").map((x) => x.trim()).filter(Boolean);
  if (segs.length < 3) return { ok: false, code: "ADDRESS_INCOMPLETE" };
  const last = segs.pop();
  const m = last.match(/^([A-Za-z]{2}|[A-Za-z ]{4,20})\s+(\d{5}(?:-\d{4})?)$/);
  if (!m) return { ok: false, code: "ADDRESS_INCOMPLETE" };
  const city = segs.pop();
  const line1 = segs.shift();
  const unit = segs.join(" ");
  return normalizeParts({ line1, unit, city, state: m[1], zip5: m[2] });
}

function addressHash(canonical) {
  return require("../privacy/crypto").blindIndex(`val-address|${canonical}`);
}

module.exports = { normalizeParts, parseFreeAddress, canonicalOf, displayOf, addressHash };
