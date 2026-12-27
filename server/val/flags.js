// VAL server flags: each OFF unless the env var is exactly "true". VAL_ENABLED never goes on without Ryan.
const { flagOn } = require("../flags");
const valEnabled = () => flagOn("VAL_ENABLED");
// Consent capture at upload may ship before VAL itself; it also means migration 0009 is applied.
const consentCaptureEnabled = () => flagOn("UPLOAD_SHARING_CONSENT_ENABLED") || valEnabled();
// Destructive proof deletion in the maintenance cron; dry-run (counts only) unless exactly "true".
const proofDeletionExecute = () => flagOn("VAL_PROOF_DELETION_EXECUTE");
// Same rule as CR-08 on hotfix/at-rest-limits-and-email-confirm: a confirmed auth email is required.
const isEmailConfirmed = (user) => !!(user && user.email_confirmed_at);
module.exports = { valEnabled, consentCaptureEnabled, proofDeletionExecute, isEmailConfirmed };
