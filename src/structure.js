// Turns geometric blocks into document structure: headings, paragraphs, lists.

import { median } from "./textlayer.js";

const BULLET = /^([•◦▪‣·⁃∙*–—-])\s+(.*)$/;
const ORDERED = /^(\d{1,3}|[a-zA-Z]|[ivxlcIVXLC]{1,5})[.)]\s+(.*)$/;
const NUMBERED_HEADING = /^(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s+\S/;
const SENTENCE_END = /[.!?:;"'’”۔،]\s*$/;

export function isBoldFont(name = "") {
  return /bold|black|heavy|semib|demib|extrab/i.test(name);
}

/**
 * Body text size = the size that the most *characters* are set in. Weighting by
 * characters rather than by line count keeps a page full of large headings from
 * hijacking the baseline.
 */
export function bodyTextSize(allLines) {
  const weights = new Map();
  for (const line of allLines) {
    const key = Math.round(line.size * 2) / 2;
    weights.set(key, (weights.get(key) || 0) + line.text.length);
  }
  let best = 10;
  let bestWeight = -1;
  for (const [size, weight] of weights) {
    if (weight > bestWeight) [best, bestWeight] = [size, weight];
  }
  return best;
}

/**
 * Map the distinct font sizes above body text onto H1..H6, largest first, so a
 * document's own typographic hierarchy drives the Markdown hierarchy.
 */
export function headingScale(allLines, bodySize) {
  const chars = new Map();
  for (const line of allLines) {
    const key = Math.round(line.maxSize * 2) / 2;
    chars.set(key, (chars.get(key) || 0) + line.text.length);
  }
  const totalChars = [...chars.values()].reduce((a, b) => a + b, 0) || 1;
  const sizes = [...chars.entries()]
    // A size only counts as a heading size if it is meaningfully larger than
    // body text and used sparingly.
    .filter(([size, count]) => size >= bodySize * 1.12 && count / totalChars < 0.2)
    .map(([size]) => size)
    .sort((a, b) => b - a)
    .slice(0, 6);
  return new Map(sizes.map((size, i) => [size, i + 1]));
}

// Longer than this and it is a sentence, whatever size it is set in.
const HEADING_MAX_CHARS = 60;

export function headingLevel(line, { bodySize, scale, fontNames }, uniformBlock = false) {
  const key = Math.round(line.maxSize * 2) / 2;
  const level = scale.get(key);
  if (level !== undefined) {
    // A line set far larger than body text is a title no matter what it says.
    if (line.maxSize >= bodySize * 1.6) return level;
    return looksTitled(line, uniformBlock) ? level : 0;
  }

  const bold = isBoldFont(fontNames.get(line.font) || line.font);
  if (bold && looksTitled(line, uniformBlock) && line.maxSize >= bodySize * 0.98) {
    const numbered = NUMBERED_HEADING.exec(line.text);
    if (numbered) return Math.min(6, numbered[1].split(".").length + 1);
    return Math.min(6, scale.size + 1 || 3);
  }
  return 0;
}

// Body text set in a heading-sized face — pull quotes, opening paragraphs, a
// document whose body size the histogram guessed low — would otherwise shred a
// paragraph into a stack of headings. Three or more lines of the same size in
// one block is prose; so is anything long or sentence-final.
function looksTitled(line, uniformBlock) {
  if (uniformBlock) return false;
  if (line.text.length > HEADING_MAX_CHARS) return false;
  return !SENTENCE_END.test(line.text);
}

function isUniformBlock(lines) {
  if (lines.length < 3) return false;
  const sizes = lines.map((l) => l.maxSize);
  return Math.max(...sizes) - Math.min(...sizes) <= Math.min(...sizes) * 0.06;
}

/** Group a block's lines into paragraph / list / heading nodes. */
export function blockToNodes(block, ctx) {
  const nodes = [];
  const gaps = [];
  for (let i = 1; i < block.lines.length; i++) {
    gaps.push(block.lines[i].top - block.lines[i - 1].bottom);
  }
  const typicalGap = median(gaps.filter((g) => g > 0));
  const blockWidth = block.x1 - block.x0;
  const uniform = isUniformBlock(block.lines);

  let para = null;
  const flush = () => {
    if (para) nodes.push(para);
    para = null;
  };

  for (let i = 0; i < block.lines.length; i++) {
    const line = block.lines[i];
    const prev = block.lines[i - 1];

    // List markers are checked before heading size: a short bold bullet is
    // still a bullet.
    const bullet = BULLET.exec(line.text);
    const ordered = !bullet && ORDERED.exec(line.text);
    if (bullet || ordered) {
      flush();
      nodes.push({
        type: "listitem",
        ordered: Boolean(ordered),
        marker: ordered ? ordered[1] : "-",
        text: (bullet ? bullet[2] : ordered[2]).trim(),
        indent: line.x0 - block.x0,
        rtl: line.rtl,
        lines: [line],
      });
      continue;
    }

    const level = headingLevel(line, ctx, uniform);
    if (level > 0) {
      flush();
      nodes.push({ type: "heading", level, text: line.text, rtl: line.rtl });
      continue;
    }

    // A line that continues the previous one gets appended; anything that looks
    // like a fresh start opens a new paragraph.
    const last = nodes[nodes.length - 1];
    const continues = prev && !startsNewParagraph(line, prev, {
      typicalGap,
      blockWidth,
      indentBase: block.x0,
    });

    if (continues && last && last.type === "listitem" && !para) {
      last.text = joinLines(last.text, line.text);
      continue;
    }
    if (continues && para) {
      para.text = joinLines(para.text, line.text);
      para.lines.push(line);
      continue;
    }
    flush();
    para = { type: "paragraph", text: line.text, rtl: line.rtl, lines: [line] };
  }
  flush();
  return nodes;
}

function startsNewParagraph(line, prev, { typicalGap, blockWidth, indentBase }) {
  const gap = line.top - prev.bottom;
  if (typicalGap > 0 && gap > typicalGap * 1.8 + 1) return true;
  // First-line indent.
  if (line.x0 - indentBase > line.size * 0.9 && prev.x0 - indentBase < line.size * 0.4) {
    return true;
  }
  // A previous line that ends a sentence well short of the margin ends the
  // paragraph; one that runs to the margin is just wrapped text.
  const ragged = prev.x1 - indentBase < blockWidth * 0.85;
  if (ragged && SENTENCE_END.test(prev.text)) return true;
  if (Math.abs(line.size - prev.size) > Math.max(1, prev.size * 0.25)) return true;
  return false;
}

function joinLines(a, b) {
  // Soft hyphen at a line break belongs to the word, not to the text.
  if (/[‐-]$/.test(a) && /^[a-zà-ɏ]/.test(b)) {
    return a.slice(0, -1) + b;
  }
  return `${a} ${b}`;
}

/**
 * Fingerprint the top and bottom slivers of every page; anything that recurs
 * across the document is running head / folio furniture, not content.
 */
export function findRunningText(pages, { zone = 0.09, minShare = 0.4 } = {}) {
  if (pages.length < 3) return new Set();
  const counts = new Map();
  for (const page of pages) {
    const seen = new Set();
    for (const line of page.lines) {
      const inZone = line.bottom < page.height * zone || line.top > page.height * (1 - zone);
      if (!inZone) continue;
      const key = fingerprint(line.text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const threshold = Math.max(3, Math.ceil(pages.length * minShare));
  return new Set([...counts.entries()].filter(([, n]) => n >= threshold).map(([k]) => k));
}

/** Page numbers differ on every page, so normalise digits away before counting. */
export function fingerprint(text) {
  const key = text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  return key.length < 2 ? "" : key;
}

export function isFolio(text) {
  return /^[\s\-–—|]*(page\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?[\s\-–—|]*$/i.test(text);
}
