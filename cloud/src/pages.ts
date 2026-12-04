import type { Post } from "./reddit/types";
import { renderable } from "./render/scripts";
import { renderTextPost } from "./render/text-image";

/**
 * Long text posts as page images: rendered once per post (Cloudflare's cache shares the PNGs between the servers
 * that follow it) and only while the month's rendering stays well inside the Workers plan's included CPU, so a
 * popular bot never runs up a bill: past the budget, posts fall back to native text until the month turns.
 */

/** Longer than this, a text post becomes pages; shorter, it reads better as native text in the card. */
export const TEXT_IMAGE_MIN = 1000;
/**
 * Pages a month rendered before falling back to native text. About 140 ms of CPU a page (measured), so 150,000 pages
 * is about 21 million of the 30 million CPU-ms the Workers Paid plan includes, leaving room for everything else.
 */
export const MONTHLY_PAGE_BUDGET = 150_000;

const cacheKey = (postId: string, n: number) => `https://karmafeed.internal/pages/${postId}/${n}.png`;

export function wantsPages(post: Post): boolean {
  return (
    post.kind === "text" &&
    (post.text?.length ?? 0) > TEXT_IMAGE_MIN &&
    renderable(`${post.title}\n${post.text ?? ""}`)
  );
}

/** The post's page PNGs, from the cache or freshly drawn; undefined when over budget or when drawing fails. */
export async function pagesFor(env: Env, post: Post, now = Date.now()): Promise<Uint8Array[] | undefined> {
  const cache = await caches.open("karmafeed-pages");
  const first = await cache.match(cacheKey(post.id, 0));
  if (first) {
    const count = Number(first.headers.get("x-pages"));
    const pngs = [new Uint8Array(await first.arrayBuffer())];
    for (let n = 1; n < count; n++) {
      const hit = await cache.match(cacheKey(post.id, n));
      if (!hit) break;
      pngs.push(new Uint8Array(await hit.arrayBuffer()));
    }
    if (pngs.length === count) return pngs;
  }

  const month = `pages_${new Date(now).toISOString().slice(0, 7)}`;
  const used = await env.DB.prepare("SELECT value FROM poll_state WHERE key = ?")
    .bind(month)
    .first<{ value: number }>();
  if ((used?.value ?? 0) >= MONTHLY_PAGE_BUDGET) {
    console.warn({ msg: "pages", post: post.id, outcome: "over-budget", used: used?.value });
    return undefined;
  }
  let pngs: Uint8Array[];
  try {
    pngs = (await renderTextPost(post)).pngs;
  } catch (e) {
    console.error({ msg: "pages", post: post.id, outcome: "render-failed", error: String(e) });
    return undefined;
  }
  await env.DB.prepare(
    "INSERT INTO poll_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = value + excluded.value",
  )
    .bind(month, pngs.length)
    .run();
  await Promise.all(
    pngs.map((png, n) =>
      cache.put(
        cacheKey(post.id, n),
        new Response(png, {
          headers: {
            "content-type": "image/png",
            "cache-control": "max-age=86400",
            "x-pages": String(pngs.length),
          },
        }),
      ),
    ),
  );
  return pngs;
}
