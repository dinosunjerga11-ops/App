// Conversion pipeline.
//
// Three passes, because two of the decisions are document-wide and cannot be
// made while looking at a single page:
//   1. read every page's text, images and rules (page objects released as we go)
//   2. rasterise only the pages whose text layer the audit rejected
//   3. assemble structure and emit Markdown
// Pass 1 works in chunks so a 500-page file never has more than a handful of
// parsed pages resident at once.

import * as pdfjs from "../vendor/pdfjs/pdf.min.mjs";
import { toRuns, toLines } from "./textlayer.js";
import { segment } from "./xycut.js";
import { createFontAudit, classifyPage, brokenBands } from "./fonts.js";
import { scanOperators } from "./oplist.js";
import { createImageStore } from "./images.js";
import { detectTable } from "./tables.js";
import { renderPage, crop, toBlob, release } from "./render.js";
import {
  blockToNodes, bodyTextSize, headingScale, findRunningText, fingerprint, isFolio,
} from "./structure.js";
import { toMarkdown } from "./markdown.js";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;

const BASE = new URL("../vendor/pdfjs/", import.meta.url).href;

export const DEFAULTS = {
  chunkSize: 10,
  maxImageWidth: 1400,
  imageQuality: 0.72,
  rasterScale: 2,
  extractImages: true,
  detectTables: true,
  stripRunningText: true,
  pageMarker: "comment",
  rtlWrap: false,
  maxImagesPerPage: 40,
};

export async function convert(source, userOptions = {}, onProgress = () => {}) {
  const options = { ...DEFAULTS, ...userOptions };
  const loadingTask = pdfjs.getDocument({
    data: source,
    cMapUrl: `${BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${BASE}standard_fonts/`,
    // Nothing in a PDF should be able to reach the network or the evaluator.
    isEvalSupported: false,
    disableFontFace: false,
    useSystemFonts: false,
  });
  const doc = await loadingTask.promise;

  const total = doc.numPages;
  const audit = createFontAudit();
  const images = createImageStore({
    maxWidth: options.maxImageWidth,
    quality: options.imageQuality,
  });
  const fontInfo = new Map();
  const pages = [];

  // ---- pass 1: read -------------------------------------------------------
  for (let start = 1; start <= total; start += options.chunkSize) {
    const end = Math.min(total, start + options.chunkSize - 1);
    for (let n = start; n <= end; n++) {
      onProgress({ phase: "read", page: n, total });
      pages.push(await readPage(doc, n, { audit, images, fontInfo, options }));
    }
    // Drop the chunk's parsed data before touching the next one.
    await doc.cleanup();
  }

  // ---- document-wide decisions -------------------------------------------
  const fontReport = audit.report();
  const verdicts = pages.map((p) =>
    classifyPage(p.lines, fontReport, { hasDrawnContent: p.hasDrawnContent }));

  const running = options.stripRunningText ? findRunningText(pages) : new Set();
  const contentLines = pages.flatMap((p, i) =>
    verdicts[i].mode === "image" ? [] : p.lines.filter((l) => !isRunning(l, p, running)));
  const bodySize = bodyTextSize(contentLines);
  const scale = headingScale(contentLines, bodySize);

  // ---- pass 2: rasterise the pages the audit rejected ---------------------
  for (let i = 0; i < pages.length; i++) {
    const verdict = verdicts[i];
    if (verdict.mode === "text") continue;
    onProgress({ phase: "render", page: pages[i].number, total });
    await rasterise(doc, pages[i], verdict, fontReport, images, options);
  }
  await doc.cleanup();

  // ---- pass 3: structure --------------------------------------------------
  const model = pages.map((page, i) => ({
    number: page.number,
    nodes: buildNodes(page, verdicts[i], {
      bodySize, scale, fontNames: fontInfo, running, options,
    }),
  }));

  const markdown = toMarkdown(model, options);
  await loadingTask.destroy();

  return {
    markdown,
    images: images.files,
    stats: buildStats(markdown, pages, images, verdicts, total),
  };
}

async function readPage(doc, n, { audit, images, fontInfo, options }) {
  const page = await doc.getPage(n);
  const viewport = page.getViewport({ scale: 1 });
  const [textContent, opList] = await Promise.all([
    page.getTextContent(),
    page.getOperatorList(),
  ]);

  for (const [loadedName, style] of Object.entries(textContent.styles || {})) {
    if (fontInfo.has(loadedName)) continue;
    fontInfo.set(loadedName, describeFont(page, loadedName, style));
  }

  const { runs } = toRuns(textContent, viewport.transform);
  for (const run of runs) audit.observe(run.font, run.text);
  const lines = toLines(runs);
  const scan = scanOperators(opList, viewport.transform);

  const placed = options.extractImages
    ? await collectImages(page, scan.images, images, n, options)
    : [];

  page.cleanup();
  return {
    number: n,
    width: viewport.width,
    height: viewport.height,
    lines,
    images: placed,
    rules: { rulesH: scan.rulesH, rulesV: scan.rulesV },
    hasDrawnContent: scan.hasDrawnContent,
    bands: [],
    scan: null,
  };
}

function describeFont(page, loadedName, style) {
  try {
    if (page.commonObjs.has(loadedName)) {
      const font = page.commonObjs.get(loadedName);
      const weight = font.black ? "Black" : font.bold ? "Bold" : "";
      return `${font.name || loadedName}${weight ? `-${weight}` : ""}`;
    }
  } catch {
    // The font object may not be resolved yet; the family name will do.
  }
  return style?.fontFamily || loadedName;
}

async function collectImages(page, found, store, pageNumber, options) {
  const out = [];
  const budget = Math.min(found.length, options.maxImagesPerPage);
  for (let i = 0; i < budget; i++) {
    const entry = found[i];
    try {
      const data = entry.inlineData ?? (await resolveObject(page, entry.objId));
      if (!data) continue;
      const descriptor = await store.add(data, entry, {
        pageNumber, index: i, isMask: entry.isMask,
      });
      if (descriptor) out.push({ ...descriptor, top: entry.top, x0: entry.x0 });
    } catch {
      // A single undecodable image must not sink the whole document.
    }
  }
  return out;
}

function resolveObject(page, objId) {
  if (!objId) return null;
  const store = objId.startsWith("g_") ? page.commonObjs : page.objs;
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (!settled) { settled = true; resolve(value || null); }
    };
    try {
      store.get(objId, done);
    } catch {
      done(null);
    }
    // pdf.js never resolves objects the worker chose not to send.
    setTimeout(() => done(null), 8000);
  });
}

async function rasterise(doc, record, verdict, fontReport, images, options) {
  const page = await doc.getPage(record.number);
  let canvas = null;
  try {
    canvas = await renderPage(page, options.rasterScale);
    if (verdict.mode === "image") {
      const blob = await toBlob(canvas);
      if (blob) {
        const name = `images/page-${record.number}.webp`;
        images.files.set(name, blob);
        record.scan = { href: name, reason: verdict.reasons.join("; ") || "unusable text layer" };
      }
    } else {
      for (const [i, band] of brokenBands(record.lines, fontReport).entries()) {
        const cropped = crop(canvas, band, options.rasterScale);
        if (!cropped) continue;
        const blob = await toBlob(cropped);
        release(cropped);
        if (!blob) continue;
        const name = `images/page-${record.number}-band-${i}.webp`;
        images.files.set(name, blob);
        record.bands.push({ ...band, href: name });
      }
    }
  } finally {
    release(canvas);
    page.cleanup();
  }
}

function isRunning(line, page, running) {
  const zone = line.bottom < page.height * 0.09 || line.top > page.height * 0.91;
  if (!zone) return false;
  return running.has(fingerprint(line.text)) || isFolio(line.text);
}

function buildNodes(page, verdict, ctx) {
  if (verdict.mode === "image") {
    return page.scan
      ? [{ type: "pagescan", href: page.scan.href, reason: page.scan.reason }]
      : [];
  }

  const bandLines = new Set(page.bands.flatMap((b) => b.lines));
  const lines = page.lines.filter(
    (l) => !bandLines.has(l) && !(ctx.options.stripRunningText && isRunning(l, page, ctx.running)),
  );

  const blocks = segment(lines, page);
  const flow = [
    ...blocks.map((b) => ({ kind: "block", top: b.top, block: b })),
    ...page.images.map((img) => ({ kind: "image", top: img.top, img })),
    ...page.bands.map((band) => ({ kind: "band", top: band.top, band })),
  ].sort((a, b) => a.top - b.top);

  const nodes = [];
  for (const item of flow) {
    if (item.kind === "image") {
      nodes.push({ type: "image", href: item.img.name, alt: "" });
      continue;
    }
    if (item.kind === "band") {
      nodes.push({ type: "band", href: item.band.href });
      continue;
    }
    const table = ctx.options.detectTables
      ? detectTable(item.block, page.rules, { bodySize: ctx.bodySize })
      : null;
    if (table) {
      nodes.push({ type: "table", table });
      continue;
    }
    nodes.push(...blockToNodes(item.block, ctx));
  }
  return nodes;
}

function buildStats(markdown, pages, images, verdicts, total) {
  let imageBytes = 0;
  for (const blob of images.files.values()) imageBytes += blob.size;
  return {
    pages: total,
    characters: markdown.length,
    words: (markdown.match(/\S+/g) || []).length,
    images: images.files.size,
    imageBytes,
    rasterisedPages: verdicts.filter((v) => v.mode === "image").length,
    repairedBands: pages.reduce((n, p) => n + p.bands.length, 0),
    // Rough parity with how tokenisers price plain prose.
    markdownTokens: Math.ceil(markdown.length / 4),
    // What a vision model charges to rasterise the same document.
    pdfVisionTokens: total * 850,
  };
}
