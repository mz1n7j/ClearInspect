// Self-hosted pdf.js 5.7.284, legacy build (no CDN). The modern build uses
// APIs such as Promise.withResolvers that are missing on iOS Safari before
// 17.4; the legacy build polyfills them. Worker is a same-origin Vite ?url asset.
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.min.mjs";
import pdfWorker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

export async function extractPdfText(file, { maxPages = 40 } = {}) {
  const data = new Uint8Array(await file.arrayBuffer());
  // isEvalSupported is false on every getDocument call. pdfjs-dist 5.7
  // no longer evaluates font programs (CVE-2024-4367), but we still pass
  // the flag so a future option regression cannot turn eval back on.
  const pdf = await pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
  let text = "";
  for (let i = 1; i <= Math.min(pdf.numPages, maxPages); i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    text += content.items.map((it) => it.str).join(" ") + "\n";
  }
  return text;
}
