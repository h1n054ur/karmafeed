import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCENT, bodyChunks, cardTextLength, renderPost, titleHeading } from "../../src/cards";
import { BOT_PERMISSIONS, COMMANDS, FEED_COMMAND, installUrl } from "../../src/discord/commands";
import type { Feed } from "../../src/feeds";
import { MAX_AGE_MS, plan, USER_AGENT } from "../../src/poll";
import { parseArcticShift } from "../../src/reddit/arctic-shift";
import type { Post } from "../../src/reddit/types";

const fixture = (name: string) => String(readFileSync(`tests/fixtures/reddit/${name}`));
const archive = ["aww", "interestingasfuck", "NoStupidQuestions"].flatMap((s) =>
  parseArcticShift(JSON.parse(fixture(`arctic-${s}.json`))),
);
const byId = (id: string) => archive.find((p) => p.id === id) as Post;

const post = (over: Partial<Post> = {}): Post => ({
  id: "abc",
  subreddit: "aww",
  title: "A dog",
  author: "someone",
  permalink: "https://www.reddit.com/r/aww/comments/abc/a_dog/",
  createdAt: 1_790_000_000_000,
  kind: "image",
  url: "https://i.redd.it/abc.jpg",
  ...over,
});

describe("titleHeading", () => {
  const url = "https://www.reddit.com/r/pics/comments/abc/x/";

  it("links the title as typed when Discord shows it that way", () => {
    expect(titleHeading("I built Project Leo - a free and open-source file manager", url)).toBe(
      `### [I built Project Leo - a free and open-source file manager](${url})`,
    );
    expect(titleHeading("Temple of Concordia, Sicily (Italy). [OC] #1", url)).toBe(
      `### [Temple of Concordia, Sicily (Italy). [OC] #1](${url})`,
    );
  });

  it("drops the link and escapes the title when it would format, mention or break the link", () => {
    for (const title of [
      "a *bold* claim",
      "snake_case names",
      "ping @everyone",
      "see https://example.com now",
      "so happy :smile:",
      "an open [ bracket",
      "[x](https://evil.example) y",
      "back\\slash",
    ]) {
      const heading = titleHeading(title, url);
      expect(heading.startsWith("### ")).toBe(true);
      expect(heading).not.toContain(url);
    }
    expect(titleHeading("ping @everyone", url)).toBe("### ping \\@everyone");
  });

  it("puts long titles on one line, clipped", () => {
    expect(titleHeading(`a\n${"b".repeat(400)}`, url).length).toBeLessThan(250 + url.length + 10);
    expect(titleHeading("a\nb", url)).toBe(`### [a b](${url})`);
  });
});

describe("renderPost", () => {
  it("is a Components V2 card that pings nobody, sent as r/<sub>", () => {
    const card = renderPost(post({ nsfw: false }));
    expect(card.flags).toBe(1 << 15);
    expect(card.allowed_mentions).toEqual({ parse: [] });
    expect(card.username).toBe("r/aww");
    expect(card.components[0].accent_color).toBe(ACCENT);
    expect(card).not.toHaveProperty("content");
    expect(card).not.toHaveProperty("embeds");
  });

  it("shows an image in a media gallery, blurred when NSFW is unknown or true", () => {
    const shown = renderPost(post({ nsfw: false })).components[0].components.find((c) => c.type === 12);
    expect(shown).toEqual({ type: 12, items: [{ media: { url: "https://i.redd.it/abc.jpg" } }] });
    const blurred = renderPost(post(), { blur: true }).components[0].components.find((c) => c.type === 12);
    expect(blurred).toEqual({
      type: 12,
      items: [{ media: { url: "https://i.redd.it/abc.jpg" }, spoiler: true }],
    });
    expect(JSON.stringify(renderPost(post({ nsfw: true })))).toContain('"spoiler":true');
  });

  it("puts up to 10 gallery images in one gallery", () => {
    const gallery = Array.from({ length: 12 }, (_, i) => ({ url: `https://i.redd.it/${i}.jpg` }));
    const card = renderPost(post({ kind: "gallery", url: "https://www.reddit.com/gallery/abc", gallery }));
    const g = card.components[0].components.find((c) => c.type === 12);
    expect(g?.type === 12 && g.items.length).toBe(10);
  });

  it("escapes Reddit text: no masked links, mentions or headings from a title or body", () => {
    const card = renderPost(
      post({
        kind: "text",
        url: undefined,
        title: "[click](https://evil.test) @everyone",
        text: "# big\n<@123> hi",
      }),
    );
    const text = JSON.stringify(card.components[0].components.filter((c) => c.type === 10));
    expect(text).toContain("\\\\[click\\\\]\\\\(https");
    expect(text).toContain("\\\\@everyone");
    expect(text).toContain("\\\\# big");
    expect(text).toContain("\\\\<\\\\@123\\\\>");
  });

  it("stays inside Discord's 4,000 characters for every real post", () => {
    for (const p of archive) expect(cardTextLength(renderPost(p))).toBeLessThanOrEqual(4000);
    expect(cardTextLength(renderPost(post({ kind: "text", text: "x ".repeat(10_000) })))).toBeLessThanOrEqual(
      4000,
    );
  });

  it("links out for external links, and only https", () => {
    const card = renderPost(post({ kind: "link", url: "https://example.com/article" }));
    const row = card.components[0].components.find((c) => c.type === 1);
    expect(row?.type === 1 && row.components.map((b) => b.label)).toEqual([
      "Open on Reddit",
      "Open example.com",
    ]);
    const insecure = renderPost(post({ kind: "link", url: "http://example.com" }));
    const r2 = insecure.components[0].components.find((c) => c.type === 1);
    expect(r2?.type === 1 && r2.components).toHaveLength(1);
  });

  it("shows a poll's options and status, with a vote button to Reddit", () => {
    const card = renderPost(
      post({
        kind: "poll",
        url: undefined,
        poll: { options: ["Yes", "No [link](x)"], votes: 3, closesAt: Date.now() + 60_000 },
      }),
    );
    const text = JSON.stringify(card);
    expect(text).toContain("◯ Yes");
    expect(text).toContain("No \\\\[link\\\\]");
    expect(text).toContain("3 votes");
    expect(text).toContain("closes <t:");
    expect(text).toContain("Vote on Reddit");
  });

  it("draws a real text post from the fixture with its body", () => {
    const text = byId("1wonqxl");
    expect(text.kind).toBe("text");
    expect(JSON.stringify(renderPost(text))).toContain(JSON.stringify(text.title).slice(1, 20));
  });
});

describe("bodyChunks", () => {
  it("keeps every character of a long post across chunks within the limit, never splitting an escape", () => {
    const para = "नमस्ते दुनिया, यह एक परीक्षण है। [link](x) *bold* ".repeat(60);
    const text = Array.from({ length: 8 }, () => para).join("\n\n");
    const chunks = bodyChunks(text);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(3300);
      expect(c.endsWith("\\")).toBe(false);
    }
    const unescaped = chunks.join(" ").replace(/\\(.)/g, "$1").replace(/\s+/g, "");
    expect(unescaped).toBe(text.replace(/\s+/g, ""));
  });

  it("is one chunk for a short post, and the card says when more follows", () => {
    expect(bodyChunks("short")).toEqual(["short"]);
    const card = renderPost(post({ kind: "text", url: undefined, text: "word ".repeat(2000) }));
    expect(JSON.stringify(card)).toContain("continued below");
  });
});

describe("Reddit user agent", () => {
  it("is descriptive, with the public site as the contact URL", () => {
    expect(USER_AGENT).toBe("karmafeed/0.3 (Discord feed bot; +https://karmafeed.app)");
  });
});

describe("plan", () => {
  const now = 1_790_000_000_000;
  const feed = (over: Partial<Feed> = {}): Feed => ({
    guildId: "g1",
    channelId: "c1",
    subreddit: "aww",
    filters: {},
    addedAt: now - 60_000,
    ...over,
  });

  it("sends a new post to every channel following its subreddit, oldest first", () => {
    const jobs = plan(
      [post({ id: "b", createdAt: now - 1000 }), post({ id: "a", createdAt: now - 2000 })],
      [feed(), feed({ guildId: "g2", channelId: "c2" }), feed({ subreddit: "pics", channelId: "c3" })],
      now,
    );
    expect(jobs.map((j) => `${j.post.id}->${j.channelId}`)).toEqual(["a->c1", "a->c2", "b->c1", "b->c2"]);
  });

  it("matches subreddits case-insensitively", () => {
    expect(plan([post({ subreddit: "Aww", createdAt: now })], [feed()], now)).toHaveLength(1);
  });

  it("never sends posts older than the feed, or than two days", () => {
    expect(plan([post({ createdAt: now - 120_000 })], [feed()], now)).toEqual([]);
    expect(plan([post({ createdAt: now - MAX_AGE_MS - 1 })], [feed({ addedAt: 0 })], now)).toEqual([]);
  });

  it("keeps NSFW out unless the feed allows it, and blurs when unknown", () => {
    expect(plan([post({ nsfw: true, createdAt: now })], [feed()], now)).toEqual([]);
    expect(
      plan([post({ nsfw: true, createdAt: now })], [feed({ filters: { nsfw: true } })], now),
    ).toHaveLength(1);
    expect(plan([post({ createdAt: now })], [feed()], now)[0]?.blur).toBe(true);
    expect(plan([post({ nsfw: false, createdAt: now })], [feed()], now)[0]?.blur).toBe(false);
  });
});

describe("commands", () => {
  it("asks for exactly the permissions the design lists, never Administrator", () => {
    expect(BOT_PERMISSIONS).toBe("536923136");
    expect(BigInt(BOT_PERMISSIONS) & (1n << 3n)).toBe(0n);
  });

  it("registers /feed with its five subcommands, guild-only, within Discord's limits", () => {
    expect(COMMANDS.map((c) => c.name)).toEqual(["feed"]);
    expect(FEED_COMMAND.options.map((o) => o.name)).toEqual(["add", "remove", "list", "preview", "settings"]);
    const walk = (o: { name: string; description: string; options?: readonly unknown[] }): void => {
      expect(o.name).toMatch(/^[-_a-z0-9]{1,32}$/);
      expect(o.description.length).toBeLessThanOrEqual(100);
      for (const child of (o.options ?? []) as (typeof o)[]) walk(child);
    };
    walk(FEED_COMMAND);
  });

  it("puts required options before optional ones, as Discord insists", () => {
    for (const sub of FEED_COMMAND.options) {
      const required = ((sub as { options?: readonly { required?: boolean }[] }).options ?? []).map(
        (o) => o.required === true,
      );
      expect(required).toEqual([...required].sort((a, b) => Number(b) - Number(a)));
    }
  });

  it("builds the install link", () => {
    const url = new URL(installUrl("42"));
    expect(url.searchParams.get("permissions")).toBe(BOT_PERMISSIONS);
    expect(url.searchParams.get("scope")).toBe("bot applications.commands");
  });
});
