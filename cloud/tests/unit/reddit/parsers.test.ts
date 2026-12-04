import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { arcticShiftUrl, parseArcticShift } from "../../../src/reddit/arctic-shift";
import { MAX_PER_COMMAND, normalizeSubreddit, parseSubreddits } from "../../../src/reddit/subreddit";
import { decodeEntities, htmlToText } from "../../../src/reddit/text";

// Real Arctic Shift responses captured on 2026-09-24.
const fixture = (name: string) => String(readFileSync(`tests/fixtures/reddit/${name}`));

describe("parseArcticShift", () => {
  it("maps Reddit's JSON", () => {
    const posts = parseArcticShift(JSON.parse(fixture("arctic-aww.json")));
    expect(posts).toHaveLength(25);
    expect(posts[0]).toMatchObject({
      id: "1wonnen",
      subreddit: "aww",
      kind: "image",
      createdAt: 1790211381 * 1000,
      nsfw: false,
    });
    const video = posts.find((p) => p.kind === "video");
    expect(video?.video?.duration).toBeGreaterThan(0);
    const kinds = new Set(posts.map((p) => p.kind));
    expect(kinds).toEqual(new Set(["image", "video", "gallery", "link"]));
  });

  it("keeps a text post's Markdown and drops empty bodies", () => {
    const posts = parseArcticShift(JSON.parse(fixture("arctic-NoStupidQuestions.json")));
    expect(posts.every((p) => p.kind === "text")).toBe(true);
    expect(posts[0]?.text).toBeUndefined();
    expect(posts.some((p) => (p.text?.length ?? 0) > 0)).toBe(true);
  });

  it("marks posts removed before Arctic Shift archived them", () => {
    const posts = parseArcticShift(JSON.parse(fixture("arctic-selfhosted-removed.json")));
    expect(posts).toHaveLength(10);
    expect(posts.every((p) => p.removed)).toBe(true);
    const aww = parseArcticShift(JSON.parse(fixture("arctic-aww.json")));
    expect(aww.filter((p) => p.removed)).toHaveLength(8);
    expect(aww.find((p) => p.id === "1wonnen")?.removed).toBeUndefined();
  });

  it("ignores junk", () => {
    expect(parseArcticShift(null)).toEqual([]);
    expect(parseArcticShift({ data: [{ id: 1 }, {}] })).toEqual([]);
  });

  it("builds the search URL, after the newest post seen", () => {
    const url = new URL(arcticShiftUrl("aww", 1_790_000_000_500));
    expect(url.searchParams.get("subreddit")).toBe("aww");
    expect(url.searchParams.get("sort")).toBe("desc");
    expect(url.searchParams.get("after")).toBe("1790000000");
  });
});

describe("normalizeSubreddit", () => {
  it("accepts the ways people write a subreddit", () => {
    for (const input of [
      "aww",
      "r/aww",
      "/r/aww/",
      " R/Aww ",
      "https://www.reddit.com/r/aww/new/",
      "old.reddit.com/r/aww",
    ])
      expect(normalizeSubreddit(input)).toBe("aww");
    expect(normalizeSubreddit("NoStupidQuestions")).toBe("nostupidquestions");
    expect(normalizeSubreddit("de")).toBe("de");
  });

  it("refuses what can't be a subreddit name", () => {
    for (const input of ["", "a", "_aww", "aww!", "a".repeat(22), "r/", "u/someone", "aww pics"])
      expect(normalizeSubreddit(input)).toBeUndefined();
  });
});

describe("parseSubreddits", () => {
  it("reads a list typed with commas, spaces or +, deduplicated in order", () => {
    expect(parseSubreddits("aww, pics memes+r/Aww  /r/technology/")).toEqual({
      names: ["aww", "pics", "memes", "technology"],
      invalid: [],
      overLimit: [],
    });
  });

  it("reports what couldn't be a name, and past the limit", () => {
    const many = Array.from({ length: MAX_PER_COMMAND + 2 }, (_, i) => `sub${i}`).join(",");
    const r = parseSubreddits(`${many}, bad!name`);
    expect(r.names).toHaveLength(MAX_PER_COMMAND);
    expect(r.overLimit).toEqual([`sub${MAX_PER_COMMAND}`, `sub${MAX_PER_COMMAND + 1}`]);
    expect(r.invalid).toEqual(["bad!name"]);
    expect(parseSubreddits("  , ,")).toEqual({ names: [], invalid: [], overLimit: [] });
  });
});

describe("text", () => {
  it("decodes named and numeric entities once", () => {
    expect(decodeEntities("Tom &amp; Jerry &#32;&#x1F600; &amp;amp;")).toBe("Tom & Jerry  😀 &amp;");
  });

  it("turns Reddit's Markdown HTML into readable text", () => {
    const html =
      '<div class="md"><p>Hello <strong>there</strong></p><ul><li>one</li><li>two</li></ul><p><a href="https://x.test/a?b=1&amp;c=2">docs</a> and <a href="https://y.test">https://y.test</a></p></div>';
    expect(htmlToText(html)).toBe(
      "Hello there\n\n• one\n• two\n\ndocs (https://x.test/a?b=1&c=2) and https://y.test",
    );
  });
});
