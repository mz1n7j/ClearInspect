// Verified address lookup (VAL): watermark helpers. Pure, no DOM, no storage.
// Tile text (spec 8.3): accountRef · Chicago time · notice. The mark never
// carries an address, an ID document or an email.
import { VAL_COPY } from "./valCopy.mjs";

export const WATERMARK_TZ = "America/Chicago";

// "Dec 4, 2026, 10:47 PM CST", always in Chicago time.
export function formatChicago(input) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: WATERMARK_TZ, year: "numeric", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(d);
}

// Two lines per tile so the text fits a diagonal tile:
// [accountRef · Chicago time, notice].
export function watermarkLines(wm, now) {
  const w = wm && typeof wm === "object" ? wm : {};
  const when = now != null ? now : w.issuedAtUtc || w.issuedAt || new Date();
  const stamp = formatChicago(when) || formatChicago(new Date());
  const notice = typeof w.notice === "string" && w.notice ? w.notice : VAL_COPY.watermarkNotice;
  return [`${w.accountRef} · ${stamp}`, notice];
}

export function watermarkText(wm, now) {
  const w = wm && typeof wm === "object" ? wm : {};
  const when = now != null ? now : w.issuedAtUtc || w.issuedAt || new Date();
  const stamp = formatChicago(when) || formatChicago(new Date());
  const notice = typeof w.notice === "string" && w.notice ? w.notice : VAL_COPY.watermarkNotice;
  return `${w.accountRef} · ${stamp} · ${notice}`;
}

// Geometry for the repeating diagonal pattern (SVG <pattern> in pixels).
export const WATERMARK_TILE = { width: 520, height: 190, angle: -28, fontSize: 13 };

// Xml-escape for the text placed into SVG markup (the text comes from the
// server, so it is never trusted as markup).
export function escapeXml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
