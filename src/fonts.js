// Detects PDFs whose text layer is a lie.
//
// Subsetted fonts with a broken or absent ToUnicode map still *draw* correctly,
// but the extracted characters are glyph indices, private-use codepoints, or an
// impossible salad of scripts. Copying that into Markdown produces confident
// gibberish, which is worse than no text at all — so we score every font, and
// fall back to rendering the affected pages or bands as images.

import { isImpossibleMix, scriptOf } from "./scripts.js";

const PUA_RATIO = 0.15;
const REPLACEMENT_RATIO = 0.08;
const MIXED_TOKEN_RATIO = 0.25;
const CONTROL_RATIO = 0.08;
// Below this many characters a font has not earned a verdict either way.
const MIN_SAMPLE = 24;

export function createFontAudit() {
  const stats = new Map();

  function bucket(font) {
    let s = stats.get(font);
    if (!s) {
      s = { chars: 0, pua: 0, replacement: 0, control: 0, tokens: 0, mixedTokens: 0 };
      stats.set(font, s);
    }
    return s;
  }

  return {
    observe(font, text) {
      const s = bucket(font);
      for (const ch of text) {
        const cp = ch.codePointAt(0);
        s.chars++;
        if (cp === 0xfffd) s.replacement++;
        else if (cp < 0x20 && cp !== 9 && cp !== 10 && cp !== 13) s.control++;
        else if (scriptOf(cp) === "pua") s.pua++;
      }
      for (const token of text.split(/\s+/)) {
        if (token.length < 3) continue;
        s.tokens++;
        const scripts = new Set();
        for (const ch of token) scripts.add(scriptOf(ch.codePointAt(0)));
        if (isImpossibleMix(scripts)) s.mixedTokens++;
      }
    },

    /** @returns {Map<string, {broken: boolean, reason: string}>} */
    report() {
      const out = new Map();
      for (const [font, s] of stats) {
        if (s.chars < MIN_SAMPLE) {
          out.set(font, { broken: false, reason: "" });
          continue;
        }
        const ratios = [
          ["private-use codepoints", s.pua / s.chars, PUA_RATIO],
          ["unmapped characters", s.replacement / s.chars, REPLACEMENT_RATIO],
          ["control characters", s.control / s.chars, CONTROL_RATIO],
          ["impossible script mixing", s.tokens ? s.mixedTokens / s.tokens : 0, MIXED_TOKEN_RATIO],
        ];
        const hit = ratios.find(([, value, limit]) => value >= limit);
        out.set(font, hit
          ? { broken: true, reason: `${hit[0]} (${Math.round(hit[1] * 100)}%)` }
          : { broken: false, reason: "" });
      }
      return out;
    },
  };
}

/**
 * Decide how a page should be converted given the per-font verdicts.
 * @returns {{mode: "text"|"image"|"mixed", brokenRatio: number, reasons: string[]}}
 */
export function classifyPage(lines, fontReport, { hasDrawnContent = true } = {}) {
  let total = 0;
  let broken = 0;
  const reasons = new Set();
  for (const line of lines) {
    for (const run of line.runs) {
      const verdict = fontReport.get(run.font);
      total += run.text.length;
      if (verdict?.broken) {
        broken += run.text.length;
        reasons.add(`${run.font}: ${verdict.reason}`);
      }
    }
  }

  // A page with drawn content but essentially no text is a scan.
  if (total < 15) {
    return hasDrawnContent
      ? { mode: "image", brokenRatio: 1, reasons: ["no usable text layer"] }
      : { mode: "text", brokenRatio: 0, reasons: [] };
  }

  const brokenRatio = broken / total;
  if (brokenRatio > 0.55) return { mode: "image", brokenRatio, reasons: [...reasons] };
  if (broken > 0) return { mode: "mixed", brokenRatio, reasons: [...reasons] };
  return { mode: "text", brokenRatio: 0, reasons: [] };
}

/** Lines whose dominant font is untrustworthy, grouped into contiguous bands. */
export function brokenBands(lines, fontReport, pad = 2) {
  const flagged = lines.filter((l) => fontReport.get(l.font)?.broken);
  if (flagged.length === 0) return [];
  const sorted = [...flagged].sort((a, b) => a.top - b.top);
  const bands = [];
  let band = null;
  for (const line of sorted) {
    if (band && line.top - band.bottom <= line.size * 1.2) {
      band.bottom = Math.max(band.bottom, line.bottom);
      band.x0 = Math.min(band.x0, line.x0);
      band.x1 = Math.max(band.x1, line.x1);
      band.lines.push(line);
    } else {
      band = { top: line.top, bottom: line.bottom, x0: line.x0, x1: line.x1, lines: [line] };
      bands.push(band);
    }
  }
  return bands.map((b) => ({
    ...b,
    top: b.top - pad,
    bottom: b.bottom + pad,
    x0: b.x0 - pad,
    x1: b.x1 + pad,
  }));
}
