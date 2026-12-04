/**
 * Which font draws which characters, for every language a post might use. Latin, Cyrillic and Greek use the bundled
 * Noto Sans; every other script gets its Noto font from Google Fonts, cut down to the characters the post uses (a few
 * KB). Emoji use Noto Emoji (outline glyphs: resvg can't draw colour fonts). Pure, so it's unit-tested.
 */

export const BASE_FAMILY = "Noto Sans";
export const EMOJI_FAMILY = "Noto Emoji";

type Range = [from: number, to: number, family: string];

/** Script blocks → Noto family. Han characters are decided per post (Japanese if it has kana, Korean if Hangul). */
const RANGES: Range[] = [
  [0x0590, 0x05ff, "Noto Sans Hebrew"],
  [0x0600, 0x06ff, "ARABIC"],
  [0x0750, 0x077f, "ARABIC"],
  [0x08a0, 0x08ff, "ARABIC"],
  [0xfb50, 0xfdff, "ARABIC"],
  [0xfe70, 0xfeff, "ARABIC"],
  [0x0700, 0x074f, "Noto Sans Syriac"],
  [0x0780, 0x07bf, "Noto Sans Thaana"],
  [0x0900, 0x097f, "Noto Sans Devanagari"],
  [0x0980, 0x09ff, "Noto Sans Bengali"],
  [0x0a00, 0x0a7f, "Noto Sans Gurmukhi"],
  [0x0a80, 0x0aff, "Noto Sans Gujarati"],
  [0x0b00, 0x0b7f, "Noto Sans Oriya"],
  [0x0b80, 0x0bff, "Noto Sans Tamil"],
  [0x0c00, 0x0c7f, "Noto Sans Telugu"],
  [0x0c80, 0x0cff, "Noto Sans Kannada"],
  [0x0d00, 0x0d7f, "Noto Sans Malayalam"],
  [0x0d80, 0x0dff, "Noto Sans Sinhala"],
  [0x0e00, 0x0e7f, "Noto Sans Thai"],
  [0x0e80, 0x0eff, "Noto Sans Lao"],
  [0x0f00, 0x0fff, "Noto Serif Tibetan"],
  [0x1000, 0x109f, "Noto Sans Myanmar"],
  [0x10a0, 0x10ff, "Noto Sans Georgian"],
  [0x0530, 0x058f, "Noto Sans Armenian"],
  [0x1200, 0x139f, "Noto Sans Ethiopic"],
  [0x1780, 0x17ff, "Noto Sans Khmer"],
  [0x1100, 0x11ff, "Noto Sans KR"],
  [0x3130, 0x318f, "Noto Sans KR"],
  [0xac00, 0xd7af, "Noto Sans KR"],
  [0x3040, 0x30ff, "Noto Sans JP"],
  [0x3000, 0x303f, "HAN"],
  [0x3400, 0x4dbf, "HAN"],
  [0x4e00, 0x9fff, "HAN"],
  [0xf900, 0xfaff, "HAN"],
  [0xff00, 0xffef, "HAN"],
];

/** Letters only Urdu (and Punjabi, Sindhi) write: then Arabic script is drawn in Nastaliq, as Urdu readers expect. */
const URDU = /[ٹڈڑںہھےۓگکچپژ]/;
const KANA = /[\u3040-\u30ff]/;
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const EMOJI = /\p{Extended_Pictographic}/u;
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

function rangeFamily(cp: number): string | undefined {
  for (const [from, to, family] of RANGES) if (cp >= from && cp <= to) return family;
  return undefined;
}

/** The post's own choice for Arabic-script and Han characters. */
export function postFonts(text: string): { arabic: string; han: string } {
  return {
    arabic: URDU.test(text) ? "Noto Nastaliq Urdu" : "Noto Naskh Arabic",
    han: KANA.test(text) ? "Noto Sans JP" : HANGUL.test(text) ? "Noto Sans KR" : "Noto Sans SC",
  };
}

/** Families to fetch, each with exactly the characters it has to draw. The bundled Noto Sans isn't listed. */
export function fontsNeeded(text: string): Map<string, string> {
  const choice = postFonts(text);
  const needed = new Map<string, Set<string>>();
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    let family: string | undefined;
    if (EMOJI.test(ch)) family = EMOJI_FAMILY;
    else {
      const f = rangeFamily(cp);
      family = f === "ARABIC" ? choice.arabic : f === "HAN" ? choice.han : f;
    }
    if (!family) continue;
    const set = needed.get(family) ?? new Set<string>();
    set.add(ch);
    needed.set(family, set);
  }
  return new Map([...needed].map(([family, chars]) => [family, [...chars].join("")]));
}

/** Right-to-left if the paragraph's first strong letter is Arabic-script or Hebrew. */
export function isRtl(paragraph: string): boolean {
  for (const ch of paragraph) {
    if (RTL.test(ch)) return true;
    if (/\p{L}/u.test(ch)) return false;
  }
  return false;
}

/** Nastaliq's tall, slanted letters need more room between lines than other scripts. */
export function lineHeightFor(paragraph: string, family: string): number {
  return family === "Noto Nastaliq Urdu" && RTL.test(paragraph) ? 2.1 : 1.5;
}

/** Characters that break lines between themselves, with no spaces: Chinese, Japanese. */
export function breaksAnywhere(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  const f = rangeFamily(cp);
  return f === "HAN" || (cp >= 0x3040 && cp <= 0x30ff);
}

/**
 * Flags are pairs of regional-indicator letters, which Noto Emoji can't draw (they come out as boxes): they become their
 * two letters, 🇵🇰 → PK.
 */
export function flagsToLetters(text: string): string {
  return text.replace(/([\u{1F1E6}-\u{1F1FF}])([\u{1F1E6}-\u{1F1FF}])/gu, (_, a: string, b: string) => {
    const letter = (s: string) => String.fromCharCode(s.codePointAt(0)! - 0x1f1e6 + 65);
    return letter(a) + letter(b);
  });
}

/** The family that draws one character: the bundled base for Latin, digits, spaces and punctuation. */
export function familyOf(ch: string, choice: { arabic: string; han: string }): string {
  if (EMOJI.test(ch)) return EMOJI_FAMILY;
  const f = rangeFamily(ch.codePointAt(0)!);
  if (f === "ARABIC") return choice.arabic;
  if (f === "HAN") return choice.han;
  return f ?? BASE_FAMILY;
}

export type Segment =
  | { kind: "text"; family: string; text: string; dir: "rtl" | "ltr" | "neutral" }
  | { kind: "space" };

/**
 * A line split for drawing, only where the font changes. resvg drops any text element mixing Urdu with another font
 * (tested: with or without direction attributes), so each one-font run is its own element, placed by `placeSegments`.
 * A space between two runs is explicit, because SVG trims spaces at the edges of an element.
 */
export function segments(text: string, choice: { arabic: string; han: string }): Segment[] {
  const out: Segment[] = [];
  let space = false;
  for (const ch of text) {
    if (/\s/.test(ch)) {
      space = out.length > 0;
      continue;
    }
    const family = familyOf(ch, choice);
    const last = out.at(-1);
    // One element per font: its own spaces and punctuation stay inside it, where resvg places them best.
    if (last?.kind === "text" && last.family === family) last.text += (space ? " " : "") + ch;
    else {
      if (space) out.push({ kind: "space" });
      out.push({ kind: "text", family, text: ch, dir: "neutral" });
    }
    space = false;
  }
  for (const seg of out)
    if (seg.kind === "text")
      seg.dir = /[\p{L}\p{N}]/u.test(seg.text) ? (RTL.test(seg.text) ? "rtl" : "ltr") : "neutral";
  return out;
}

/**
 * Left x of each segment (and whether it is drawn right to left), for a line of `base` direction starting at
 * `start` (its left edge for ltr, its right edge for rtl). A simplified Unicode bidi: neutrals (spaces, punctuation,
 * emoji) take the direction of the strong runs around them when those agree, else the line's; runs of one direction
 * form groups; groups follow the line's direction, and inside a group segments follow the group's.
 */
export function placeSegments(
  segs: Segment[],
  widthOf: (seg: Segment) => number,
  base: "rtl" | "ltr",
  start: number,
): { seg: Segment; x: number; rtl: boolean }[] {
  const strong = (i: number, step: 1 | -1) => {
    for (let j = i + step; j >= 0 && j < segs.length; j += step) {
      const s = segs[j]!;
      if (s.kind === "text" && s.dir !== "neutral") return s.dir;
    }
    return undefined;
  };
  const dirs = segs.map((s, i) => {
    if (s.kind === "text" && s.dir !== "neutral") return s.dir;
    const before = strong(i, -1);
    const after = strong(i, 1);
    return before && before === after ? before : base;
  });
  const groups: { dir: "rtl" | "ltr"; items: number[] }[] = [];
  dirs.forEach((dir, i) => {
    const last = groups.at(-1);
    if (last && last.dir === dir) last.items.push(i);
    else groups.push({ dir, items: [i] });
  });

  const placed: { seg: Segment; x: number; rtl: boolean }[] = [];
  let cursor = start;
  for (const group of groups) {
    const width = group.items.reduce((w, i) => w + widthOf(segs[i]!), 0);
    const left = base === "ltr" ? cursor : cursor - width;
    cursor = base === "ltr" ? cursor + width : cursor - width;
    // Inside the group: left to right for ltr, right to left for rtl.
    let x = group.dir === "ltr" ? left : left + width;
    for (const i of group.items) {
      const w = widthOf(segs[i]!);
      if (group.dir === "ltr") {
        placed.push({ seg: segs[i]!, x, rtl: false });
        x += w;
      } else {
        x -= w;
        placed.push({ seg: segs[i]!, x, rtl: true });
      }
    }
  }
  return placed;
}

/**
 * Scripts resvg 2.6.2 (the latest WebAssembly release) shapes wrongly: vowel signs vanish or conjuncts break (seen
 * in Bengali, Gurmukhi, Gujarati, Malayalam, Myanmar; Devanagari conjuncts too). A post using any of them stays
 * native text, which Discord shapes correctly. Checked by eye: Latin, Cyrillic, Greek, Urdu, Arabic, Hebrew, Chinese,
 * Japanese, Korean and Thai render correctly.
 */
const UNSHAPED = /[ऀ-෿ༀ-႟ក-៿຀-໿]/;

export function renderable(text: string): boolean {
  return !UNSHAPED.test(text);
}
