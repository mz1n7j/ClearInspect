// Minimum group size (k >= 10) enforcement, computed server-side from real counts of APPROVED records.
// InspectLegal Document 1 §6.3: for every location label or statistic shown, count the approved records that
// share the same combination; if < k, show a broader label (metro, then state) or suppress the record.
//
// Equivalence class = (one location label, inspection_year, year_built_decade, property_type).
// We emit at most ONE sub-state label per record (city | zip3 | county | metro) so the shown combination is
// exactly the counted one. If no class reaches k with all quasi-identifiers, decade + property_type are
// generalized away; if (state, year) is still < k the record is suppressed (null).
// Final emission always goes through coarsenLocation (k + population > 20,000 for city/ZIP3; never ZIP5).
const { coarsenLocation, parseCoarseLocation, decadeLabel, LOCATION_K_MIN } = require("./allowlist");

const LEVELS = ["city", "zip3", "county", "metro", "state"];
const norm = (v) => (v == null ? "" : String(v).trim().toLowerCase());

// Internal coarse tuple for counting (never returned to clients).
function coarseOf(row = {}) {
  const parsed = parseCoarseLocation(row.property_address || row.address);
  const yearRaw = row.inspection_year || row.report_year || (row.inspection_date && String(row.inspection_date).slice(0, 4));
  return {
    state: (row.state || parsed.state || "").toString().toUpperCase().slice(0, 2),
    city: row.city || parsed.city || "",
    zip3: String(row.zip3 || parsed.zip3 || "").replace(/\D/g, "").slice(0, 3),
    county: row.county || "",
    metro: row.metro || "",
    year: yearRaw ? String(yearRaw).slice(0, 4) : "",
    decade: row.year_built_decade || decadeLabel(row.year_built) || "",
    type: row.property_type || "",
  };
}

const keyOf = (level, c, generalized) =>
  [level, norm(c.state), level === "state" ? "" : norm(c[level]), c.year, generalized ? "*" : norm(c.decade), generalized ? "*" : norm(c.type)].join("|");

// Count approved records per (level label, year, decade, type) and per generalized (level label, year).
function buildGroupIndex(approvedRows = []) {
  const counts = new Map();
  const inc = (k) => counts.set(k, (counts.get(k) || 0) + 1);
  for (const row of approvedRows) {
    const c = coarseOf(row);
    if (!c.state) continue;
    for (const level of LEVELS) {
      if (level !== "state" && !c[level]) continue;
      inc(keyOf(level, c, false));
      inc(keyOf(level, c, true));
    }
  }
  return { counts, total: approvedRows.length };
}

// Returns { location, groupSize, generalized } for a record, or null when it must be suppressed.
function gateRecord(row, index, { k = LOCATION_K_MIN, lookupPopulation } = {}) {
  const c = coarseOf(row);
  if (!c.state || !index) return null;
  for (const generalized of [false, true]) {
    for (const level of LEVELS) {
      if (level !== "state" && !c[level]) continue;
      const n = index.counts.get(keyOf(level, c, generalized)) || 0;
      if (n < k) continue;
      const input = { state: c.state };
      const opts = { groupSize: n, lookupPopulation };
      if (level === "county") { input.county = c.county; opts.countyGroupSize = n; }
      if (level === "metro") { input.metro = c.metro; opts.metroGroupSize = n; }
      if (level === "city") input.city = c.city;
      if (level === "zip3") input.zip3 = c.zip3;
      const location = coarsenLocation(input, opts);
      // coarsenLocation may still refuse city/ZIP3 (population <= 20,000 or unknown): try the next level.
      if (level !== "state" && !(level in location)) continue;
      if (!location.state) continue;
      return { location, groupSize: n, generalized };
    }
  }
  return null;
}

// Aggregate statistics: suppress any cell below k, plus complementary suppression so a suppressed cell
// cannot be recovered by subtracting from a shown total (Document 1 §6.4, no differencing).
function suppressSmallCells(cells, { k = LOCATION_K_MIN } = {}) {
  const entries = Object.entries(cells || {}).map(([label, n]) => [label, Number(n) || 0]);
  const hidden = new Set(entries.filter(([, n]) => n < k).map(([l]) => l));
  if (hidden.size === 1 && entries.length > 1) {
    const next = entries.filter(([l]) => !hidden.has(l)).sort((a, b) => a[1] - b[1])[0];
    if (next) hidden.add(next[0]);
  }
  const out = {};
  for (const [label, n] of entries) out[label] = hidden.has(label) ? null : n;
  const total = entries.reduce((s, [, n]) => s + n, 0);
  return { cells: out, total: total >= k ? total : null, suppressed: [...hidden].length };
}

// Columns needed to count classes. Never select=*; property_address is read only to derive the coarse
// tuple server-side for legacy rows and is never returned.
const GROUP_COLS = "state,city,zip3,county,metro,property_address,report_year,inspection_date,year_built,property_type"; // decade is derived from year_built; there is no year_built_decade column
async function fetchGroupIndex(sbGet) {
  const rows = await sbGet(`inspection_reports?select=${GROUP_COLS}&review_status=eq.approved&archived_at=is.null&limit=10000`);
  return buildGroupIndex(Array.isArray(rows) ? rows : []);
}

module.exports = { coarseOf, buildGroupIndex, gateRecord, suppressSmallCells, fetchGroupIndex, GROUP_COLS, LEVELS };
