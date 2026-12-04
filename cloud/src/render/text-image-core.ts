import { initWasm, Resvg } from "@resvg/resvg-wasm";
import type { Post } from "../reddit/types";
import { PAGE, type Page, paginate, STYLE } from "./layout";
import {
  BASE_FAMILY,
  flagsToLetters,
  fontsNeeded,
  lineHeightFor,
  placeSegments,
  postFonts,
  type Segment,
  segments,
} from "./scripts";

/**
 * A long text post as PNG pages, drawn with resvg (WebAssembly): CPU only, no paid service, the Workers equivalent of
 * the 2021 bot's Pillow. resvg shapes every script itself, right-to-left included, so Urdu reads correctly (Satori,
 * tried first, can't). It does drop any text element mixing Urdu with another font, so each one-font run is its own
 * element, placed here (see `placeSegments`). The WebAssembly module and base fonts are passed in, so the same code
 * runs in the Worker (bundled assets, text-image.ts) and in a local script against the real files.
 */

export type Assets = {
  wasm: WebAssembly.Module | ArrayBuffer | Uint8Array;
  regular: Uint8Array;
  bold: Uint8Array;
};
export type FontFetcher = (family: string, chars: string) => Promise<Uint8Array | undefined>;

const COLOURS = { background: "#1a1a1b", text: "#d7dadc", title: "#ffffff", muted: "#818384" };

let ready: Promise<void> | undefined;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function renderTextPostWith(
  post: Post,
  assets: Assets,
  fetchFont: FontFetcher,
): Promise<{ pngs: Uint8Array[]; truncated: boolean }> {
  ready ??= initWasm(assets.wasm as never);
  await ready;
  const title = flagsToLetters(post.title);
  const body = flagsToLetters(post.text ?? "");
  const all = `${title}\n${body}`;
  const needed = fontsNeeded(all);
  const fetched = await Promise.all([...needed].map(([family, chars]) => fetchFont(family, chars)));
  const fontBuffers = [assets.regular, assets.bold, ...fetched.filter((f) => f !== undefined)];
  const font = { fontBuffers, loadSystemFonts: false, defaultFontFamily: BASE_FAMILY };
  const choice = postFonts(all);
  const attrs = (size: number, bold: boolean) => `font-size="${size}"${bold ? ' font-weight="700"' : ""}`;

  // One-font runs measured by resvg itself, so wrapping follows the real shaping (Nastaliq, Devanagari conjuncts…).
  const widths = new Map<string, number>();
  const runWidth = (family: string, text: string, size: number, bold: boolean) => {
    const key = `${family}|${size}|${bold ? 1 : 0}|${text}`;
    let w = widths.get(key);
    if (w === undefined) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8000" height="${size * 3}"><text x="10" y="${size * 2}" font-family="${family}" ${attrs(size, bold)}>${esc(text)}</text></svg>`;
      w = new Resvg(svg, { font }).getBBox()?.width ?? 0;
      widths.set(key, w);
    }
    return w;
  };
  const spaceWidth = (size: number, bold: boolean) =>
    runWidth(BASE_FAMILY, "a a", size, bold) - runWidth(BASE_FAMILY, "aa", size, bold);
  const segWidth = (seg: Segment, size: number, bold: boolean) =>
    seg.kind === "space" ? spaceWidth(size, bold) : runWidth(seg.family, seg.text, size, bold);
  const measure = (text: string, size: number, bold: boolean) =>
    segments(text, choice).reduce((w, seg) => w + segWidth(seg, size, bold), 0);

  /** One line as positioned one-font elements. */
  const line = (text: string, y: number, rtl: boolean, size: number, bold: boolean, fill: string) =>
    placeSegments(
      segments(text, choice),
      (seg) => segWidth(seg, size, bold),
      rtl ? "rtl" : "ltr",
      rtl ? PAGE.width - PAGE.pad : PAGE.pad,
    )
      .map(({ seg, x, rtl: r }) => {
        if (seg.kind === "space") return "";
        const w = segWidth(seg, size, bold);
        // An rtl run is anchored at its right edge so resvg lays it out right to left from there.
        const at = r ? `x="${(x + w).toFixed(1)}" text-anchor="end" direction="rtl"` : `x="${x.toFixed(1)}"`;
        return `<text ${at} y="${Math.round(y)}" font-family="${seg.family}" ${attrs(size, bold)} fill="${fill}">${esc(seg.text)}</text>`;
      })
      .join("");

  const { pages, truncated } = paginate(title, body, measure, (p) => lineHeightFor(p, choice.arabic));
  const pngs = pages.map((page, i) => {
    const svg = pageSvg(page, i, pages.length, post, truncated, line);
    return new Resvg(svg, { font }).render().asPng();
  });
  return { pngs, truncated };
}

function pageSvg(
  page: Page,
  index: number,
  total: number,
  post: Post,
  truncated: boolean,
  line: (text: string, y: number, rtl: boolean, size: number, bold: boolean, fill: string) => string,
): string {
  const { width, height, pad } = PAGE;
  let y = pad;
  const rows: string[] = [];
  for (const l of page.lines) {
    y += (l.gap ?? 0) + l.height;
    const fill = l.muted ? COLOURS.muted : l.bold ? COLOURS.title : COLOURS.text;
    rows.push(line(l.text, y - l.height * 0.25, l.rtl, l.size, l.bold, fill));
  }
  const footerY = height - pad;
  const left = `r/${post.subreddit}${post.author ? ` · u/${post.author}` : ""}`;
  const right = `${index + 1} / ${total}${truncated && index === total - 1 ? " · the rest is on Reddit" : ""}`;
  rows.push(line(left, footerY, false, STYLE.footer.size, false, COLOURS.muted));
  rows.push(
    `<text x="${width - pad}" y="${footerY}" text-anchor="end" font-family="${BASE_FAMILY}" font-size="${STYLE.footer.size}" fill="${COLOURS.muted}">${esc(right)}</text>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${COLOURS.background}"/>${rows.join("")}</svg>`;
}
