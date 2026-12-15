// Generates a synthetic PDF and extracts text with the same pdfjs-dist
// version and isEvalSupported:false flag used by src/extractPdfText.js.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("node:url");

const SRC = fs.readFileSync(path.join(__dirname, "../src/extractPdfText.js"), "utf8");

test("every getDocument call in src/ sets isEvalSupported: false", () => {
  const calls = [...SRC.matchAll(/getDocument\s*\(([^)]*)\)/g)];
  assert.ok(calls.length >= 1, "expected at least one getDocument call");
  for (const m of calls) {
    assert.match(m[1], /isEvalSupported\s*:\s*false/);
  }
  const srcDir = path.join(__dirname, "../src");
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (
    e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]
  ));
  for (const f of walk(srcDir).filter((p) => /\.(js|jsx|mjs|ts|tsx)$/.test(p))) {
    if (path.resolve(f) === path.resolve(path.join(__dirname, "../src/extractPdfText.js"))) continue;
    const t = fs.readFileSync(f, "utf8");
    assert.doesNotMatch(t, /getDocument\s*\(/, `${f} must not call getDocument`);
  }
});

test("extracts text from a generated PDF with isEvalSupported: false", async () => {
  const { jsPDF } = require("jspdf");
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter" });
  doc.text("InspectorTrust smoke test page", 20, 20);
  const bytes = new Uint8Array(doc.output("arraybuffer"));

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const workerPath = path.join(__dirname, "../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;

  const pdf = await pdfjs.getDocument({ data: bytes, isEvalSupported: false }).promise;
  assert.strictEqual(pdf.numPages, 1);
  const page = await pdf.getPage(1);
  const content = await page.getTextContent();
  const text = content.items.map((it) => it.str).join(" ");
  assert.match(text, /InspectorTrust smoke test page/);
  await pdf.destroy();
});
