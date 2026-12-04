/** A Reddit post as Karmafeed uses it, read from Arctic Shift (see reddit/arctic-shift.ts). */

export type PostKind = "text" | "image" | "gallery" | "video" | "link" | "crosspost" | "poll";

/** `preview`: Reddit's signed ~1080 px copy, uploaded instead when the original is too big to fit. */
export type GalleryImage = {
  url: string;
  width?: number;
  height?: number;
  caption?: string;
  preview?: string;
};

/** A Reddit-hosted video: Streamable brings it into Discord from its v.redd.it link (see video.ts). */
export type Video = { duration?: number };

/** A poll's options, its total votes and when it closes (voting itself stays on Reddit). */
export type Poll = { options: string[]; votes?: number; closesAt?: number };

export type Post = {
  /** Base-36 id without the `t3_` prefix. */
  id: string;
  /** As Reddit writes it (case kept); compare with `subredditKey()`. */
  subreddit: string;
  title: string;
  /** Null for deleted accounts. */
  author: string | null;
  permalink: string;
  createdAt: number;
  kind: PostKind;
  /** What the post points at: the image, the video, the gallery page, the crossposted post or the external link. */
  url?: string;
  thumbnail?: string;
  /** A text post's body as plain text. */
  text?: string;
  flair?: string;
  nsfw?: boolean;
  spoiler?: boolean;
  /** Removed by its moderators, Reddit's filters or its author before Arctic Shift archived it: never sent. */
  removed?: boolean;
  gallery?: GalleryImage[];
  video?: Video;
  poll?: Poll;
  /** A crosspost shows the original's content; this names where it came from. */
  /** A crosspost's original post id, from Arctic Shift's crosspost_parent. */
  crosspostOf?: string;
  crosspostFrom?: { subreddit: string; author: string | null; permalink: string };
};

/** Reddit's names are case-insensitive: the key for de-duplication and storage. */
export function subredditKey(name: string): string {
  return name.toLowerCase();
}
