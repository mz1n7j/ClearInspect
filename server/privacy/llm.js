// Redact-before-send for third-party LLM calls (Anthropic today). Only redacted text may leave the server.
// Policy: (1) redact() + deterministic party/address scrub, (2) assertPublishable-style scan must be clean or the call is refused,
// (3) never send inspector/company/license/address/party emails (pass coarse year_built/type/state only),
// (4) vendor must be on zero-retention / no-training terms; (5) log only token counts and requestId.
const { redact, scan } = require("./redact");
function prepareForLLM(text, { maxChars = 100000 } = {}) {
  const clean = redact(String(text || "").slice(0, maxChars));
  if (scan(clean).length) { const e = new Error("LLM_INPUT_NOT_CLEAN"); e.code = "LLM_INPUT_NOT_CLEAN"; throw e; } // fail closed
  return clean;
}
module.exports = { prepareForLLM };
