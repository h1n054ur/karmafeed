import { USER_AGENT } from "../poll";

/**
 * X (Twitter) links: Discord's own preview shows an X post's text but often not its media (seen live: a GIF post
 * previewed as text only). FxTwitter's free API returns the post's text, photos and video files, so the media can be
 * uploaded with the card like Reddit's. Parsing is pure; `fetchXPost` is the one network call.
 */

export type XPost = {
  handle: string;
  name?: string;
  text: string;
  photos: string[];
  /** Video (or GIF) files, highest bitrate first. */
  videos: string[][];
};

const STATUS =
  /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter|fixupx|fxtwitter|vxtwitter|fixvx)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})/;

export function xStatus(url: string | undefined): { user: string; id: string } | undefined {
  const m = url ? STATUS.exec(url) : null;
  return m?.[1] && m[2] ? { user: m[1], id: m[2] } : undefined;
}

type Fx = {
  tweet?: {
    text?: unknown;
    author?: { screen_name?: unknown; name?: unknown };
    media?: {
      photos?: { url?: unknown }[];
      videos?: { url?: unknown; variants?: { url?: unknown; bitrate?: unknown; content_type?: unknown }[] }[];
    };
  };
};

export function parseFx(json: unknown): XPost | undefined {
  const t = (json as Fx | null)?.tweet;
  if (!t || typeof t.author?.screen_name !== "string") return undefined;
  const https = (u: unknown): u is string => typeof u === "string" && u.startsWith("https://");
  const photos = (t.media?.photos ?? []).map((p) => p.url).filter(https);
  const videos = (t.media?.videos ?? [])
    .map((v) => {
      const variants = (v.variants ?? [])
        .filter((x) => https(x.url) && (x.content_type === undefined || x.content_type === "video/mp4"))
        .sort((a, b) => Number(b.bitrate ?? 0) - Number(a.bitrate ?? 0))
        .map((x) => x.url as string);
      return variants.length ? variants : https(v.url) ? [v.url] : [];
    })
    .filter((list) => list.length);
  return {
    handle: t.author.screen_name,
    ...(typeof t.author.name === "string" ? { name: t.author.name } : {}),
    text: typeof t.text === "string" ? t.text : "",
    photos,
    videos,
  };
}

export async function fetchXPost(url: string): Promise<XPost | undefined> {
  const s = xStatus(url);
  if (!s) return undefined;
  const res = await fetch(`https://api.fxtwitter.com/${s.user}/status/${s.id}`, {
    headers: { "user-agent": USER_AGENT },
  }).catch(() => undefined);
  if (!res?.ok) {
    await res?.body?.cancel();
    return undefined;
  }
  return parseFx(await res.json().catch(() => null));
}
