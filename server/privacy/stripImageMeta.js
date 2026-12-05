// Strip EXIF/GPS, XMP, IPTC, comments and other metadata from JPEG, PNG and WebP before
// a photo is envelope-encrypted (P2). Pure JS so it runs on Vercel without a native sharp
// binary. Re-assembles the container without those segments/chunks; pixel data is unchanged.
// Throws if the input is not a recognized image or the result would be unusable.

const JPEG = "image/jpeg", PNG = "image/png", WEBP = "image/webp";

function stripImageMetadata(bytes, contentType) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const t = String(contentType || "").toLowerCase() === "image/jpg" ? JPEG : String(contentType || "").toLowerCase();
  if (t === JPEG || (buf[0] === 0xff && buf[1] === 0xd8)) return stripJpeg(buf);
  if (t === PNG || (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50)) return stripPng(buf);
  if (t === WEBP || (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP")) return stripWebp(buf);
  throw new Error("UNSUPPORTED_IMAGE");
}

function stripJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error("NOT_JPEG");
  const parts = [Buffer.from([0xff, 0xd8])];
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { parts.push(buf.subarray(i)); break; }
    let j = i;
    while (j < buf.length && buf[j] === 0xff) j++;
    if (j >= buf.length) break;
    const marker = buf[j];
    if (marker === 0xd9) { parts.push(Buffer.from([0xff, 0xd9])); break; }
    if (marker >= 0xd0 && marker <= 0xd7) { parts.push(buf.subarray(i, j + 1)); i = j + 1; continue; }
    if (marker === 0xda) { parts.push(buf.subarray(i)); break; } // SOS + entropy-coded data
    if (j + 2 >= buf.length) throw new Error("TRUNCATED_JPEG");
    const len = (buf[j + 1] << 8) | buf[j + 2];
    if (len < 2 || j + 1 + len > buf.length) throw new Error("TRUNCATED_JPEG");
    const end = j + 1 + len;
    const drop = marker === 0xfe || (marker >= 0xe0 && marker <= 0xef); // COM + APPn (EXIF/GPS/XMP/IPTC/JFIF)
    if (!drop) parts.push(buf.subarray(i, end));
    i = end;
  }
  const out = Buffer.concat(parts);
  if (out.length < 8) throw new Error("JPEG_STRIP_EMPTY");
  return out;
}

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
    if (len < 0 || end > buf.length) throw new Error("TRUNCATED_PNG");
    if (PNG_KEEP.has(type)) { parts.push(buf.subarray(i, end)); if (type === "IDAT") sawIdat = true; if (type === "IEND") { sawIend = true; break; } }
    i = end;
  }
  if (!sawIdat || !sawIend) throw new Error("PNG_STRIP_EMPTY");
  return Buffer.concat(parts);
}

function stripWebp(buf) {
  if (buf.length < 20 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") throw new Error("NOT_WEBP");
  const chunks = [];
  let i = 12, sawImage = false;
  while (i + 8 <= buf.length) {
    const type = buf.toString("ascii", i, i + 4);
    const len = buf.readUInt32LE(i + 4);
    const end = i + 8 + len + (len & 1);
    if (end > buf.length) throw new Error("TRUNCATED_WEBP");
    if (type === "EXIF" || type === "XMP " || type === "ICCP") { i = end; continue; }
    let chunk = buf.subarray(i, end);
    if (type === "VP8X" && chunk.length >= 9) {
      const c = Buffer.from(chunk);
      c[8] = c[8] & ~0x1a; // clear ICC (bit 1), EXIF (bit 3), XMP (bit 4)
      chunk = c;
    }
    if (type === "VP8 " || type === "VP8L" || type === "VP8X") sawImage = true;
    chunks.push(chunk);
    i = end;
  }
  if (!sawImage) throw new Error("WEBP_STRIP_EMPTY");
  const payload = Buffer.concat(chunks);
  const out = Buffer.alloc(12 + payload.length);
  out.write("RIFF", 0);
  out.writeUInt32LE(4 + payload.length, 4);
  out.write("WEBP", 8);
  payload.copy(out, 12);
  return out;
}

function hasMetadataMarkers(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 3 < b.length && b[i] === 0xff) {
      let j = i; while (j < b.length && b[j] === 0xff) j++;
      const marker = b[j];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0xfe || (marker >= 0xe0 && marker <= 0xef)) return true;
      if (j + 2 >= b.length) break;
      const len = (b[j + 1] << 8) | b[j + 2];
      i = j + 1 + len;
    }
    return false;
  }
  if (b.length >= 8 && b[0] === 0x89) {
    let i = 8;
    while (i + 8 <= b.length) {
      const len = b.readUInt32BE(i), type = b.toString("ascii", i + 4, i + 8);
      if (!PNG_KEEP.has(type) && type !== "IEND") return true;
      if (type === "IEND") break;
      i += 12 + len;
    }
    return false;
  }
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF") {
    let i = 12;
    while (i + 8 <= b.length) {
      const type = b.toString("ascii", i, i + 4), len = b.readUInt32LE(i + 4);
      if (type === "EXIF" || type === "XMP " || type === "ICCP") return true;
      i += 8 + len + (len & 1);
    }
  }
  return false;
}

module.exports = { stripImageMetadata, stripJpeg, stripPng, stripWebp, hasMetadataMarkers };
