// Verified address lookup (VAL): every user-facing string lives here so Legal
// can review one file. Dev does not edit wording. Strings marked LEGAL-REVIEW
// are working copy that Legal has not signed off yet. Lazy chunk only.
// Spec: /workspace/inspector-trust-legal/address-lookup/verified-address-lookup-spec.md

export const VAL_CONTACT_EMAIL = "inspectortrustfeedback@gmail.com";

export const VAL_COPY = {
  navLabel: "Verified properties",
  title: "Verified properties",
  // Marketing line: always "for verified owners and buyers".
  intro: "For verified owners and buyers.",
  explainer:
    "For verified owners and buyers. We don't confirm whether any report exists for an address until access is approved.",
  capOf: (used, max) => `${used} of ${max} verified properties`,
  capReached: "Contact us to request a higher limit.",
  requestAccess: "Request access to a property",
  noGrants: "You have no verified properties yet.",
  yourProperties: "Your verified properties",
  yourRequests: "Your requests",
  open: "Open",
  close: "Close this verification",
  closeConfirm: "Close this verification? Your access to this property ends and the slot is freed.",
  emptyView: "No shareable reports are available for this address.",
  reportsHeading: "Reports for this property",
  inspectedIn: (year) => `Inspected in ${year}`,
  photosHeading: "Treated defect photos",
  photoUnavailable: "Photo unavailable.",
  reportProblem: "Report a problem with this report",
  loading: "Loading…",
  back: "← Back",
  // Generic error: never says whether a record exists.
  unavailable: "This isn't available.",
  rateLimited: "Please try again later.",
  emailUnconfirmed: "Confirm your email address first, then try again.",
  genericError: "Something went wrong. Please try again.",
  signInRequired: "Sign in to use verified properties.",
  signIn: "Sign In →",
  idleReset: "For your security this view was cleared. Open it again from Verified properties.",
  tamperReset: "This view was reset. Open it again from Verified properties.",

  // Watermark. Tile text: accountRef · Chicago time · notice (spec 8.3).
  watermarkNotice: "Confidential. For the verified user only. No redistribution.",

  // Request wizard
  wizardTitle: "Request access to a property",
  stepLabel: (n, total) => `Step ${n} of ${total}`,
  roleHeading: "Who are you for this property?",
  roles: {
    owner: { label: "Current owner", hint: "You currently own the property." },
    buyer: { label: "Buyer under contract", hint: "You have an executed purchase contract." },
    realtor: { label: "Licensed Texas realtor", hint: "An active TREC license plus a link to this property." },
  },
  uploaderRole: {
    label: "I uploaded the report",
    hint: "You can see reports you uploaded yourself under My Reports. No verification is needed.",
    go: "Go to My Reports",
  },
  addressHeading: "Property address",
  addressNote: "Used only for this request. It is never shown in a web address or saved in your browser.",
  fields: {
    line1: "Street address",
    unit: "Unit (optional)",
    city: "City",
    state: "State",
    zip5: "ZIP code",
    legalName: "Your full legal name",
    entityName: "Entity name (only if the property is held by an entity)",
    trecLicense: "TREC license number",
    linkPath: "How are you connected to this property?",
    listingRef: "Listing source and listing ID",
    clientEmail: "Your client's Inspector Trust account email",
  },
  linkPaths: {
    listing: "I am the listing agent on an active listing",
    contract: "I am named on the executed purchase contract",
    client: "My client (the verified owner or buyer) will confirm",
  },
  clientEmailNote: "We email your client a one-click confirmation. We never tell you whether the email matched an account.",
  evidenceHeading: "Evidence",
  evidenceKinds: {
    proof: { label: "Proof of ownership", hint: "For example a tax bill, deed, closing statement or utility bill." },
    authority: { label: "Entity authority document", hint: "Shows you may act for the entity." },
    contract: { label: "Executed purchase contract", hint: "The complete, signed contract." },
    listing_evidence: { label: "Listing evidence (optional)", hint: "A screenshot or printout of the active listing." },
  },
  evidenceRules: "PDF, JPG, PNG or WebP, up to 10 MB each.",
  addFile: "Choose file",
  removeFile: "Remove",
  attestHeading: "Attestation",
  // LEGAL-REVIEW: attestation text, from spec section 4 intake.
  attestation:
    "I attest that the evidence I am submitting is true, unaltered, and submitted only for this verification.",
  agreeLinks: { terms: "Terms & Conditions", privacy: "Privacy Policy", contact: "Contact and takedown" },
  next: "Next",
  submit: "Submit request",
  submitting: "Submitting…",
  // LEGAL-REVIEW: the "two business days" wording is a company target.
  received: "Request received. We review within two business days.",
  partialUpload:
    "Your request was received, but a file could not be uploaded. Open the request and add the file again.",
  invalid: {
    role: "Choose a role to continue.",
    line1: "Enter the street address.",
    city: "Enter the city.",
    state: "Enter the two-letter state.",
    zip5: "Enter a 5-digit ZIP code.",
    legalName: "Enter your full legal name.",
    trecLicense: "Enter your TREC license number.",
    linkPath: "Choose how you are connected to this property.",
    listingRef: "Enter the listing source and ID.",
    clientEmail: "Enter your client's account email.",
    evidence: "Add the required evidence.",
    attest: "Check the attestation to continue.",
  },
  fileErrors: {
    type: "Use a PDF, JPG, PNG or WebP file.",
    size: "That file is larger than 10 MB.",
    count: "You can add up to 5 files per type.",
    empty: "That file is empty.",
  },

  // Request status
  statusLabels: {
    received: "Received, in review",
    needs_more_evidence: "Needs more evidence",
    approved: "Approved",
    denied: "Not approved",
    revoked: "Ended",
    expired: "Expired",
    closed: "Closed",
  },
  // LEGAL-REVIEW: generic denial copy. No reasons, no record details.
  deniedGeneric: "Verification was not successful.",
  deniedAgain: "You can start a new request with additional evidence.",
  addEvidence: "Add evidence",
  startNew: "Start a new request",
  endedGeneric: "This access has ended.",

  // Realtor confirmation landing (client confirms or declines the realtor)
  confirmTitle: "Confirm access for your realtor",
  confirmBody: "Confirm or decline this realtor's access to your verified property.",
  confirmDone: "Thank you. Your choice was recorded.",
  confirmYes: "Confirm access",
  confirmNo: "Decline",
};


// Only used behind VAL_PDF_ENABLED, kept apart so the strings drop out of the
// VAL chunk when that flag is off.
export const VAL_PDF_COPY = {
  button: "Download watermarked PDF",
  busy: "Preparing PDF…",
};
