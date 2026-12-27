// Server-side feature flags. Each is OFF unless the env var is exactly "true" (never read from the client).
const flagOn = (name) => process.env[name] === "true";
const { spendCapUsd } = require("./rateLimit");
// AI_ANALYSIS_ENABLED is honored only when a positive daily spend cap is also configured.
// Rate limits are enforced at the call site; the cap is required before the flag can take effect.
const aiAnalysisEnabled = () => flagOn("AI_ANALYSIS_ENABLED") && spendCapUsd() != null;
module.exports = { flagOn, aiAnalysisEnabled };
