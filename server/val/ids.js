// Opaque VAL ids (HMAC publicId, 22-char body). The client rejects anything without the expected prefix;
// the server does the same before touching the database.
const PREFIXES = { request: "vrq", grant: "grt", evidence: "evd", photo: "img", account: "acct", address: "addr", withhold: "whd", report: "rpt" };
const RX = Object.fromEntries(Object.entries(PREFIXES).map(([k, p]) => [k, new RegExp(`^${p}_[A-Za-z0-9_-]{22}$`)]));
const isId = (kind, v) => typeof v === "string" && RX[kind].test(v);
const mint = (kind, internal) => require("../privacy/crypto").publicId(PREFIXES[kind], internal);
const addressKey = (addressHash) => mint("address", `addr|${addressHash}`);
module.exports = { PREFIXES, isId, mint, addressKey };
