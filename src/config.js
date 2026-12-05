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
// Staff tools load from a separate chunk only after a server-verified
// role check (POST /api/auth {action:"me"} returning 200 + role); the
// role is never read from localStorage. Rebuild with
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

// Inspector letter grades, rankings, Inspector of the Month, and
// risk / fraud-level labels (including renamed "completeness flags"
// that still show Low/Moderate/High). Default is off. Grade and risk
// UI lives in the staff lazy chunk (src/staffViews.jsx), loaded only
// after a server-verified staff check. Rebuild with
// VITE_GRADES_ENABLED=true if a future staff endpoint should also
// honor this flag; it is not imported by the main non-staff UI.
export const GRADES_ENABLED = String(
  (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_GRADES_ENABLED) || "false"
).toLowerCase() === "true";

// Report photo gallery (the "Photos" tab on a report). Default is off.
// api/template.js get_photos looks the report up by its raw database id
// and does not resolve a public "rpt_..." id, but the client only holds
// public ids now. Turn on (VITE_REPORT_PHOTOS_ENABLED=true) only after
// the backend resolves rpt_ ids in get_photos.
export const REPORT_PHOTOS_ENABLED = String(
  (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_REPORT_PHOTOS_ENABLED) || "false"
).toLowerCase() === "true";

// Filing a grade dispute from a report. Default is off. api/disputes.js
// "file" stores body.reportId as report_id without resolving "rpt_..."
// to the internal id, while "active" maps stored ids to public ids, so a
// dispute filed with a public id would be stored under the wrong key.
// Turn on (VITE_DISPUTE_FILING_ENABLED=true) after the backend resolves
// rpt_ ids in "file". Reviewing existing disputes is not affected.
export const DISPUTE_FILING_ENABLED = String(
  (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_DISPUTE_FILING_ENABLED) || "false"
).toLowerCase() === "true";

// Show the Review queue link to dispute_analyst accounts as well as admins.
// Default is off: on current main, review_queue / review_approve / review_reject
// are admin-only and a dispute_analyst would get 403. Turn on
// (VITE_REVIEW_QUEUE_ANALYST_ENABLED=true) after hotfix/metrics-and-indexes
// is deployed, which grants those modes (and the staff get_reports view) to
// dispute_analyst. delete_report stays admin-only regardless of this flag.
export const REVIEW_QUEUE_ANALYST_ENABLED = String(
  (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_REVIEW_QUEUE_ANALYST_ENABLED) || "false"
).toLowerCase() === "true";
