// Vercel Web Analytics guards (Privacy Policy section 9, Legal amendment Dec 14, 2026).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "src");
const AMENDMENT = "/workspace/inspector-trust-legal/privacy/privacy-policy-analytics-amendment.md";
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const load = () => import(path.join(SRC, "analyticsUrl.mjs"));

test("beforeSend keeps origin + pathname only: query and hash are dropped", async () => {
  const { analyticsBeforeSend } = await load();
  const out = analyticsBeforeSend({ type: "pageview", url: "https://www.inspectortrust.com/privacy?view=report&share=abc123&email=a%40b.com#access_token=xyz" });
  assert.deepEqual(out, { type: "pageview", url: "https://www.inspectortrust.com/privacy" });
  assert.equal(analyticsBeforeSend({ type: "pageview", url: "https://www.inspectortrust.com/?view=reset&token=secret#recovery" }).url, "https://www.inspectortrust.com/");
});

test("beforeSend redacts token-, email- and rpt_-looking path segments", async () => {
  const { analyticsBeforeSend } = await load();
  const u = (p) => analyticsBeforeSend({ type: "pageview", url: "https://www.inspectortrust.com" + p }).url;
  assert.equal(u("/report/rpt_8f3a2b1c9d"), "https://www.inspectortrust.com/report/:id");
  assert.equal(u("/share/Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA"), "https://www.inspectortrust.com/share/:id");
  assert.equal(u("/u/jane.doe@example.com/settings"), "https://www.inspectortrust.com/u/:id/settings");
  assert.equal(u("/u/jane.doe%40example.com"), "https://www.inspectortrust.com/u/:id");
  assert.equal(u("/r/3f2b8c1e-7a4d-4e5f-9b1a-0c2d3e4f5a6b"), "https://www.inspectortrust.com/r/:id");
  assert.equal(u("/privacy"), "https://www.inspectortrust.com/privacy");
});

test("beforeSend drops events whose URL cannot be parsed", async () => {
  const { analyticsBeforeSend } = await load();
  assert.equal(analyticsBeforeSend({ type: "pageview", url: "not a url" }), null);
  assert.equal(analyticsBeforeSend({ type: "pageview" }), null);
  assert.equal(analyticsBeforeSend(null), null);
});

test("only the standard <Analytics /> is installed: no track() import, no Speed Insights, no custom events", () => {
  const files = walk(SRC).filter((f) => /\.(jsx?|mjs|tsx?)$/.test(f));
  let analyticsImports = 0;
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    const imports = src.match(/import[^;]*from\s*["']@vercel\/(analytics|speed-insights)[^"']*["']/g) || [];
    for (const imp of imports) {
      analyticsImports++;
      assert.doesNotMatch(imp, /\btrack\b/, f + " must not import track");
      assert.doesNotMatch(imp, /speed-insights/, f + " must not import Speed Insights");
    }
    assert.doesNotMatch(src, /\btrack\s*\(/, f + " must not call track()");
    assert.doesNotMatch(src, /window\.va\b|\bva\s*\(/, f + " must not call the va() API directly");
  }
  assert.equal(analyticsImports, 1);
  const main = fs.readFileSync(path.join(SRC, "main.jsx"), "utf8");
  assert.match(main, /import \{ Analytics \} from "@vercel\/analytics\/react";/);
  assert.equal((main.match(/<Analytics\b/g) || []).length, 1);
  assert.match(main, /<Analytics beforeSend=\{analyticsBeforeSend\} \/>/);
});

test("Privacy Policy carries the analytics amendment and the new Last updated date", async () => {
  const jsx = fs.readFileSync(path.join(SRC, "PrivacyPolicy.jsx"), "utf8");
  assert.match(jsx, /PRIVACY_LAST_UPDATED_DATE = "December 14, 2026"/);
  assert.match(jsx, /PRIVACY_EFFECTIVE_DATE = "December 4, 2026"/);
  assert.match(jsx, /We use Vercel Web Analytics, provided by our hosting provider Vercel, to understand how the Service is used/);
  assert.match(jsx, /reset daily, to count visits without identifying you\. We do not use third-party advertising cookies or pixels for targeted advertising\. If we add any other analytics or advertising tool, we will update this policy first and name the provider\./);
  assert.doesNotMatch(jsx, /we do not currently use a third-party analytics tag/);
  if (fs.existsSync(AMENDMENT)) {
    const quotes = fs.readFileSync(AMENDMENT, "utf8").split("\n").filter((l) => l.startsWith("> ")).map((l) => l.slice(2));
    assert.ok(jsx.includes(quotes[1]), "amendment text must appear verbatim");
    assert.ok(!jsx.includes(quotes[0]), "old Section 9 sentence must be gone");
  }
});
