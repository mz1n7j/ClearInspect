// Strip EXIF/GPS, XMP, IPTC, ICC, comments, thumbnails and every other non-pixel segment from JPEG, PNG and WebP
// before a photo is envelope-encrypted (P2). Pure JS so it runs on Vercel without a native sharp binary.
//
// Each format is rebuilt from an ALLOW-LIST of structural segments/chunks (anything unknown is dropped), and
// everything outside the image stream (data after EOI / IEND / the RIFF size, padding bytes) is discarded.
// Pixel data is not re-encoded. Throws if the input is not a recognized, complete image.

const JPEG = "image/jpeg", PNG = "image/png", WEBP = "image/webp";

function stripImageMetadata(bytes, contentType) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const ct = String(contentType || "").toLowerCase();
  const t = ct === "image/jpg" ? JPEG : ct;
  if (t === JPEG || (buf[0] === 0xff && buf[1] === 0xd8)) return stripJpeg(buf);
  if (t === PNG || (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50)) return stripPng(buf);
  if (t === WEBP || (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP")) return stripWebp(buf);
  throw new Error("UNSUPPORTED_IMAGE");
}

// ── JPEG ────────────────────────────────────────────────────────────────────────────────────────────────────
// Walk every marker. Kept: SOFn, DHT, DAC, DQT, DRI, DNL, SOS (+ its entropy-coded data, RSTn included). Dropped:
// APPn (EXIF/GPS/XMP/IPTC/ICC/MPF/JFIF), COM, TEM, reserved and JPGn markers. After a scan the entropy-coded data is
// consumed up to the next real marker, so multi-scan (progressive) files keep every scan and the loop continues
// until EOI. Anything after EOI (trailers, second images, MPF previews) is discarded; no EOI means rejected.
const JPEG_KEEP = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcc, 0xcd, 0xce, 0xcf, 0xdb, 0xdc, 0xdd]);

function stripJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error("NOT_JPEG");
  const parts = [Buffer.from([0xff, 0xd8])];
  let i = 2, sawSof = false, sawScan = false, sawEoi = false;
  while (i < buf.length) {
    if (buf[i] !== 0xff) throw new Error("BAD_JPEG"); // garbage between segments: refuse rather than copy it
    let j = i;
    while (j < buf.length && buf[j] === 0xff) j++; // fill bytes
    if (j >= buf.length) throw new Error("TRUNCATED_JPEG");
    const marker = buf[j];
    if (marker === 0xd9) { sawEoi = true; break; }
    if (marker === 0x00) throw new Error("BAD_JPEG");
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xd8) { i = j + 1; continue; } // standalone, no payload
    if (j + 2 >= buf.length) throw new Error("TRUNCATED_JPEG");
    const len = (buf[j + 1] << 8) | buf[j + 2];
    if (len < 2 || j + 1 + len > buf.length) throw new Error("TRUNCATED_JPEG");
    const segEnd = j + 1 + len;
    if (marker === 0xda) {
      // SOS header, then entropy-coded data up to the next marker that is not a stuffed 0x00 / RSTn / fill byte.
      let k = segEnd;
      for (;;) {
        if (k >= buf.length) throw new Error("TRUNCATED_JPEG");
        if (buf[k] !== 0xff) { k++; continue; }
        let n = k + 1;
        while (n < buf.length && buf[n] === 0xff) n++;
        if (n >= buf.length) throw new Error("TRUNCATED_JPEG");
        const m = buf[n];
        if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) { k = n + 1; continue; }
        break;
      }
      parts.push(Buffer.from([0xff, 0xda]), buf.subarray(j + 1, k)); // length + header + scan data, normalised marker prefix
      sawScan = true;
      i = k;
      continue;
    }
    if (JPEG_KEEP.has(marker)) {
      if (marker !== 0xc4 && marker !== 0xcc && marker !== 0xdb && marker !== 0xdc && marker !== 0xdd) sawSof = true;
      parts.push(Buffer.from([0xff, marker]), buf.subarray(j + 1, segEnd));
    }
    i = segEnd;
  }
  if (!sawEoi) throw new Error("JPEG_NO_EOI");
  if (!sawSof || !sawScan) throw new Error("JPEG_STRIP_EMPTY");
  parts.push(Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

// ── PNG ─────────────────────────────────────────────────────────────────────────────────────────────────────
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS"]);

function stripPng(buf) {
  if (buf.length < 24 || Buffer.compare(buf.subarray(0, 8), PNG_SIG) !== 0) throw new Error("NOT_PNG");
  const parts = [buf.subarray(0, 8)];
  let i = 8, sawIdat = false, sawIend = false;
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString("ascii", i + 4, i + 8);
    const end = i + 12 + len;
    if (end > buf.length) throw new Error("TRUNCATED_PNG");
    if (PNG_KEEP.has(type)) { parts.push(buf.subarray(i, end)); if (type === "IDAT") sawIdat = true; if (type === "IEND") { sawIend = true; break; } } // data after IEND is dropped
    i = end;
  }
  if (!sawIdat || !sawIend) throw new Error("PNG_STRIP_EMPTY");
  return Buffer.concat(parts);
}

// ── WebP ────────────────────────────────────────────────────────────────────────────────────────────────────
// Allow-list: VP8X, VP8, VP8L, ALPH, ANIM, ANMF (its nested chunks are filtered the same way). EXIF, XMP, ICCP and
// every unknown chunk are dropped; chunk padding bytes are rewritten as zero; bytes after the RIFF size are dropped.
// VP8X flags byte: ICC 0x20, alpha 0x10, EXIF 0x08, XMP 0x04, animation 0x02 (0xc1 reserved). Only alpha and
// animation are kept (mask 0x12), i.e. 0x2c (ICC | EXIF | XMP) is always cleared, and the 3 reserved bytes are zeroed.
const WEBP_KEEP = new Set(["VP8X", "VP8 ", "VP8L", "ALPH", "ANIM", "ANMF"]);
const WEBP_FRAME_KEEP = new Set(["VP8 ", "VP8L", "ALPH"]);
const VP8X_KEEP_FLAGS = 0x12;

function webpChunk(type, payload) {
  const head = Buffer.alloc(8);
  head.write(type, 0, "ascii");
  head.writeUInt32LE(payload.length, 4);
  return Buffer.concat([head, payload, Buffer.alloc(payload.length & 1)]);
}

function webpChunks(buf, start, end, keep, onChunk) {
  const out = [];
  let i = start;
  while (i + 8 <= end) {
    const type = buf.toString("ascii", i, i + 4);
    const len = buf.readUInt32LE(i + 4);
    if (i + 8 + len > end) throw new Error("TRUNCATED_WEBP");
    const next = i + 8 + len + (len & 1); // may run 1 past `end` when the final odd chunk omits its pad byte
    if (keep.has(type)) out.push(onChunk(type, buf.subarray(i + 8, i + 8 + len)));
    i = next;
  }
  return out;
}

function stripWebp(buf) {
  if (buf.length < 20 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") throw new Error("NOT_WEBP");
  const riffEnd = 8 + buf.readUInt32LE(4);
  if (riffEnd > buf.length || riffEnd < 20) throw new Error("TRUNCATED_WEBP");
  let sawImage = false;
  const chunks = webpChunks(buf, 12, riffEnd, WEBP_KEEP, (type, payload) => {
    if (type === "VP8 " || type === "VP8L" || type === "ANMF") sawImage = true;
    if (type === "VP8X") {
      if (payload.length !== 10) throw new Error("BAD_WEBP");
      const p = Buffer.from(payload);
      p[0] = p[0] & VP8X_KEEP_FLAGS;
      p[1] = p[2] = p[3] = 0;
      return webpChunk(type, p);
    }
    if (type === "ANMF") {
      if (payload.length < 16) throw new Error("BAD_WEBP");
      const nested = webpChunks(payload, 16, payload.length, WEBP_FRAME_KEEP, (t, d) => webpChunk(t, d));
      return webpChunk(type, Buffer.concat([payload.subarray(0, 16), ...nested]));
    }
    return webpChunk(type, Buffer.from(payload));
  });
  if (!sawImage) throw new Error("WEBP_STRIP_EMPTY");
  const payload = Buffer.concat(chunks);
  const out = Buffer.alloc(12 + payload.length);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(4 + payload.length, 4);
  out.write("WEBP", 8, "ascii");
  payload.copy(out, 12);
  return out;
}

// True when the image is not already in stripped form (carries metadata, unknown chunks, trailing data, or cannot be
// parsed). Single source of truth: it is exactly "stripping would change the bytes".
function hasMetadataMarkers(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  try { return !stripImageMetadata(b).equals(b); } catch (_) { return true; }
}

module.exports = { stripImageMetadata, stripJpeg, stripPng, stripWebp, hasMetadataMarkers };
