// Optional "Sharing Consent" on report upload (approved text, v1; Legal,
// Dec 4, 2026). Gated by UPLOAD_SHARING_CONSENT_ENABLED. Unchecked by
// default, never required to upload. Do not edit the wording here: a new
// wording is a new consentVersion.
export const CONSENT_VERSION = "v1";

export const CONSENT_LABEL =
  "Share this report's findings with future verified owners and buyers of this property (optional)";

export const CONSENT_HELPER =
  "If you check this, people we verify as later owners or buyers of this property can see the inspection findings and defect photos. We remove your name, contact details and other personal information first, and the report is never shown publicly. You can withdraw this anytime for future viewers by emailing inspectortrustfeedback@gmail.com.";

// The object sent with the upload, only when the flag is on.
export function buildSharingConsent(checked, now) {
  const when = now instanceof Date ? now : new Date();
  return {
    shareWithVerified: checked === true,
    consentVersion: CONSENT_VERSION,
    consentedAt: when.toISOString(),
  };
}
