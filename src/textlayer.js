// Turns pdf.js text items into geometry-aware lines.
//
// pdf.js hands back positioned glyph runs, not lines: a single visual line can
// arrive as a dozen items, and the split points are wherever the producer felt
// like emitting a new Tj. Rejoining them naively ("item.str.join('')" or
// "join(' ')") is what produces either "Mark down" or "thelossfunction". We
// rejoin on the measured x-gap between runs instead.

import { rtlRatio } from "./scripts.js";

/** Multiply two PDF transform matrices ([a,b,c,d,e,f]). */
export function mul(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

// A run is on the same line as its neighbours when the baselines agree to
// within this fraction of the font size (superscripts sit a little higher).
const BASELINE_TOL = 0.45;
// Gap above which two runs are separated by at least one space.
const SPACE_GAP = 0.2;
// Gap above which two runs are separate cells/columns rather than words.
const TAB_GAP = 1.5;
// Text rotated by more than this is a watermark or a sidebar label, not body.
const MAX_ANGLE = 0.12;

/**
 * @param {object} textContent  result of page.getTextContent()
 * @param {number[]} viewportTransform  viewport.transform at scale 1
 * @returns {{runs: object[], rotated: object[]}}
 */
export function toRuns(textContent, viewportTransform) {
  const runs = [];
  const rotated = [];
  for (const item of textContent.items) {
    if (item.type) continue; // marked-content markers carry no glyphs
    if (!item.str || !item.str.trim()) continue;
    const tx = mul(viewportTransform, item.transform);
    const angle = Math.atan2(tx[1], tx[0]);
    const size = Math.hypot(tx[2], tx[3]) || Math.abs(tx[3]) || 1;
    const width = Math.abs(item.width) || size * 0.5 * item.str.length;
    const run = {
      text: item.str,
      x0: tx[4],
      x1: tx[4] + width,
      // tx[5] is the baseline; the glyph box sits above it.
      baseline: tx[5],
      top: tx[5] - size * 0.8,
      bottom: tx[5] + size * 0.25,
      size,
      font: item.fontName || "",
      dir: item.dir || "ltr",
    };
    if (Math.abs(angle) > MAX_ANGLE) {
      run.angle = angle;
      rotated.push(run);
    } else {
      runs.push(run);
    }
  }
  return { runs, rotated };
}

let lineSeq = 0;

/** Cluster runs into visual lines by baseline, then order them top-to-bottom. */
export function toLines(runs) {
  const sorted = [...runs].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  const lines = [];
  let current = null;
  for (const run of sorted) {
    const tol = BASELINE_TOL * Math.max(run.size, current ? current.size : 0);
    if (current && Math.abs(run.baseline - current.baseline) <= tol) {
      current.runs.push(run);
      current.size = Math.max(current.size, run.size);
    } else {
      current = { baseline: run.baseline, size: run.size, runs: [run] };
      lines.push(current);
    }
  }
  return lines.map(finishLine).filter((l) => l.text.length > 0);
}

function finishLine(line) {
  const rtlFirst = line.runs.some((r) => rtlRatio(r.text) > 0.4);
  const ordered = [...line.runs].sort((a, b) => a.x0 - b.x0);
  // Right-to-left lines arrive in visual order; reading them right-to-left
  // puts the logical order back.
  const reading = rtlFirst ? [...ordered].reverse() : ordered;

  const segments = [];
  let seg = null;
  let prev = null;
  for (const run of reading) {
    const gap = prev ? gapBetween(prev, run, rtlFirst) : 0;
    const em = Math.max(run.size, prev ? prev.size : run.size);
    const newSegment = !prev || gap > TAB_GAP * em;
    if (newSegment) {
      seg = { text: "", x0: run.x0, x1: run.x1, size: run.size, font: run.font, runs: [] };
      segments.push(seg);
    } else {
      if (gap > SPACE_GAP * em && !/\s$/.test(seg.text) && !/^\s/.test(run.text)) {
        seg.text += " ";
      }
      seg.x0 = Math.min(seg.x0, run.x0);
      seg.x1 = Math.max(seg.x1, run.x1);
      seg.size = Math.max(seg.size, run.size);
    }
    seg.text += run.text;
    seg.runs.push(run);
    prev = run;
  }

  for (const s of segments) s.text = s.text.replace(/\s+/g, " ").trim();
  const kept = segments.filter((s) => s.text.length > 0);
  const text = kept.map((s) => s.text).join(" ").trim();

  const sizes = line.runs.map((r) => r.size);
  const id = ++lineSeq;
  // Segments are the atoms the layout analysis works on: a row of a table and
  // a row spanning two columns are both "one line", and only the segments tell
  // them apart.
  for (const s of kept) {
    Object.assign(s, {
      lineId: id,
      baseline: line.baseline,
      rtl: rtlFirst,
      top: Math.min(...s.runs.map((r) => r.top)),
      bottom: Math.max(...s.runs.map((r) => r.bottom)),
    });
  }
  return {
    id,
    text,
    segments: kept,
    runs: line.runs,
    rtl: rtlFirst,
    baseline: line.baseline,
    size: median(sizes),
    maxSize: Math.max(...sizes),
    x0: Math.min(...line.runs.map((r) => r.x0)),
    x1: Math.max(...line.runs.map((r) => r.x1)),
    top: Math.min(...line.runs.map((r) => r.top)),
    bottom: Math.max(...line.runs.map((r) => r.bottom)),
    font: dominantFont(line.runs),
  };
}

// In an RTL line the "next" run in reading order sits to the LEFT of the
// previous one, so the gap is measured from the other side.
function gapBetween(prev, run, rtl) {
  return rtl ? prev.x0 - run.x1 : run.x0 - prev.x1;
}

function dominantFont(runs) {
  const weights = new Map();
  for (const r of runs) {
    weights.set(r.font, (weights.get(r.font) || 0) + r.text.length);
  }
  let best = "";
  let bestWeight = -1;
  for (const [font, weight] of weights) {
    if (weight > bestWeight) [best, bestWeight] = [font, weight];
  }
  return best;
}

export function median(values) {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** The flat list of segments across a set of lines. */
export function segmentsOf(lines) {
  return lines.flatMap((l) => l.segments);
}

/** Rebuild line objects from an arbitrary subset of segments. */
export function linesFromSegments(segments) {
  const byLine = new Map();
  for (const seg of segments) {
    const group = byLine.get(seg.lineId);
    if (group) group.push(seg);
    else byLine.set(seg.lineId, [seg]);
  }
  const lines = [];
  for (const group of byLine.values()) {
    const rtl = group[0].rtl;
    const ordered = [...group].sort((a, b) => (rtl ? b.x0 - a.x0 : a.x0 - b.x0));
    const runs = ordered.flatMap((s) => s.runs);
    const sizes = runs.map((r) => r.size);
    lines.push({
      id: group[0].lineId,
      text: ordered.map((s) => s.text).join(" ").trim(),
      segments: ordered,
      runs,
      rtl,
      baseline: group[0].baseline,
      size: median(sizes),
      maxSize: Math.max(...sizes),
      x0: Math.min(...ordered.map((s) => s.x0)),
      x1: Math.max(...ordered.map((s) => s.x1)),
      top: Math.min(...ordered.map((s) => s.top)),
      bottom: Math.max(...ordered.map((s) => s.bottom)),
      font: dominantFont(runs),
    });
  }
  return lines.sort((a, b) => a.top - b.top || a.x0 - b.x0);
}
