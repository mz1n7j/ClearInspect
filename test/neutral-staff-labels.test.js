// Neutral staff labels (Legal sign-off, Dec 14 2026). Source + built dist checks.
// Run: node --test test/neutral-staff-labels.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const read = (f) => fs.readFileSync(path.join(SRC, f), "utf8");

// Old, accusatory or ranking-style visible labels that must not appear anywhere in src or dist.
const BANNED_LABELS = [
  "High flags", "Buyer-Biased", "Seller-Biased", "BUYER-BIASED", "SELLER-BIASED",
  "Buyer-biased", "Seller-biased", ">Rankings<", '"Rankings"', "Inspector Rankings",
  "Loading rankings", "Inspector of the Month", "Modified Grade", "Dispute this grade",
];
// "<x> flag" risk badges (e.g. {present(r.fraud_risk)} flag</span>)
const FLAG_BADGE = /\}\s*flag<\/span>/;

test("staff source uses the neutral labels", () => {
  const staff = read("staffViews.jsx");
  assert.ok(staff.includes('l:"Needs review"'));
  assert.ok(staff.includes('l:"Needs review (buyer side)"'));
  assert.ok(staff.includes('l:"Needs review (seller side)"'));
  assert.ok(staff.includes('"NEEDS REVIEW (BUYER SIDE)":"NEEDS REVIEW (SELLER SIDE)"'));
  assert.strictEqual((staff.match(/>Review: \{present\(/g) || []).length, 2, "both risk badges read 'Review: <x>'");
  assert.ok(staff.includes(">Internal review</h2>"));
  assert.ok(staff.includes(">Review level</div>"));
  assert.ok(read("App.jsx").includes('["rankings","Internal review"]'), "route key stays, label renamed");
  const d = read("DisputeComponents.jsx");
  assert.ok(d.includes(">Dispute this review result</h3>"));
  assert.ok(d.includes("Modified review result"));
});

test("no old labels remain in any src file", () => {
  const files = fs.readdirSync(SRC, { recursive: true }).filter((f) => /\.(jsx?|mjs|tsx?|html|md)$/.test(f));
  for (const f of files) {
    const s = stripComments(fs.readFileSync(path.join(SRC, f), "utf8"));
    for (const b of BANNED_LABELS) assert.ok(!s.includes(b), `src/${f} contains ${JSON.stringify(b)}`);
    assert.doesNotMatch(s, FLAG_BADGE, `src/${f} still has an '<x> flag' badge`);
  }
});

// Strip comments so only code and string literals are checked.
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

// Collect user-visible text: string literals, template literal parts and JSX text,
// via the Babel parser (shipped with @vitejs/plugin-react). Comments are not visited.
// skip: optional [start, end) character range whose strings are exempt (verbatim Terms text).
const parser = require("@babel/parser");
function visibleStrings(src, skip) {
  const ast = parser.parse(src, { sourceType: "module", plugins: ["jsx"] });
  const out = [];
  const seen = new Set();
  (function walk(node) {
    if (!node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const exempt = skip && node.start >= skip[0] && node.start < skip[1];
    if (!exempt) {
      if (node.type === "StringLiteral") out.push(node.value);
      else if (node.type === "TemplateElement") out.push(node.value.cooked ?? node.value.raw);
      else if (node.type === "JSXText") out.push(node.value);
    }
    for (const k of Object.keys(node)) {
      if (k === "loc" || k === "comments" || k === "leadingComments" || k === "trailingComments" || k === "innerComments") continue;
      walk(node[k]);
    }
  })(ast.program);
  return out;
}

test("no user-visible string in src says fraud, biased, grade or ranking (legal texts exempt)", () => {
  const exempt = new Set(["PrivacyPolicy.jsx", "Terms-and-Conditions.md"]);
  const files = fs.readdirSync(SRC, { recursive: true }).filter((f) => /\.(jsx?|mjs|tsx?)$/.test(f) && !exempt.has(f));
  const bad = /fraud|\bbiased\b|\bgrades?\b|\brankings?\b/i;
  const hits = [];
  for (const f of files) {
    const s = fs.readFileSync(path.join(SRC, f), "utf8");
    let skip = null;
    if (f === "App.jsx") {
      // The verbatim Terms text embedded in App.jsx is exempt.
      const a = s.indexOf("const TERMS_VERSION");
      const b = s.indexOf("function TermsPage");
      const e = s.indexOf("\n}\n", s.indexOf("];", b));
      assert.ok(a >= 0 && b > a && e > b, "Terms block located");
      skip = [a, e];
    }
    for (const lit of visibleStrings(s, skip)) {
      if (/^\.\.?\//.test(lit) || /^[A-Za-z_$][\w$]*$/.test(lit)) continue; // imports, identifiers, route keys
      if (bad.test(lit)) hits.push("src/" + f + ": " + JSON.stringify(lit.trim().slice(0, 120)));
    }
  }
  assert.deepStrictEqual(hits, []);
});

test("BUILD: dist JS (all chunks) contains none of the old labels and uses the neutral ones", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "neutral-build-"));
  try {
    execFileSync(path.join(ROOT, "node_modules/.bin/vite"), ["build", "--outDir", out, "--emptyOutDir"], { cwd: ROOT, stdio: "pipe" });
    const dir = path.join(out, "assets");
    const js = fs.readdirSync(dir).filter((f) => /\.m?js$/.test(f));
    assert.ok(js.length > 0);
    const all = js.map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
    for (const b of BANNED_LABELS) {
      // "Rankings" is checked case-sensitively: the lowercase route key "rankings" may stay.
      const hit = b === '"Rankings"' ? all.includes(b) : all.toLowerCase().includes(b.toLowerCase());
      assert.ok(!hit, `dist contains ${JSON.stringify(b)}`);
    }
    assert.doesNotMatch(all, />\s*Rankings\s*</i);
    assert.doesNotMatch(all, /\}\s*flag`/, "minified '<x> flag' badge");
    assert.doesNotMatch(all, /["'`] ?flag["'`]\s*\}/, "minified '<x> flag' badge");
    for (const s of ["Needs review", "Needs review (buyer side)", "Needs review (seller side)", "Internal review", "Review: ", "Review level"]) {
      assert.ok(all.includes(s), `dist is missing ${JSON.stringify(s)}`);
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
