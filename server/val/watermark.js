// VAL watermark payload (server-issued; the client never derives accountRef). No address, email or ID in the mark.
const NOTICE = "Confidential. For the verified user only. No redistribution.";

function accountRef(userId) { return require("../privacy/crypto").publicId("acct", userId); }

// ISO-like America/Chicago timestamp with offset, e.g. 2026-12-04T22:47:00-06:00.
function chicagoIso(d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  }).formatToParts(d).map((p) => [p.type, p.value]));
  const off = (parts.timeZoneName || "GMT-06:00").replace("GMT", "") || "+00:00";
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${off}`;
}

function watermarkFor(userId, now = new Date()) {
  return { accountRef: accountRef(userId), issuedAt: chicagoIso(now), issuedAtUtc: now.toISOString().replace(/\.\d{3}Z$/, "Z"), notice: NOTICE };
}

// Text burned into photos: ASCII only (the bitmap font covers printable ASCII).
const tileText = (wm) => `${wm.accountRef} | ${wm.issuedAt} | CONFIDENTIAL - VERIFIED USER ONLY`;

module.exports = { NOTICE, accountRef, chicagoIso, watermarkFor, tileText };
