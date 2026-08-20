// Unicode script classification. Used for two things: deciding whether a line
// runs right-to-left, and spotting the impossible script mixes that betray a
// PDF whose text layer is encoded with a private/garbled font mapping.

const RANGES = [
  ["latin", 0x0041, 0x005a], ["latin", 0x0061, 0x007a],
  ["latin", 0x00c0, 0x024f], ["latin", 0x1e00, 0x1eff],
  ["greek", 0x0370, 0x03ff], ["greek", 0x1f00, 0x1fff],
  ["cyrillic", 0x0400, 0x052f],
  ["hebrew", 0x0590, 0x05ff], ["hebrew", 0xfb1d, 0xfb4f],
  ["arabic", 0x0600, 0x06ff], ["arabic", 0x0750, 0x077f],
  ["arabic", 0x08a0, 0x08ff], ["arabic", 0xfb50, 0xfdff],
  ["arabic", 0xfe70, 0xfeff],
  ["devanagari", 0x0900, 0x097f],
  ["thai", 0x0e00, 0x0e7f],
  ["hangul", 0x1100, 0x11ff], ["hangul", 0xac00, 0xd7af],
  ["kana", 0x3040, 0x30ff],
  ["han", 0x3400, 0x4dbf], ["han", 0x4e00, 0x9fff], ["han", 0xf900, 0xfaff],
  ["pua", 0xe000, 0xf8ff],
];

const RTL_SCRIPTS = new Set(["arabic", "hebrew"]);

// Scripts that legitimately share a word with each other. Anything outside a
// group co-occurring inside one token is a strong garbled-encoding signal.
const COMPATIBLE = [
  new Set(["han", "kana", "hangul", "latin"]),
  new Set(["latin", "greek"]),
  new Set(["arabic", "latin"]),
  new Set(["hebrew", "latin"]),
  new Set(["devanagari", "latin"]),
  new Set(["thai", "latin"]),
];

export function scriptOf(cp) {
  for (const [name, lo, hi] of RANGES) {
    if (cp >= lo && cp <= hi) return name;
  }
  return null;
}

export function isRtlChar(cp) {
  const s = scriptOf(cp);
  return s !== null && RTL_SCRIPTS.has(s);
}

export function isLetterish(cp) {
  return scriptOf(cp) !== null;
}

/** Fraction of script-bearing characters that are right-to-left. */
export function rtlRatio(text) {
  let letters = 0;
  let rtl = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    const s = scriptOf(cp);
    if (s === null || s === "pua") continue;
    letters++;
    if (RTL_SCRIPTS.has(s)) rtl++;
  }
  return letters === 0 ? 0 : rtl / letters;
}

/** True when the scripts present in one token cannot co-occur in real text. */
export function isImpossibleMix(scripts) {
  const set = [...scripts].filter((s) => s !== null && s !== "pua");
  if (set.length < 2) return false;
  return !COMPATIBLE.some((group) => set.every((s) => group.has(s)));
}
