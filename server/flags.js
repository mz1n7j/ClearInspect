// Server-side feature flags. Each is OFF unless the env var is exactly "true" (never read from the client).
const flagOn = (name) => process.env[name] === "true";
// AI_ANALYSIS_ENABLED: when off there is no model call at all (parse falls back to a local, model-free
// coarse extractor; analyze/ingest refuses with AI_ANALYSIS_DISABLED and stores nothing).
const aiAnalysisEnabled = () => flagOn("AI_ANALYSIS_ENABLED");
module.exports = { flagOn, aiAnalysisEnabled };
