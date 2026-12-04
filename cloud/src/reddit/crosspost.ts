import type { Post } from "./types";

/**
 * A crosspost shows the original's content (its text, pictures or video) under the crossposter's title, with a line
 * naming where it came from. Reddit's listing embeds a video's MP4s or pictures in the crosspost itself; the rest
 * (text, the original's kind and link) comes from the original, looked up in Arctic Shift. Pure.
 */

/** The original's id from a crosspost's link (`/r/x/comments/<id>/…`). */
export function crosspostOriginId(post: Post): string | undefined {
  if (post.kind !== "crosspost") return undefined;
  // Arctic Shift names the original; its url is the shared media (a YouTube link, say), not the original's thread.
  return post.crosspostOf ?? (post.url && /\/comments\/([a-z0-9]+)(?:\/|$)/.exec(post.url)?.[1]) ?? undefined;
}

export function resolveCrosspost(post: Post, original: Post | undefined): Post {
  if (post.kind !== "crosspost" || !original || original.kind === "crosspost") return post;
  const { url, text, thumbnail, gallery, video } = original;
  return {
    ...post,
    kind: original.kind,
    ...(url && original.kind !== "text" ? { url } : { url: undefined }),
    ...(text ? { text } : {}),
    ...(thumbnail && !post.thumbnail ? { thumbnail } : {}),
    ...(gallery ? { gallery } : {}),
    ...(video ? { video } : {}),
    nsfw: post.nsfw === true || original.nsfw === true,
    crosspostFrom: { subreddit: original.subreddit, author: original.author, permalink: original.permalink },
  };
}
