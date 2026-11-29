// Frontend-only flag for early-access free mode.
// Default is off (free). To show checkout UI again, rebuild with
// VITE_PAYMENTS_ENABLED=true — the backend must also enable billing
// (BILLING_ENABLED on backend-privacy-foundation).
export const PAYMENTS_ENABLED = String(
  (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_PAYMENTS_ENABLED) || "false"
).toLowerCase() === "true";

// Public registry, rankings, inspector profiles, and per-report pages
// stay hidden for logged-out visitors until aggregate endpoints can
// enforce Legal's k=10 / 20k-resident location rules (state or metro
// by default; city or ZIP3 only when both thresholds are met; never ZIP5).
// Rebuild with VITE_PUBLIC_REGISTRY_ENABLED=true to show them.
export const PUBLIC_REGISTRY_ENABLED = String(
  (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_PUBLIC_REGISTRY_ENABLED) || "false"
).toLowerCase() === "true";
