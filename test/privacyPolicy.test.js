// Source and wording guards for the public Privacy Policy page.
// The page must keep the approved publish text verbatim (dates come from
// PRIVACY_EFFECTIVE_DATE). Run: node --test test/privacyPolicy.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const LEGAL_PUBLISH = "/workspace/inspector-trust-legal/privacy/privacy-policy-publish.md";
const LEGAL_ANALYTICS_AMENDMENT = "/workspace/inspector-trust-legal/privacy/privacy-policy-analytics-amendment.md";

const readSrc = (f) => fs.readFileSync(path.join(SRC, f), "utf8");

function extractPolicyMarkdown(src) {
  const date = src.match(/export const PRIVACY_EFFECTIVE_DATE = "([^"]+)";/);
  assert.ok(date, "PRIVACY_EFFECTIVE_DATE constant is missing");
  const updated = src.match(/export const PRIVACY_LAST_UPDATED_DATE = "([^"]+)";/);
  assert.ok(updated, "PRIVACY_LAST_UPDATED_DATE constant is missing");
  const fn = src.indexOf("export function getPrivacyPolicyMarkdown()");
  assert.ok(fn >= 0, "getPrivacyPolicyMarkdown is missing");
  const startTok = "return `";
  const start = src.indexOf(startTok, fn);
  assert.ok(start >= 0, "markdown template start is missing");
  const bodyStart = start + startTok.length;
  const end = src.indexOf("`;\n}", bodyStart);
  assert.ok(end >= 0, "markdown template end is missing");
  const raw = src.slice(bodyStart, end);
  assert.equal((raw.match(/\$\{PRIVACY_EFFECTIVE_DATE\}/g) || []).length, 1);
  assert.equal((raw.match(/\$\{PRIVACY_LAST_UPDATED_DATE\}/g) || []).length, 1);
  assert.doesNotMatch(raw, /December 4, 2026|December 14, 2026/);
  return {
    date: date[1],
    updated: updated[1],
    markdown: raw
      .replace(/\$\{PRIVACY_EFFECTIVE_DATE\}/g, date[1])
      .replace(/\$\{PRIVACY_LAST_UPDATED_DATE\}/g, updated[1]),
  };
}

test("PrivacyPolicy.jsx markdown matches the approved publish file exactly", () => {
  const { date, updated, markdown } = extractPolicyMarkdown(readSrc("PrivacyPolicy.jsx"));
  assert.equal(date, "December 4, 2026");
  assert.equal(updated, "December 14, 2026");
  assert.ok(fs.existsSync(LEGAL_PUBLISH), `approved source is missing: ${LEGAL_PUBLISH}`);
  assert.ok(fs.existsSync(LEGAL_ANALYTICS_AMENDMENT), `approved amendment is missing: ${LEGAL_ANALYTICS_AMENDMENT}`);
  // Approved base text plus Legal's Dec 14, 2026 Web Analytics amendment (Section 9 sentence and the
  // "Last updated" date). If Legal later folds the amendment into the publish file, the replaces no-op.
  const [oldSentence, newSentence] = fs.readFileSync(LEGAL_ANALYTICS_AMENDMENT, "utf8")
    .split("\n").filter((l) => l.startsWith("> ")).map((l) => l.slice(2));
  assert.ok(oldSentence && newSentence, "amendment blockquotes not found");
  let approved = fs.readFileSync(LEGAL_PUBLISH, "utf8");
  approved = approved.replace(oldSentence, newSentence);
  approved = approved.replace("**Last updated:** December 4, 2026", "**Last updated:** " + updated);
  if (markdown !== approved) {
    const a = markdown.split("\n");
    const b = approved.split("\n");
    const max = Math.max(a.length, b.length);
    const diffs = [];
    for (let i = 0; i < max && diffs.length < 8; i++) {
      if (a[i] !== b[i]) diffs.push(`line ${i + 1}\n  got: ${JSON.stringify(a[i])}\n  exp: ${JSON.stringify(b[i])}`);
    }
    assert.fail(`privacy policy wording differs from approved source:\n${diffs.join("\n")}`);
  }
});

test("header dates are wired to their constants; mailing address is verbatim", () => {
  const src = readSrc("PrivacyPolicy.jsx");
  assert.match(src, /SET AT GO-LIVE \/ PUSH TIME/);
  assert.match(src, /\*\*Effective date:\*\* \$\{PRIVACY_EFFECTIVE_DATE\}  \n\*\*Last updated:\*\* \$\{PRIVACY_LAST_UPDATED_DATE\}/);
  const { markdown } = extractPolicyMarkdown(src);
  assert.match(markdown, /^\*\*Mailing address:\*\* 2309 Lyla Ln\., Leander, TX 78641  $/m);
  assert.match(markdown, /^2309 Lyla Ln\.  $/m);
  assert.match(markdown, /^Leander, TX 78641  $/m);
  assert.match(markdown, /inspectortrustfeedback@gmail\.com/);
  assert.match(src, /export const PRIVACY_DOCUMENT_TITLE = "Privacy Policy — InspectorTrust"/);
});

test("PRIVACY_PAGES_ENABLED is on (founder-approved Dec 4, 2026); links and /privacy route are gated with the flag", () => {
  const cfg = readSrc("config.js");
  assert.match(cfg, /export const PRIVACY_PAGES_ENABLED = String\(/);
  const block = cfg.split("export const PRIVACY_PAGES_ENABLED")[1].split("export const")[0];
  assert.match(block, /\|\| "true"/);
  assert.doesNotMatch(block, /\|\| "false"/);

  const app = readSrc("App.jsx");
  assert.match(app, /const PrivacyPolicy = PRIVACY_PAGES_ENABLED \? lazy\(\(\) => import\("\.\/PrivacyPolicy"\)\) : null;/);
  assert.match(app, /path==="\/privacy"\|\|v==="privacy"\)return PRIVACY_PAGES_ENABLED\?"privacy":"home"/);
  assert.match(app, /PRIVACY_PAGES_ENABLED&&view==="privacy"&&<main[\s\S]*?<PrivacyPolicy\/>/);
  // Footer, signup, and Terms links must be gated so they are not dead when the flag is off.
  assert.match(app, /\{PRIVACY_PAGES_ENABLED&&<> · <a href="\/privacy"/);
  assert.match(app, /\{PRIVACY_PAGES_ENABLED&&<> See our <a href="\/privacy"/);
  assert.match(app, /\{PRIVACY_PAGES_ENABLED&&<> Please also review our <a href="\/privacy"/);
  // No unguarded /privacy hrefs in App.jsx
  const hrefs = [...app.matchAll(/href="\/privacy"/g)];
  assert.equal(hrefs.length, 3);
  for (const m of hrefs) {
    const before = app.slice(Math.max(0, m.index - 120), m.index);
    assert.match(before, /PRIVACY_PAGES_ENABLED/, "a /privacy link is missing the flag gate");
  }
});

test("vercel.json already rewrites /privacy to the SPA shell", () => {
  const vercel = fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8");
  const json = JSON.parse(vercel);
  const rewrite = (json.rewrites || []).some((r) => r.source === "/((?!api/|assets/).*)" && r.destination === "/index.html");
  assert.ok(rewrite, "SPA rewrite for /privacy is missing from vercel.json");
});

test("auto-linked URLs and emails drop trailing sentence punctuation", () => {
  const src = readSrc("PrivacyPolicy.jsx");
  assert.match(src, /const link = tok\.replace\(\/\[\.,;:\)\]\+\$\/, ""\);/);
  assert.match(src, /href: link,/);
  assert.match(src, /href: `mailto:\$\{link\}`/);
  assert.doesNotMatch(src, /href: tok\b/);
});
