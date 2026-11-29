// Frontend-only flag for early-access free mode.
// Default is off (free). To show checkout UI again, rebuild with
// VITE_PAYMENTS_ENABLED=true — the backend must also enable billing
// (BILLING_ENABLED on backend-privacy-foundation).
export const PAYMENTS_ENABLED = String(
  (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_PAYMENTS_ENABLED) || "false"
).toLowerCase() === "true";

// Registry, rankings, inspector directory, reports dashboard, and
// per-report/shared pages. Default is off for EVERY user, including
// signed-in accounts (signup is free, so "logged in" is not private).
// Admins and dispute analysts are exempt. Rebuild with
// VITE_PUBLIC_REGISTRY_ENABLED=true to show the catalog to everyone.
// Location rules when this is later enabled: state or metro by default;
// city or ZIP3 only when k>=10 and the area has 20k+ residents; never ZIP5.
export const PUBLIC_REGISTRY_ENABLED = String(
  (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_PUBLIC_REGISTRY_ENABLED) || "false"
).toLowerCase() === "true";

// Privacy Policy and Contact/takedown pages. Default is off: no routes
// are advertised and no approved copy is bundled. Rebuild with
// VITE_PRIVACY_PAGES_ENABLED=true once Legal signs off on the content.
export const PRIVACY_PAGES_ENABLED = String(
  (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_PRIVACY_PAGES_ENABLED) || "false"
).toLowerCase() === "true";
