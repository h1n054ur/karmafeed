import { decodeEntities } from "./text";
import type { Post, PostKind } from "./types";

/**
 * Arctic Shift, Karmafeed's source since Reddit ended RSS (2026-11-13): a third-party archive serving Reddit's post
 * JSON, one subreddit per request. It archives a new post within seconds (measured 2026-12-03: 5 to 15 s), but
 * freezes score and comments when it ingests a post, so cards leave them out. It's a free service run by one person:
 * every request goes through arcticGet, which waits out its 429 window (X-RateLimit-Reset) for every caller and retries
 * its "slow down" (422) once.
 */

const BASE = "https://arctic-shift.photon-reddit.com/api/posts/search";
export const USER_AGENT = "karmafeed/0.3 (Discord feed bot; +https://karmafeed.app)";
const OPEN_KEY = "arctic_open_at";

/** Posts by id (up to 100): a crosspost's original. */
export function arcticShiftIdsUrl(ids: string[]): string {
  return `https://arctic-shift.photon-reddit.com/api/posts/ids?ids=${ids.join(",")}`;
}

/** Newest first; `afterMs` limits it to posts created after the newest one already seen. */
export function arcticShiftUrl(subreddit: string, afterMs?: number, limit = 100): string {
  const q = new URLSearchParams({ subreddit, sort: "desc", limit: String(limit) });
  if (afterMs !== undefined) q.set("after", String(Math.floor(afterMs / 1000)));
  return `${BASE}?${q}`;
}

/**
 * The posts at an Arctic Shift URL, or undefined when it couldn't answer: rate-limited (its window then stays closed
 * for every caller until its reset), busy twice in a row, or failing. A closed window is never asked.
 */
export async function arcticGet(env: Env, url: string, now = Date.now()): Promise<Post[] | undefined> {
  const open = await env.DB.prepare("SELECT value FROM poll_state WHERE key = ?")
    .bind(OPEN_KEY)
    .first<{ value: number }>();
  if ((open?.value ?? 0) > now) return undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT } }).catch(() => undefined);
    if (!res) return undefined;
    if (res.status === 429) {
      await res.body?.cancel();
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      await env.DB.prepare(
        "INSERT INTO poll_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      )
        .bind(OPEN_KEY, now + (Number.isFinite(reset) && reset > 0 ? reset : 60) * 1000)
        .run();
      console.warn({ msg: "arctic-shift", outcome: "rate-limited", reset });
      return undefined;
    }
    const body = res.ok
      ? ((await res.json().catch(() => undefined)) as { data?: unknown } | undefined)
      : undefined;
    if (!res.ok) await res.body?.cancel();
    // A busy server answers 422 or a null page with "Timeout. Maybe slow down a bit": one retry a second later.
    if (res.ok && Array.isArray(body?.data)) return parseArcticShift(body);
    if (res.status !== 422 && !(res.ok && body?.data === null)) {
      console.warn({ msg: "arctic-shift", outcome: "failed", status: res.status });
      return undefined;
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 1000));
  }
  console.warn({ msg: "arctic-shift", outcome: "busy" });
  return undefined;
}

type Raw = {
  id?: unknown;
  subreddit?: unknown;
  title?: unknown;
  author?: unknown;
  permalink?: unknown;
  created_utc?: unknown;
  url?: unknown;
  thumbnail?: unknown;
  selftext?: unknown;
  is_self?: unknown;
  is_gallery?: unknown;
  is_video?: unknown;
  media?: unknown;
  post_hint?: unknown;
  domain?: unknown;
  crosspost_parent?: unknown;
  media_metadata?: unknown;
  poll_data?: unknown;
  gallery_data?: unknown;
  link_flair_text?: unknown;
  over_18?: unknown;
  spoiler?: unknown;
  removed_by_category?: unknown;
};

export function parseArcticShift(json: unknown): Post[] {
  const data = (json as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? parsePosts(data) : [];
}

/** Reddit's post objects (Arctic Shift's `data`, or old.reddit.com's listing children) as Posts; malformed ones skipped. */
export function parsePosts(raws: unknown[]): Post[] {
  const posts: Post[] = [];
  for (const raw of raws) {
    const post = raw && typeof raw === "object" ? parsePost(raw as Raw) : undefined;
    if (post) posts.push(post);
  }
  return posts;
}

function parsePost(r: Raw): Post | undefined {
  if (
    !str(r.id) ||
    !str(r.subreddit) ||
    typeof r.title !== "string" ||
    !str(r.permalink) ||
    typeof r.created_utc !== "number"
  )
    return undefined;
  const kind = kindOf(r);
  const url = str(r.url) ? decodeEntities(r.url as string) : undefined;
  const thumbnail =
    str(r.thumbnail) && /^https:\/\//.test(r.thumbnail as string) ? (r.thumbnail as string) : undefined;
  const text =
    typeof r.selftext === "string" && !/^\[(removed|deleted)\]$/.test(r.selftext) ? r.selftext.trim() : "";
  const flair = typeof r.link_flair_text === "string" ? r.link_flair_text.trim() : "";
  return {
    id: r.id as string,
    subreddit: r.subreddit as string,
    title: decodeEntities(r.title),
    author: str(r.author) && r.author !== "[deleted]" ? (r.author as string) : null,
    permalink: `https://www.reddit.com${r.permalink as string}`,
    createdAt: r.created_utc * 1000,
    kind,
    ...(kind === "crosspost" ? { crosspostOf: (r.crosspost_parent as string).replace(/^t3_/, "") } : {}),
    ...(url && kind !== "text" ? { url } : {}),
    ...(thumbnail ? { thumbnail } : {}),
    ...(kind === "text" && text ? { text } : {}),
    ...(flair ? { flair } : {}),
    nsfw: r.over_18 === true,
    spoiler: r.spoiler === true,
    ...(r.removed_by_category != null ? { removed: true } : {}),
    ...(kind === "gallery" ? galleryOf(r) : {}),
    ...(kind === "poll" ? pollOf(r) : {}),
    ...(kind === "video" ? videoOf(r) : {}),
  };
}

const EXT: Record<string, string> = {
  "image/jpg": "jpg",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** A video's length, for the card that says it's too long to bring into Discord. */
function videoOf(r: Raw): Pick<Post, "video"> {
  const duration = (r.media as { reddit_video?: { duration?: unknown } } | null | undefined)?.reddit_video
    ?.duration;
  return typeof duration === "number" && duration > 0 ? { video: { duration } } : {};
}

/** A gallery's originals, in the gallery's order, from Reddit's media metadata (absent while Reddit processes it). */
function galleryOf(r: Raw): { gallery?: { url: string; caption?: string; preview?: string }[] } {
  const items = (r.gallery_data as { items?: { media_id?: unknown; caption?: unknown }[] } | null)?.items;
  const meta = r.media_metadata as Record<
    string,
    { status?: unknown; m?: unknown; p?: { x?: unknown; u?: unknown }[] }
  > | null;
  if (!Array.isArray(items) || !meta) return {};
  const gallery: { url: string; caption?: string; preview?: string }[] = [];
  for (const item of items) {
    const id = typeof item.media_id === "string" ? item.media_id : undefined;
    const m = id ? meta[id] : undefined;
    const ext = typeof m?.m === "string" ? EXT[m.m] : undefined;
    const caption = typeof item.caption === "string" ? item.caption.trim() : "";
    const previews = (m?.p ?? []).filter(
      (p) => typeof p.x === "number" && p.x <= 1080 && typeof p.u === "string",
    );
    const top = previews.at(-1);
    const preview = typeof top?.u === "string" ? decodeEntities(top.u) : undefined;
    // The original keeps its upload's extension (.jpeg, not always .jpg): Reddit's own preview path shows it.
    const real = preview ? new RegExp(`/${id}\\.(\\w+)\\?`).exec(preview)?.[1]?.toLowerCase() : undefined;
    if (id && ext && m?.status === "valid" && /^\w+$/.test(id))
      gallery.push({
        url: `https://i.redd.it/${id}.${real ?? ext}`,
        ...(caption ? { caption } : {}),
        ...(preview ? { preview } : {}),
      });
  }
  return gallery.length ? { gallery } : {};
}

/** A poll's options from Reddit's poll data. Its vote count is frozen at ingest, so it's left out. */
function pollOf(r: Raw): { poll?: { options: string[]; closesAt?: number } } {
  const data = r.poll_data as { options?: { text?: unknown }[]; voting_end_timestamp?: unknown } | null;
  const options = (data?.options ?? [])
    .map((o) => (typeof o.text === "string" ? o.text : ""))
    .filter(Boolean);
  if (!options.length) return {};
  const end = data?.voting_end_timestamp;
  return { poll: { options, ...(typeof end === "number" ? { closesAt: end } : {}) } };
}

function kindOf(r: Raw): PostKind {
  if (r.poll_data) return "poll";
  if (r.is_self === true) return "text";
  if (str(r.crosspost_parent)) return "crosspost";
  if (r.is_gallery === true) return "gallery";
  if (r.is_video === true || r.domain === "v.redd.it") return "video";
  if (r.post_hint === "image" || r.domain === "i.redd.it") return "image";
  return "link";
}

function str(value: unknown): boolean {
  return typeof value === "string" && value.length > 0;
}
