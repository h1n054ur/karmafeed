import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import type { Post } from "../reddit/types";
import boldFont from "./fonts/NotoSans-Bold.ttf";
import regularFont from "./fonts/NotoSans-Regular.ttf";
import { renderTextPostWith } from "./text-image-core";

/** The renderer with the Worker's bundled assets, and fonts for other scripts from Google Fonts. */

const USER_AGENT = "karmafeed/0.2 (Discord feed bot; +https://karmafeed.app)";
const fontCache = new Map<string, Promise<Uint8Array | undefined>>();

/** One family cut to `chars`, from Google Fonts (the CSS names a TTF for a plain client). Cached per isolate. */
export function fetchGoogleFont(family: string, chars: string): Promise<Uint8Array | undefined> {
  const key = `${family}|${chars}`;
  let f = fontCache.get(key);
  if (!f) {
    f = (async () => {
      const q = new URLSearchParams({ family, text: chars });
      const css = await fetch(`https://fonts.googleapis.com/css2?${q}`, {
        headers: { "user-agent": USER_AGENT },
      });
      const url = css.ok ? /url\((https:[^)]+)\)/.exec(await css.text())?.[1] : undefined;
      if (!url) return undefined;
      const font = await fetch(url);
      return font.ok ? new Uint8Array(await font.arrayBuffer()) : undefined;
    })().catch(() => undefined);
    fontCache.set(key, f);
  }
  return f;
}

export function renderTextPost(post: Post) {
  return renderTextPostWith(
    post,
    { wasm: resvgWasm, regular: new Uint8Array(regularFont), bold: new Uint8Array(boldFont) },
    fetchGoogleFont,
  );
}
