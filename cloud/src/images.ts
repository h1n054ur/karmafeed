import { USER_AGENT } from "./poll";
import { inlineImages } from "./reddit/inline";
import type { Post } from "./reddit/types";

/**
 * A post's pictures, fetched so they can be uploaded with the card: Discord then hosts its own copy, and a picture
 * deleted on Reddit later (a repost taken down, an account removed) still shows. Linking Reddit's copy broke exactly
 * that way (seen live: "The eyes chico" repost, 404 an hour later).
 */

/** Discord's request size is bounded too; ten gallery originals at full size can pass 50 MB. Memory stays bounded. */
const MAX_TOTAL = 24 * 1024 * 1024;
const ENVELOPE = 256 * 1024;

/** Per source, in order: uploaded bytes, a link (too big), or missing (Reddit no longer serves it). */
export type Picture = { name: string; type: string; bytes: Uint8Array } | { url: string } | { missing: true };

/** Reddit galleries hold up to 20 pictures; a Discord gallery shows 10, so a second message carries the rest. */
export const PICTURES_PER_MESSAGE = 10;

export function pictureSources(post: Post): { url: string; caption?: string; preview?: string }[] {
  if (post.kind === "gallery" && post.gallery?.length) return post.gallery.slice(0, 20);
  if (post.kind === "image" && post.url) return [{ url: post.url }];
  if ((post.kind === "text" || post.kind === "poll") && post.text)
    return inlineImages(post.text)
      .images.slice(0, 20)
      .map((url) => ({ url }));
  return [];
}

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};

/**
 * Each picture as an upload when it fits the budget, else its URL (rare: an enormous original). A picture Reddit no
 * longer serves is left out. In order, so the gallery reads as posted.
 */
export async function fetchPictures(
  sources: { url: string; preview?: string }[],
  uploadLimit: number,
  first = 1,
): Promise<Picture[]> {
  let budget = Math.min(uploadLimit, MAX_TOTAL) - ENVELOPE;
  const out: Picture[] = [];
  for (const [n, source] of sources.entries()) {
    // A fair share of what's left, so one huge original can't crowd out the rest of the gallery.
    const share = budget / (sources.length - n);
    let got = await download(source.url, share);
    // Reddit's 1080 px copy when the original is too big or isn't served at the address we built.
    if ((got === "too-big" || got === "missing") && source.preview)
      got = await download(source.preview, share);
    if (got === "missing") out.push({ missing: true });
    else if (got === "too-big") out.push({ url: source.url });
    else {
      budget -= got.bytes.byteLength;
      out.push({ name: `image-${first + n}.${EXT[got.type]}`, ...got });
    }
  }
  return out;
}

async function download(
  url: string,
  max: number,
): Promise<{ type: string; bytes: Uint8Array } | "too-big" | "missing"> {
  const res = await fetch(url, { headers: { "user-agent": USER_AGENT } });
  const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim();
  const size = Number(res.headers.get("content-length"));
  if (!res.ok || !EXT[type]) {
    await res.body?.cancel();
    return "missing";
  }
  if (Number.isFinite(size) && size > max) {
    await res.body?.cancel();
    return "too-big";
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  return bytes.byteLength > max ? "too-big" : { type, bytes };
}
