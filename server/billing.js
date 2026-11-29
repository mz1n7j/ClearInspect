// Server-side billing kill switch. Default OFF: the platform is free during beta (owner decision).
// BILLING_ENABLED must be exactly "true" to enable any Stripe session creation, subscription writes, or paywalls.
// Never read this flag from the client or from request input.
const billingEnabled = () => process.env.BILLING_ENABLED === "true";

const FREE_BETA = Object.freeze({
  freeBeta: true,
  billing: "disabled",
  message: "InspectorTrust is free during beta. No payment is required and no charge was made.",
});
const sendFreeBeta = (res) => res.status(200).json({ ...FREE_BETA });

// Entitlement: with billing off, any AUTHENTICATED user has free access (callers must authenticate first;
// this never grants anything to anonymous callers). With billing on, defer to the paid-status check passed in.
function hasAccess({ user, paidOk }) {
  if (!user || !user.id) return false;
  return billingEnabled() ? !!paidOk : true;
}

module.exports = { billingEnabled, sendFreeBeta, hasAccess, FREE_BETA };
