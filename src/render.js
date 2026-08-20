// Canvas fallback: rasterising a page, or a band of one, when its text layer
// cannot be trusted.

import { encode, makeCanvas } from "./images.js";

export async function renderPage(page, scale = 2) {
  const viewport = page.getViewport({ scale });
  const canvas = makeCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas;
}

/** @param rect device-space rect at scale 1; `scale` matches renderPage(). */
export function crop(source, rect, scale, pad = 4) {
  const x = Math.max(0, Math.floor((rect.x0 - pad) * scale));
  const y = Math.max(0, Math.floor((rect.top - pad) * scale));
  const w = Math.min(source.width - x, Math.ceil((rect.x1 - rect.x0 + pad * 2) * scale));
  const h = Math.min(source.height - y, Math.ceil((rect.bottom - rect.top + pad * 2) * scale));
  if (w <= 0 || h <= 0) return null;
  const canvas = makeCanvas(w, h);
  canvas.getContext("2d").drawImage(source, x, y, w, h, 0, 0, w, h);
  return canvas;
}

export async function toBlob(canvas, quality = 0.82) {
  return (await encode(canvas, "image/webp", quality)) || (await encode(canvas, "image/jpeg", quality));
}

/** Canvases hold their backing store until explicitly emptied. */
export function release(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}
