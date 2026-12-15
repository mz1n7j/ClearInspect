// Smoke-test the jsPDF 3.x calls used by ReportView.exportPDF in src/App.jsx.
// Synthetic report copy only. Run: node --test test/exportPdf.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("node:url");

const APP_SRC = fs.readFileSync(path.join(__dirname, "../src/App.jsx"), "utf8");

test("App.jsx still dynamically imports jsPDF and uses the expected API", () => {
  assert.match(APP_SRC, /const\s*\{\s*jsPDF\s*\}\s*=\s*await\s*import\s*\(\s*["']jspdf["']\s*\)/);
  assert.match(APP_SRC, /new jsPDF\(\{orientation:"portrait",unit:"mm",format:"letter"\}\)/);
  for (const method of [
    "setFillColor", "setDrawColor", "setTextColor", "addPage", "rect",
    "setFontSize", "setFont", "text", "splitTextToSize", "setLineWidth",
    "roundedRect", "line", "save",
  ]) {
    assert.match(APP_SRC, new RegExp(`doc\\.${method}\\s*\\(`), `missing doc.${method}`);
  }
  assert.match(APP_SRC, /doc\.save\("InspectorTrust_Report\.pdf"\)/);
});

test("jsPDF 3.x generates a PDF with the same calls the export path uses", async () => {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter" });
  const W = 215.9, m = 18, cW = W - m * 2;
  let y = 0;
  const h2r = (h) => {
    let x = h.replace("#", "");
    if (x.length === 3) x = x.split("").map((c) => c + c).join("");
    return [parseInt(x.slice(0, 2), 16), parseInt(x.slice(2, 4), 16), parseInt(x.slice(4, 6), 16)];
  };
  const sc = (hex, t = "text") => {
    const [r, g, b] = h2r(hex);
    t === "fill" ? doc.setFillColor(r, g, b) : t === "draw" ? doc.setDrawColor(r, g, b) : doc.setTextColor(r, g, b);
  };
  const ap = () => { doc.addPage(); y = m; };

  sc("#0e0e0e", "fill"); doc.rect(0, 0, W, 279.4, "F");
  sc("#C8A84B", "fill"); doc.rect(0, 0, W, 2, "F");
  y = 50; doc.setFontSize(9); doc.setFont("helvetica", "normal"); sc("#C8A84B");
  doc.text("INSPECTORTRUST · INSPECTION REPORT ANALYSIS", W / 2, y, { align: "center" });
  y = 68; doc.setFontSize(22); doc.setFont("helvetica", "bold"); sc("#f0f0f0");
  const inspName = "INSPECTION ANALYSIS";
  const nL = doc.splitTextToSize(inspName, cW); doc.text(nL, W / 2, y, { align: "center" }); y += nL.length * 10;
  const locLine = "Location withheld";
  doc.setFontSize(11); sc("#C8A84B"); doc.text(String(locLine), W / 2, y + 4, { align: "center" });
  const cy2 = 152;
  sc("#1a1a1a", "fill"); sc("#C8A84B", "draw"); doc.setLineWidth(0.6); doc.roundedRect(W / 2 - 70, cy2 - 16, 140, 32, 3, 3, "FD");
  doc.setFontSize(10); doc.setFont("helvetica", "normal"); sc("#ccc");
  doc.text("2 of 8 standard sections not addressed", W / 2, cy2, { align: "center" });
  sc("#111", "fill"); sc("#2a2a2a", "draw"); doc.setLineWidth(0.3); doc.roundedRect(m, 185, cW, 30, 3, 3, "FD");
  doc.setFontSize(8); sc("#888");
  doc.text("LOCATION", m + 6, 196); doc.text("DATE", m + 6, 204);
  sc("#ccc"); doc.text(String(locLine), m + 42, 196); doc.text("2026-01-15", m + 42, 204);
  doc.setFontSize(6); doc.setFont("helvetica", "italic"); sc("#333");
  doc.text(doc.splitTextToSize("DISCLAIMER: AI-generated analysis. Not a legal determination or official licensing board finding.", cW), W / 2, 252, { align: "center" });
  sc("#C8A84B", "fill"); doc.rect(0, 277, W, 2, "F");
  ap();
  const sh = (title) => {
    sc("#C8A84B", "fill"); doc.rect(m, y - 4, 3, 10, "F"); doc.setFontSize(8); doc.setFont("helvetica", "bold"); sc("#C8A84B"); doc.text(title, m + 6, y + 3); y += 12; sc("#1e1e1e", "draw"); doc.setLineWidth(0.2); doc.line(m, y - 2, W - m, y - 2); y += 4;
  };
  doc.setFontSize(7); sc("#444"); doc.text("INSPECTORTRUST", m, y); doc.text("Report · 2026-01-15", W - m, y, { align: "right" });
  sc("#C8A84B", "fill"); doc.rect(m, y + 2, cW, 0.4, "F"); y += 10;
  sh("AI SUMMARY"); doc.setFontSize(10); doc.setFont("helvetica", "italic"); sc("#aaa");
  const sL = doc.splitTextToSize("Roof shows normal wear for age.", cW); doc.text(sL, m, y); y += sL.length * 5.5 + 8;
  sh("DEAL BREAKERS / MAJOR CONCERNS");
  sc("#e74c3c", "fill"); doc.rect(m, y - 3, 2.5, 2.5, "F"); doc.setFontSize(9); doc.setFont("helvetica", "normal"); sc("#ddd");
  const ls = doc.splitTextToSize("Active leak near chimney — further evaluation recommended.", cW - 8); doc.text(ls, m + 6, y);

  assert.strictEqual(typeof doc.save, "function");
  const bytes = new Uint8Array(doc.output("arraybuffer"));
  assert.ok(bytes.length > 1000);
  assert.strictEqual(String.fromCharCode(...bytes.slice(0, 5)), "%PDF-");
  assert.strictEqual(doc.getNumberOfPages(), 2);

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const workerPath = path.join(__dirname, "../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
  const pdf = await pdfjs.getDocument({ data: bytes, isEvalSupported: false }).promise;
  assert.strictEqual(pdf.numPages, 2);
  let text = "";
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    text += content.items.map((it) => it.str).join(" ") + "\n";
  }
  await pdf.destroy();
  assert.match(text, /INSPECTORTRUST/);
  assert.match(text, /INSPECTION REPORT ANALYSIS/);
  assert.match(text, /Location withheld/);
  assert.match(text, /AI SUMMARY/);
  assert.match(text, /Roof shows normal wear for age/);
  assert.match(text, /Active leak near chimney/);
});
