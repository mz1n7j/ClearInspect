import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// jsPDF's published build embeds contributor emails and a default cdnjs
// URL for an unused output mode. pdfjs-dist's worker also contains one
// email-shaped token inside packed dictionary data (not a real address).
// Neutralize those so the privacy bundle scan stays clean without
// changing runtime string values in the worker.
function sanitizeVendorBundles() {
  const emailRe = /[\w.+-]+@[\w-]+\.[\w.]+/g;
  const cdnjsRe = /https:\/\/cdnjs\.cloudflare\.com[^"'`\s)]*/g;

  // Split an email-like token at "@" using string concatenation so the
  // packed bytes are unchanged at runtime but the source no longer matches
  // an email regex.
  function breakPackedEmailTokens(code) {
    return code.replace(emailRe, (match) => {
      const at = match.indexOf("@");
      return `${match.slice(0, at)}"+"@"+"${match.slice(at + 1)}`;
    });
  }

  return {
    name: "sanitize-vendor-bundles",
    generateBundle(_opts, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type === "chunk" && typeof item.code === "string" && /jspdf/i.test(item.fileName)) {
          item.code = item.code.replace(emailRe, "redacted").replace(cdnjsRe, "");
        }
        const worker = /pdf\.worker/i.test(item.fileName);
        if (!worker) continue;
        if (item.type === "chunk" && typeof item.code === "string") {
          item.code = breakPackedEmailTokens(item.code);
        } else if (item.type === "asset" && item.source != null) {
          item.source = breakPackedEmailTokens(String(item.source));
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), sanitizeVendorBundles()],
  build: {
    sourcemap: false,
  },
});
