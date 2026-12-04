import { clip, IS_COMPONENTS_V2, md } from "./discord/kit/message";
import { inlineImages } from "./reddit/inline";
import type { Post } from "./reddit/types";

/**
 * A post as a Discord card: Components V2, one container, sent through the channel's webhook as `r/<sub>`. Built
 * on the kit's escaping (`md`, `clip`); Karmafeed adds media galleries, which GitNotify's cards don't use.
 * Discord allows 4,000 characters of text across a message; title, meta and body stay well inside it.
 */

/** Karmafeed's accent: the 2021 bot's orange. */
export const ACCENT = 0xff8800;
/** Native body text: title and meta stay inside Discord's 4,000 characters too. */
const BODY_MAX = 3300;

type Text = { type: 10; content: string };
type Gallery = { type: 12; items: { media: { url: string }; spoiler?: boolean; description?: string }[] };
type Separator = { type: 14; divider: boolean; spacing: 1 | 2 };
type Row = { type: 1; components: { type: 2; style: 5; label: string; url: string }[] };

export type PostCard = {
  flags: typeof IS_COMPONENTS_V2;
  allowed_mentions: { parse: [] };
  username: string;
  components: [{ type: 17; accent_color: number; components: (Text | Gallery | Separator | Row)[] }];
};

/**
 * How a video post's video reaches Discord: `attached` as this message's `video.mp4` (a direct upload), `linked`
 * (a Streamable link follows the card and Discord plays it), or `unavailable` (neither worked: say so, rarely).
 */
export type VideoMode = "attached" | "linked" | "unavailable";

export function renderPost(
  post: Post,
  /** `media`: the gallery's items, when they are uploaded with the message (`attachment://…`) or otherwise chosen. */
  opts: {
    blur?: boolean;
    video?: VideoMode;
    pages?: number;
    media?: string[];
    /** Per gallery item, in `media`'s order: its caption, shown as the item's description and listed under it. */
    captions?: (string | undefined)[];
    /** Text quoted from the linked page (an X post), with who wrote it. */
    quote?: { by: string; text: string };
  } = {},
): PostCard {
  const hide = opts.blur === true || post.nsfw === true || post.spoiler === true;
  const parts: (Text | Gallery | Separator | Row)[] = [
    { type: 10, content: titleHeading(post.title, post.permalink) },
    { type: 10, content: `-# ${meta(post)}` },
  ];

  const images = opts.media
    ? opts.media
    : opts.pages
      ? Array.from({ length: opts.pages }, (_, n) => `attachment://page-${n + 1}.png`)
      : post.kind === "video" && opts.video === "attached"
        ? ["attachment://video.mp4"]
        : post.kind === "video" && opts.video === "linked"
          ? []
          : post.kind === "gallery" && post.gallery?.length
            ? post.gallery.slice(0, 10).map((g) => g.url)
            : post.kind === "image" && post.url
              ? [post.url]
              : post.thumbnail && post.kind !== "text" && post.kind !== "link"
                ? [post.thumbnail]
                : [];
  if (images.length)
    parts.push({
      type: 12,
      items: images.map((url, i) => ({
        media: { url },
        ...(opts.captions?.[i] ? { description: clip(opts.captions[i]!, 1000) } : {}),
        ...(hide ? { spoiler: true } : {}),
      })),
    });

  const captioned = (opts.captions ?? [])
    .map((c, i) => (c ? `**${i + 1}.** ${md(c, 300)}` : ""))
    .filter(Boolean);
  if (captioned.length) parts.push({ type: 10, content: clip(captioned.join("\n"), 1500) });
  // A text post's own pictures are in the gallery, so their links come out of the text.
  const text = post.text ? inlineImages(post.text).text : "";
  if ((post.kind === "text" || post.kind === "poll") && text && !opts.pages) {
    const chunks = bodyChunks(text);
    parts.push({ type: 10, content: chunks[0] ?? "" });
    if (chunks.length > 1) parts.push({ type: 10, content: `-# 1 / ${chunks.length} · continued below` });
  }
  if (post.kind === "poll" && post.poll) {
    const { options, votes, closesAt } = post.poll;
    const status = [
      votes !== undefined ? `${votes} vote${votes === 1 ? "" : "s"}` : undefined,
      closesAt
        ? `${closesAt > Date.now() ? "closes" : "closed"} <t:${Math.floor(closesAt / 1000)}:R>`
        : undefined,
    ].filter(Boolean);
    parts.push({
      type: 10,
      content: `📊 **Poll**\n${options.map((o) => `◯ ${md(o, 120)}`).join("\n")}${status.length ? `\n-# ${status.join(" · ")}` : ""}`,
    });
  }
  if (post.kind === "video" && opts.video !== "attached" && opts.video !== "linked")
    parts.push({
      type: 10,
      content: `▶️ ${post.video?.duration ? `This ${duration(post.video.duration)} video is` : "This video is"} too long to bring into Discord for free: watch it on Reddit.`,
    });
  if (opts.quote) {
    const lines = opts.quote.text
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => `> ${md(l, 500)}`)
      .join("\n");
    parts.push({ type: 10, content: clip(`${lines ? `${lines}\n` : ""}-# ${md(opts.quote.by, 80)}`, 2000) });
  }
  if (post.crosspostFrom)
    parts.splice(2, 0, {
      type: 10,
      content: `-# ↪️ Crossposted from [r/${md(post.crosspostFrom.subreddit, 40)}](${post.crosspostFrom.permalink})${post.crosspostFrom.author ? ` · u/${md(post.crosspostFrom.author, 40)}` : ""}`,
    });
  if (post.kind === "crosspost" && post.url)
    parts.push({ type: 10, content: `↪️ Crossposted from ${post.url}` });
  if (post.kind === "link" && post.url) parts.push({ type: 10, content: `🔗 ${domain(post.url)}` });

  const buttons = [
    {
      type: 2 as const,
      style: 5 as const,
      label: post.kind === "poll" ? "Vote on Reddit" : "Open on Reddit",
      url: post.permalink,
    },
  ];
  if (post.kind === "link" && post.url?.startsWith("https://"))
    buttons.push({ type: 2, style: 5, label: clip(`Open ${domain(post.url)}`, 80), url: post.url });
  parts.push({ type: 14, divider: true, spacing: 1 }, { type: 1, components: buttons });

  return {
    flags: IS_COMPONENTS_V2,
    allowed_mentions: { parse: [] },
    username: `r/${post.subreddit}`,
    components: [{ type: 17, accent_color: ACCENT, components: parts }],
  };
}

/** The rest of a gallery over ten pictures: a small card with the next gallery, sent as the same r/<sub>. */
export function moreCard(
  subreddit: string,
  from: number,
  to: number,
  total: number,
  media: string[],
  captions: (string | undefined)[],
  blur: boolean,
): PostCard {
  const captioned = captions.map((c, i) => (c ? `**${from + i}.** ${md(c, 300)}` : "")).filter(Boolean);
  return {
    flags: IS_COMPONENTS_V2,
    allowed_mentions: { parse: [] },
    username: `r/${subreddit}`,
    components: [
      {
        type: 17,
        accent_color: ACCENT,
        components: [
          { type: 10, content: `-# Pictures ${from}–${to} of ${total}` },
          {
            type: 12,
            items: media.map((url, i) => ({
              media: { url },
              ...(captions[i] ? { description: clip(captions[i]!, 1000) } : {}),
              ...(blur ? { spoiler: true } : {}),
            })),
          },
          ...(captioned.length ? [{ type: 10 as const, content: clip(captioned.join("\n"), 1500) }] : []),
        ],
      },
    ],
  };
}

/**
 * The card's heading: the title as a link to the post when Discord can show it there as typed, else the escaped title
 * without a link (the "Open on Reddit" button still opens the post). Discord shows backslash escapes literally inside a
 * link's text, still formats `*`, `_`, `~`, `|` and backticks there, and drops the link entirely for a mention, a URL, an
 * `:emoji:`, an unpaired `[` or a `](` (checked in Discord, 2026-12-04).
 */
export function titleHeading(title: string, url: string): string {
  const text = clip(title.replace(/\s+/g, " ").trim(), 250);
  return linkSafe(text) ? `### [${text}](${url})` : `### ${md(title, 250)}`;
}

function linkSafe(text: string): boolean {
  if (!text || /[\\*_~`|@<]|:\w+:|https?:\/\/|www\.|\]\(/i.test(text)) return false;
  let depth = 0;
  for (const ch of text) {
    if (ch === "[") depth++;
    else if (ch === "]") depth--;
    if (depth < 0 || depth > 1) return false;
  }
  return depth === 0;
}

function meta(post: Post): string {
  const bits = [post.author ? `u/${md(post.author, 40)}` : "u/[deleted]"];
  if (post.flair) bits.push(md(post.flair, 40));
  if (post.nsfw) bits.push("🔞 NSFW");
  if (post.spoiler) bits.push("⚠️ Spoiler");
  bits.push(`<t:${Math.floor(post.createdAt / 1000)}:R>`);
  return bits.join(" · ");
}

/** A text post's body: each line escaped like a title (no masked links, mentions or headings), then clipped. */
/**
 * A text post's body, escaped line by line like a title (no masked links, mentions or headings), then packed into
 * chunks of at most BODY_MAX characters at line boundaries: the first goes in the card, the rest follow as their own
 * messages, so nothing is cut off. A line longer than a chunk is split at a space.
 */
export function bodyChunks(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    let line = raw.trim() ? md(raw, 100_000) : "";
    while (line.length > BODY_MAX) {
      const cut = line.lastIndexOf(" ", BODY_MAX) > BODY_MAX / 2 ? line.lastIndexOf(" ", BODY_MAX) : BODY_MAX;
      // Never split an escape from the character it escapes.
      const at = line[cut - 1] === "\\" ? cut - 1 : cut;
      lines.push(line.slice(0, at));
      line = line.slice(at).trimStart();
    }
    lines.push(line);
  }
  const chunks: string[] = [];
  let chunk = "";
  for (const line of lines) {
    const next = chunk ? `${chunk}\n${line}` : line;
    if (next.length > BODY_MAX && chunk) {
      chunks.push(chunk.trim());
      chunk = line;
    } else chunk = next;
  }
  if (chunk.trim()) chunks.push(chunk.trim());
  return chunks.map((c) => c.replace(/\n{3,}/g, "\n\n"));
}

/** A continuation of a long text post, as the same r/<sub>. */
export function textCard(subreddit: string, chunk: string, part: number, total: number): PostCard {
  return {
    flags: IS_COMPONENTS_V2,
    allowed_mentions: { parse: [] },
    username: `r/${subreddit}`,
    components: [
      {
        type: 17,
        accent_color: ACCENT,
        components: [
          { type: 10, content: chunk },
          { type: 10, content: `-# ${part} / ${total}` },
        ],
      },
    ],
  };
}

function duration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m ? `${m} min${s ? ` ${s} s` : ""}` : `${s} s`;
}

function domain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "link";
  }
}

/** Every text display's content length, for asserting Discord's 4,000 character budget in tests. */
export function cardTextLength(card: PostCard): number {
  return card.components[0].components.reduce((n, c) => n + (c.type === 10 ? c.content.length : 0), 0);
}
