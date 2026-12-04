import { breaksAnywhere, isRtl } from "./scripts";

/**
 * Text posts laid out as phone-sized pages, the way the 2021 bot did with Pillow. Pure: text widths come from a
 * `measure` function (resvg's own measurement in production, a fake in tests), so wrapping follows real shaping
 * for every script.
 */

export const PAGE = { width: 1080, height: 1350, pad: 64, maxPages: 10 };
export const STYLE = {
  title: { size: 44, bold: true, lineHeight: 1.3 },
  body: { size: 34, bold: false },
  continued: { size: 26 },
  footer: { size: 24 },
  paragraphGap: 22,
};

export type Measure = (text: string, size: number, bold: boolean) => number;

export type Line = {
  text: string;
  size: number;
  bold: boolean;
  rtl: boolean;
  height: number;
  /** Extra space above the line: between the title and the body, and between paragraphs. */
  gap?: number;
  muted?: boolean;
};
export type Page = { lines: Line[] };

/** Words, or single characters for scripts written without spaces. */
export function tokens(paragraph: string): string[] {
  const out: string[] = [];
  for (const word of paragraph.split(/\s+/).filter(Boolean)) {
    let run = "";
    for (const ch of word) {
      if (breaksAnywhere(ch)) {
        if (run) out.push(run);
        out.push(ch);
        run = "";
      } else run += ch;
    }
    if (run) out.push(run);
  }
  return out;
}

/** Greedy wrap into lines no wider than `max`. A token wider than a line (a long URL) is cut by characters. */
export function wrap(
  paragraph: string,
  max: number,
  size: number,
  bold: boolean,
  measure: Measure,
): string[] {
  const space = measure("a a", size, bold) - measure("aa", size, bold);
  const lines: string[] = [];
  let line = "";
  let width = 0;
  const joinerOf = (a: string, b: string) =>
    a && !(breaksAnywhere(a.slice(-1)) || breaksAnywhere(b[0] ?? "")) ? " " : "";
  for (let token of tokens(paragraph)) {
    let w = measure(token, size, bold);
    while (w > max) {
      // Cut the longest prefix that fits on a line of its own.
      if (line) {
        lines.push(line);
        line = "";
        width = 0;
      }
      const chars = [...token];
      let n = chars.length - 1;
      while (n > 1 && measure(chars.slice(0, n).join(""), size, bold) > max) n = Math.floor(n * 0.8);
      lines.push(chars.slice(0, n).join(""));
      token = chars.slice(n).join("");
      w = measure(token, size, bold);
    }
    const joiner = joinerOf(line, token);
    const extra = (joiner ? space : 0) + w;
    if (line && width + extra > max) {
      lines.push(line);
      line = token;
      width = w;
    } else {
      line += joiner + token;
      width += extra;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * The title and the body's paragraphs, split into at most PAGE.maxPages pages. Later pages start with a small
 * "(continued)" line; a post longer than ten pages ends with a note that the rest is on Reddit.
 */
export function paginate(
  title: string,
  body: string,
  measure: Measure,
  lineHeightOf: (paragraph: string) => number,
): { pages: Page[]; truncated: boolean } {
  // Slack: resvg measures ink, and slanted scripts (Nastaliq) advance a little further than their ink.
  const inner = (PAGE.width - 2 * PAGE.pad) * 0.95;
  const bottom = PAGE.height - PAGE.pad - STYLE.footer.size * 2.5;
  const pages: Page[] = [];
  let lines: Line[] = [];
  let y = PAGE.pad;

  const newPage = () => {
    pages.push({ lines });
    const size = STYLE.continued.size;
    lines = [
      { text: `${title} (continued)`, size, bold: false, rtl: isRtl(title), height: size * 1.6, muted: true },
    ];
    y = PAGE.pad + size * 1.6;
  };

  const titleRtl = isRtl(title);
  for (const text of wrap(title, inner, STYLE.title.size, true, measure)) {
    const height = STYLE.title.size * STYLE.title.lineHeight;
    lines.push({ text, size: STYLE.title.size, bold: true, rtl: titleRtl, height });
    y += height;
  }

  let truncated = false;
  const paragraphs = body
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
  outer: for (const paragraph of paragraphs) {
    const rtl = isRtl(paragraph);
    const height = STYLE.body.size * lineHeightOf(paragraph);
    let gap = STYLE.paragraphGap;
    for (const text of wrap(paragraph, inner, STYLE.body.size, false, measure)) {
      if (y + gap + height > bottom) {
        if (pages.length + 1 >= PAGE.maxPages) {
          truncated = true;
          break outer;
        }
        newPage();
        gap = 0;
      }
      lines.push({ text, size: STYLE.body.size, bold: false, rtl, height, ...(gap ? { gap } : {}) });
      y += gap + height;
      gap = 0;
    }
  }
  pages.push({ lines });
  return { pages, truncated };
}
