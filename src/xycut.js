// Recursive XY-cut page segmentation.
//
// Reading a page as one top-to-bottom stream of lines is what interleaves the
// columns of a two-column paper into nonsense. Instead we recursively split the
// page at whitespace valleys — vertical valleys give columns, horizontal ones
// give stacked bands — and read the resulting tree in visual order.
//
// The atoms here are text *segments*, not lines: two columns frequently share a
// baseline, and a line spanning both would hide the very gutter we are looking
// for.

import { median, segmentsOf, linesFromSegments } from "./textlayer.js";
import { rtlRatio } from "./scripts.js";

const MAX_DEPTH = 12;
// Above this mean cell length a multi-column region is prose in columns, not a
// table — the one signal that reliably tells the two apart.
const MAX_CELL_CHARS = 28;

/**
 * @param {object[]} lines lines from toLines()
 * @param {{width:number,height:number}} page
 * @returns {object[]} blocks in reading order
 */
export function segment(lines, page) {
  const items = segmentsOf(lines);
  if (items.length === 0) return [];
  const lineHeight = median(items.map((s) => s.bottom - s.top)) || 10;
  const ctx = {
    lineHeight,
    // A column separator has to be a real channel of whitespace, not a wide
    // word space: at least 4% of the page or 1.2 line-heights, whichever is
    // bigger.
    minColGap: Math.max(page.width * 0.04, lineHeight * 1.2),
    minBandGap: lineHeight * 0.75,
  };
  return cut(items, ctx, 0);
}

// Order matters, and it is not the textbook alternation. Structural breaks come
// first — a banner heading sits above the columns, and cutting columns first
// would file it under whichever column it happens to start in. Columns come
// next, because they decide reading order. Only then do ordinary paragraph
// gaps get split, *inside* each column, where an aligned gap between the two
// columns can no longer chop the article into left-right-left-right ribbons.
function cut(items, ctx, depth) {
  if (items.length <= 1 || depth >= MAX_DEPTH) return [block(items)];

  const sections = splitOn(items, structuralGap(items, ctx), (s) => [s.top, s.bottom]);
  if (sections.length > 1) {
    return sections.flatMap((group) => cut(group, ctx, depth + 1));
  }

  if (!looksTabular(items)) {
    const cols = splitOn(items, ctx.minColGap, (s) => [s.x0, s.x1]);
    if (cols.length > 1) {
      const ordered = pageIsRtl(items) ? cols.reverse() : cols;
      return ordered.flatMap((group) => cut(group, ctx, depth + 1));
    }
  }

  const bands = splitOn(items, bandGap(items, ctx), (s) => [s.top, s.bottom]);
  if (bands.length > 1) {
    return bands.flatMap((group) => cut(group, ctx, depth + 1));
  }

  return [block(items)];
}

/** A section break: far wider than the leading, so paragraph gaps never match. */
function structuralGap(items, ctx) {
  return Math.max(ctx.minBandGap * 2, typicalRowGap(items) * 2.4 + ctx.lineHeight * 0.4);
}

// Paragraph leading varies wildly between documents, so derive the band
// threshold from this region's own line spacing rather than a fixed constant.
function bandGap(items, ctx) {
  return Math.max(ctx.minBandGap, typicalRowGap(items) * 1.6 + ctx.lineHeight * 0.15);
}

function typicalRowGap(items) {
  const rows = rowTops(items);
  const gaps = [];
  for (let i = 1; i < rows.length; i++) {
    const g = rows[i].top - rows[i - 1].bottom;
    if (g > 0) gaps.push(g);
  }
  return median(gaps);
}

/** Collapse segments onto their shared baselines, so rows are compared as rows. */
function rowTops(items) {
  const byLine = new Map();
  for (const s of items) {
    const row = byLine.get(s.lineId);
    if (row) {
      row.top = Math.min(row.top, s.top);
      row.bottom = Math.max(row.bottom, s.bottom);
    } else {
      byLine.set(s.lineId, { top: s.top, bottom: s.bottom });
    }
  }
  return [...byLine.values()].sort((a, b) => a.top - b.top);
}

/**
 * Split a set of segments wherever their projection onto one axis has a gap
 * wider than `minGap`. Returns [] when there is nothing to split.
 */
function splitOn(items, minGap, extent) {
  const spans = items
    .map((s) => ({ item: s, span: extent(s) }))
    .sort((a, b) => a.span[0] - b.span[0]);

  const groups = [];
  let group = [spans[0].item];
  let reach = spans[0].span[1];
  for (let i = 1; i < spans.length; i++) {
    const [start, end] = spans[i].span;
    if (start - reach > minGap) {
      groups.push(group);
      group = [];
    }
    group.push(spans[i].item);
    reach = Math.max(reach, end);
  }
  groups.push(group);
  return groups.length > 1 ? groups : [];
}

// Tables have clean vertical channels too, and cutting one into columns would
// shred its rows. What separates a table from a two-column page is the content:
// table cells are short labels and figures, a column of body text is prose.
function looksTabular(items) {
  const rows = new Map();
  for (const s of items) rows.set(s.lineId, (rows.get(s.lineId) || 0) + 1);
  if (rows.size < 3) return false;
  const multi = [...rows.values()].filter((n) => n >= 2).length;
  if (multi / rows.size < 0.6) return false;
  const mean = items.reduce((sum, s) => sum + s.text.length, 0) / items.length;
  return mean <= MAX_CELL_CHARS;
}

function pageIsRtl(items) {
  return rtlRatio(items.map((s) => s.text).join(" ")) > 0.4;
}

function block(items) {
  return {
    lines: linesFromSegments(items),
    x0: Math.min(...items.map((s) => s.x0)),
    x1: Math.max(...items.map((s) => s.x1)),
    top: Math.min(...items.map((s) => s.top)),
    bottom: Math.max(...items.map((s) => s.bottom)),
  };
}
