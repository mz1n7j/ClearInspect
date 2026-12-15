// Verified address lookup (VAL): every user-facing string lives here so Legal
// can review one file. Dev does not edit wording. Legal signed off on this copy
// on Dec 14, 2026. Lazy chunk only.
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
  emailUnconfirmed: "Confirm your email to continue",
  emailUnconfirmedBody: "Check the inbox for your account, confirm the address, then come back here.",
  // friendly messages for named error codes. No record details.
  capReachedError: "You've reached the limit of verified properties. Close one, or contact us to request a higher limit.",
  rateLimited: "Please try again later.",
  uploadExpired: "The upload window expired. Choose the file and try again.",
  evidenceRejected: "That file couldn't be accepted. Use a PDF, JPG, PNG or WebP under 10 MB.",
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
    closingDate: "Closing date (optional)",
  },
  // labels for the four realtor authorization paths in the backend contract.
  linkPaths: {
    listing_agreement: "I have a listing agreement for this property",
    buyer_representation: "I have a buyer-representation agreement for this property",
    contract: "I am named on the executed purchase contract",
    client_authorization: "I have written authorization from my client for this property",
  },
  evidenceHeading: "Evidence",
  evidenceKinds: {
    ownership_proof: { label: "Proof of ownership", hint: "For example a tax bill, deed, closing statement or utility bill." },
    authority_doc: { label: "Entity authority document", hint: "Shows you may act for the entity." },
    executed_contract: { label: "Executed purchase contract", hint: "The complete, signed contract." },
    realtor_authorization: { label: "Written authorization for this property", hint: "A listing agreement, buyer-representation agreement, executed contract naming you, or written client authorization." },
    other: { label: "Additional document (optional)", hint: "Anything else that supports this request." },
  },
  evidenceRules: "PDF, JPG, PNG or WebP, up to 10 MB each. Up to 10 files per request.",
  addFile: "Choose file",
  removeFile: "Remove",
  attestHeading: "Attestation",
  attestation:
    "I confirm that I am the person named in this request, that my connection to this property is as I described, and that the information and documents I submit are true, complete, and unaltered. I understand that false verification will end my access and may close my account. I agree not to share, repost, or download anything I view, except as the Terms allow.",
  agreeLinks: { terms: "Terms & Conditions", privacy: "Privacy Policy", contact: "Contact and takedown" },
  next: "Next",
  submit: "Submit request",
  submitting: "Submitting…",
  // "usually" is deliberate: a target, not a promise.
  received: "Request received. We usually review requests within two business days.",
  partialUpload:
    "Your request was received, but a file could not be uploaded. Open the request and add the file again.",
  invalid: {
    role: "Choose a role to continue.",
    line1: "Enter the street address.",
    city: "Enter the city.",
    state: "Enter the two-letter state.",
    zip5: "Enter a 5-digit ZIP code.",
    legalName: "Enter your full legal name.",
    trecLicense: "Enter your TREC license number (4 to 10 digits).",
    linkPath: "Choose how you are connected to this property.",
    closingDate: "Use a date in YYYY-MM-DD form, or leave this blank.",
    evidence: "Add the required evidence.",
    attest: "Check the attestation to continue.",
  },
  fileErrors: {
    type: "Use a PDF, JPG, PNG or WebP file.",
    size: "That file is larger than 10 MB.",
    count: "You can add up to 10 files per request.",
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
  // Generic denial copy. No reasons, no record details.
  deniedGeneric: "We couldn't verify this request.",
  deniedAgain: `You can start a new request with additional evidence, or email ${VAL_CONTACT_EMAIL} if you think this is a mistake.`,
  addEvidence: "Add evidence",
  startNew: "Start a new request",
  endedGeneric: "This access has ended.",

  // Realtor confirmation landing (client confirms or declines the realtor)
  confirmTitle: "Confirm access for your realtor",
  confirmBody: "Confirm or decline this realtor's access to your verified property.",
  confirmDone: "Thank you. Your choice was recorded.",
  confirmYes: "Confirm access",
  confirmNo: "Decline",

  // owner withhold. Free; takes effect only after staff verify
  // ownership, then ends access for everyone at the address, including the owner.
  withholdAction: "Withhold reports for this address",
  withholdConfirm: "This asks us to stop sharing reports for this address. It takes effect after we verify you own it, and it ends access for everyone at this address, including you. Continue?",
  withholdHeading: "Withhold requests",
  withholdStatuses: {
    pending_review: "Under review",
    active: "Active — reports for this address are withheld",
    rejected: "Not approved",
    cleared: "No longer in effect",
  },
  withholdSubmitted: "Your withhold request was received and is under review.",
};


// Only used behind VAL_PDF_ENABLED, kept apart so the strings drop out of the
// VAL chunk when that flag is off.
export const VAL_PDF_COPY = {
  button: "Download watermarked PDF",
  busy: "Preparing PDF…",
};
