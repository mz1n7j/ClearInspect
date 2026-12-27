// Sharing Consent parser (spec §5 + frontend src/sharingConsent.mjs).
// Accepts {shareWithVerified:true, consentVersion:'v1', consentedAt} or boolean true (back-compat).
// Anything else (including shareWithVerified:false, a missing/unknown version, or a string) is no consent.
// The timestamp we persist is always server time; the client's consentedAt is kept only as a reference.
const CURRENT_VERSION = "v1";

function isIsoDate(v) {
  if (typeof v !== "string" || v.length < 10 || v.length > 40) return false;
  const t = Date.parse(v);
  return !isNaN(t);
}

function parseSharingConsent(value) {
  if (value === true) return { consent: true, version: CURRENT_VERSION, clientConsentedAt: null };
  if (!value || typeof value !== "object" || Array.isArray(value)) return { consent: false, version: null, clientConsentedAt: null };
  if (value.shareWithVerified === true && value.consentVersion === CURRENT_VERSION) {
    return { consent: true, version: CURRENT_VERSION, clientConsentedAt: isIsoDate(value.consentedAt) ? value.consentedAt : null };
  }
  return { consent: false, version: null, clientConsentedAt: null };
}

module.exports = { parseSharingConsent, CURRENT_VERSION };
