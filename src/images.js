// Extraction and recompression of embedded images.
//
// Images are pulled out as their own assets rather than left inside a page
// raster, and re-encoded at roughly twice their printed size — enough to stay
// legible, small enough that a folder of them is worth attaching to a prompt.

const GRAYSCALE_1BPP = 1;
const RGB_24BPP = 2;

export function createImageStore({
  maxWidth = 1400,
  quality = 0.72,
  minSize = 24,
  targetDpiScale = 2,
} = {}) {
  const files = new Map(); // name -> Blob
  const byFingerprint = new Map(); // fingerprint -> descriptor
  let format = null;

  async function pickFormat() {
    if (format) return format;
    const probe = makeCanvas(2, 2);
    // A canvas with no rendering context cannot be serialised at all, so the
    // probe would report "no WebP" on every browser.
    probe.getContext("2d").fillRect(0, 0, 2, 2);
    const blob = await encode(probe, "image/webp", 0.8);
    format = blob && blob.type === "image/webp" ? "image/webp" : "image/jpeg";
    return format;
  }

  return {
    files,

    /**
     * @param {object} img decoded image object from pdf.js
     * @param {object} placement device-space rect the image is drawn into
     * @returns {Promise<object|null>} descriptor, or null when not worth keeping
     */
    async add(img, placement, { pageNumber, index, isMask = false }) {
      const source = await toCanvas(img, isMask);
      if (!source) return null;
      if (source.width < minSize || source.height < minSize) return null;
      if (isFlat(source)) return null;

      const printedWidth = Math.max(1, (placement?.x1 ?? 0) - (placement?.x0 ?? 0));
      const target = Math.min(
        source.width,
        maxWidth,
        Math.max(minSize, Math.round(printedWidth * targetDpiScale)) || maxWidth,
      );
      const scaled = target < source.width ? resize(source, target) : source;

      const print = fingerprint(scaled);
      const seen = byFingerprint.get(print);
      if (seen) return seen;

      const type = (await pickFormat()) === "image/webp" ? "image/webp" : "image/jpeg";
      const blob = await encode(scaled, type, quality);
      if (!blob) return null;

      const ext = type === "image/webp" ? "webp" : "jpg";
      const name = `images/page-${pageNumber}-${index}.${ext}`;
      const descriptor = {
        name,
        width: scaled.width,
        height: scaled.height,
        bytes: blob.size,
        top: placement?.top ?? 0,
        x0: placement?.x0 ?? 0,
      };
      files.set(name, blob);
      byFingerprint.set(print, descriptor);
      return descriptor;
    },
  };
}

export function makeCanvas(width, height) {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}

export async function encode(canvas, type, quality) {
  if (canvas.convertToBlob) {
    try {
      return await canvas.convertToBlob({ type, quality });
    } catch {
      return null;
    }
  }
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

async function toCanvas(img, isMask) {
  if (!img) return null;
  const width = img.width || img.bitmap?.width;
  const height = img.height || img.bitmap?.height;
  if (!width || !height || width * height > 40e6) return null;

  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  if (img.bitmap) {
    ctx.drawImage(img.bitmap, 0, 0);
    return canvas;
  }
  if (!img.data) return null;

  const rgba = new Uint8ClampedArray(width * height * 4);
  const kind = isMask ? GRAYSCALE_1BPP : img.kind;
  if (kind === GRAYSCALE_1BPP) {
    // 1 bit per pixel, rows padded to whole bytes. Masks invert: a set bit
    // means "paint", where in an image a set bit means white.
    const rowBytes = (width + 7) >> 3;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const byte = img.data[y * rowBytes + (x >> 3)];
        const bit = (byte >> (7 - (x & 7))) & 1;
        const on = isMask ? bit === 1 : bit === 0;
        const v = on ? 0 : 255;
        const o = (y * width + x) * 4;
        rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
        rgba[o + 3] = 255;
      }
    }
  } else if (kind === RGB_24BPP) {
    for (let i = 0, o = 0; o < rgba.length; i += 3, o += 4) {
      rgba[o] = img.data[i];
      rgba[o + 1] = img.data[i + 1];
      rgba[o + 2] = img.data[i + 2];
      rgba[o + 3] = 255;
    }
  } else {
    rgba.set(img.data.subarray(0, rgba.length));
  }
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
  return canvas;
}

function resize(source, targetWidth) {
  const scale = targetWidth / source.width;
  const canvas = makeCanvas(targetWidth, Math.max(1, Math.round(source.height * scale)));
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function sample(canvas, size) {
  const small = makeCanvas(size, size);
  const ctx = small.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, size, size);
  return ctx.getImageData(0, 0, size, size).data;
}

/** Flat rectangles are spacers, rules and background fills, not content. */
function isFlat(canvas) {
  const data = sample(canvas, 8);
  let min = 255;
  let max = 0;
  for (let i = 0; i < data.length; i += 4) {
    const v = (data[i] + data[i + 1] + data[i + 2]) / 3;
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  return max - min < 6;
}

/** Cheap perceptual hash so a logo repeated on every page is stored once. */
function fingerprint(canvas) {
  const data = sample(canvas, 12);
  let out = "";
  for (let i = 0; i < data.length; i += 4) {
    const v = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0;
    out += (v >> 4).toString(16);
  }
  return `${canvas.width}x${canvas.height}:${out}`;
}
