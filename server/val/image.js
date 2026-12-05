// VAL image pipeline: decode -> (orientation baked in) -> burn per-viewer watermark -> re-encode JPEG.
// Re-encoding from raw pixels drops ALL metadata (EXIF, GPS, XMP, ICC comments). sharp is used when it loads;
// otherwise a pure-JS path (jpeg-js / pngjs) that runs anywhere Node runs. WebP needs sharp (fail closed).
// The watermark glyphs are a prebuilt bitmap (watermarkFont.js), so no font / fontconfig is needed at runtime.
const FONT = require("./watermarkFont");

const MAX_PIXELS = 40e6;        // refuse decompression bombs
const MAX_EDGE = 2400;          // treated photos are stored at most this size on the long edge (sharp path)

let sharpMod; // undefined = not tried, null = unavailable
function loadSharp() {
  if (process.env.VAL_IMAGE_PURE_JS === "true") return null;
  if (sharpMod === undefined) { try { sharpMod = require("sharp"); } catch (_) { sharpMod = null; } }
  return sharpMod;
}

function sniffType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}

// -> { data: RGBA Buffer, width, height, engine }
async function decode(bytes, { maxEdge = 0 } = {}) {
  const type = sniffType(bytes);
  if (!type || type === "application/pdf") throw codeErr("IMAGE_UNSUPPORTED");
  const sharp = loadSharp();
  if (sharp) {
    const img = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "error" }).rotate();
    if (maxEdge) img.resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true });
    const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, engine: "sharp" };
  }
  if (type === "image/jpeg") {
    const jpeg = require("jpeg-js");
    const r = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1e6, maxMemoryUsageInMB: 512 });
    return { data: Buffer.from(r.data.buffer, r.data.byteOffset, r.data.length), width: r.width, height: r.height, engine: "pure-js" };
  }
  if (type === "image/png") {
    const { PNG } = require("pngjs");
    const r = PNG.sync.read(bytes);
    if (r.width * r.height > MAX_PIXELS) throw codeErr("IMAGE_TOO_LARGE");
    return { data: r.data, width: r.width, height: r.height, engine: "pure-js" };
  }
  throw codeErr("IMAGE_UNSUPPORTED"); // webp without sharp
}

async function encodeJpeg({ data, width, height }, quality = 82) {
  const sharp = loadSharp();
  if (sharp) return sharp(data, { raw: { width, height, channels: 4 } }).flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: true }).toBuffer();
  const jpeg = require("jpeg-js");
  return Buffer.from(jpeg.encode({ data, width, height }, quality).data);
}

// Draw text into an RGBA buffer in place. Glyph bits from watermarkFont; scale = integer pixel size.
function drawText(img, text, x0, y0, scale, rgba) {
  const { data, width, height } = img;
  const [r, g, b, a] = rgba; const alpha = a / 255;
  let x = x0;
  for (const ch of String(text)) {
    const code = ch.charCodeAt(0);
    const glyph = FONT.glyphs[code >= 32 && code < 127 ? code : 63];
    for (let gy = 0; gy < FONT.H; gy++) {
      const bits = parseInt(glyph.slice(gy * 3, gy * 3 + 3), 16);
      if (!bits) continue;
      for (let gx = 0; gx < FONT.W; gx++) {
        if (!((bits >> gx) & 1)) continue;
        for (let sy = 0; sy < scale; sy++) {
          const py = y0 + gy * scale + sy; if (py < 0 || py >= height) continue;
          for (let sx = 0; sx < scale; sx++) {
            const px = x + gx * scale + sx; if (px < 0 || px >= width) continue;
            const i = (py * width + px) * 4;
            data[i] = data[i] * (1 - alpha) + r * alpha;
            data[i + 1] = data[i + 1] * (1 - alpha) + g * alpha;
            data[i + 2] = data[i + 2] * (1 - alpha) + b * alpha;
          }
        }
      }
    }
    x += FONT.W * scale;
  }
}

// Tiled, staggered rows across the whole image (cropping one corner never removes the mark), plus a solid
// footer band with the full line for legibility.
function burnWatermark(img, text) {
  const scale = Math.max(1, Math.round(Math.min(img.width, img.height) / 500));
  const lineW = text.length * FONT.W * scale, lineH = FONT.H * scale;
  const stepY = lineH * 4, stepX = lineW + FONT.W * scale * 6;
  let row = 0;
  for (let y = lineH; y < img.height - lineH * 2; y += stepY, row++) {
    const off = (row % 2) * Math.floor(stepX / 2) - stepX;
    for (let x = off; x < img.width; x += stepX) {
      drawText(img, text, x + scale, y + scale, scale, [0, 0, 0, 70]);   // shadow
      drawText(img, text, x, y, scale, [255, 255, 255, 90]);
    }
  }
  const bandH = lineH + 4 * scale, top = Math.max(0, img.height - bandH);
  for (let y = top; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const i = (y * img.width + x) * 4; data3(img.data, i, 0.35);
  }
  drawText(img, text, 2 * scale, top + 2 * scale, scale, [255, 255, 255, 230]);
  return img;
}
const data3 = (d, i, k) => { d[i] *= k; d[i + 1] *= k; d[i + 2] *= k; };

// Normalize an image for storage as a treated photo: orientation baked in, metadata stripped, bounded size.
async function sanitize(bytes) {
  const img = await decode(bytes, { maxEdge: MAX_EDGE });
  const out = await encodeJpeg(img, 88);
  return { bytes: out, width: img.width, height: img.height, engine: img.engine };
}

// Per-request served image: decrypted treated photo + burned watermark, fresh JPEG with no metadata.
async function watermarkImage(bytes, text) {
  const img = await decode(bytes);
  burnWatermark(img, text);
  return { bytes: await encodeJpeg(img, 82), width: img.width, height: img.height, engine: img.engine };
}

function codeErr(code) { const e = new Error(code); e.code = code; return e; }

// True if the buffer carries an EXIF/XMP/GPS block (used by tests and by finalize sanity checks).
function hasMetadata(buf) {
  const s = buf.toString("latin1");
  return s.includes("Exif\0\0") || s.includes("http://ns.adobe.com/xap/") || s.includes("GPSLatitude");
}

module.exports = { sniffType, decode, encodeJpeg, burnWatermark, drawText, sanitize, watermarkImage, hasMetadata, _resetSharp: () => { sharpMod = undefined; } };
