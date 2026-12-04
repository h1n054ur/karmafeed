import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRedditListing, redditIdsUrl, redditNewUrl, splitPart } from "../../../src/reddit/reddit";

// Real old.reddit.com answers read through our fetch service (2026-12-04).
const fixture = (name: string) => JSON.parse(String(readFileSync(`tests/fixtures/reddit/${name}`)));

describe("old.reddit.com addresses", () => {
  it("asks for a bundle's subreddits together, and posts by id", () => {
    expect(redditNewUrl(["aww", "pics"], 100)).toBe(
      "https://old.reddit.com/r/aww+pics/new.json?limit=100&raw_json=1",
    );
    expect(redditIdsUrl(["a1", "b2"])).toBe(
      "https://old.reddit.com/by_id/t3_a1,t3_b2.json?limit=100&raw_json=1",
    );
  });
});

describe("splitPart", () => {
  it("drops the first part's address line and finds the next offset", () => {
    const text =
      'https://old.reddit.com/r/aww/new.json\n\n{"kind": "Listing"\n\n[Characters 0-18 of 40. Use offset=18 to continue]';
    expect(splitPart(text, 0)).toEqual({ body: '{"kind": "Listing"', next: 18 });
  });

  it("keeps a title line out too", () => {
    expect(splitPart("# A page\nhttps://example.com/\n\nbody", 0)).toEqual({ body: "body" });
  });

  it("takes later parts whole, and the last part has no next", () => {
    expect(splitPart(', "data": {}}', 18)).toEqual({ body: ', "data": {}}' });
    expect(splitPart("x\n\n[Characters 18-19 of 40. Use offset=19 to continue]", 18)).toEqual({
      body: "x",
      next: 19,
    });
  });

  it("never goes backwards", () => {
    expect(splitPart("x\n\n[Characters 18-19 of 40. Use offset=5 to continue]", 18)).toEqual({ body: "x" });
  });
});

describe("parseRedditListing", () => {
  it("reads a subreddit's listing with the same fields as Arctic Shift", () => {
    const posts = parseRedditListing(fixture("reddit-new-selfhosted.json"));
    expect(posts?.length).toBe(25);
    const post = posts?.[0];
    expect(post?.subreddit.toLowerCase()).toBe("selfhosted");
    expect(post?.permalink).toMatch(/^https:\/\/www\.reddit\.com\/r\/selfhosted\/comments\/\w+\//);
    expect(post?.createdAt).toBeGreaterThan(Date.parse("2026-12-01"));
    expect(posts?.every((p) => typeof p.nsfw === "boolean")).toBe(true);
    expect(posts?.some((p) => p.kind === "text" && (p.text?.length ?? 0) > 0)).toBe(true);
  });

  it("reads a multireddit listing across its subreddits", () => {
    const posts = parseRedditListing(fixture("reddit-new-multi.json"));
    expect(posts?.length).toBe(40);
    expect(new Set(posts?.map((p) => p.subreddit.toLowerCase())).size).toBeGreaterThan(1);
    expect(new Set(posts?.map((p) => p.kind)).size).toBeGreaterThan(2);
  });

  it("is undefined for anything that isn't a listing, and empty for a listing of subreddits", () => {
    expect(parseRedditListing({ error: 403 })).toBeUndefined();
    expect(parseRedditListing(null)).toBeUndefined();
    expect(parseRedditListing({ kind: "Listing", data: { children: [{ kind: "t5", data: {} }] } })).toEqual(
      [],
    );
  });
});

describe("galleries", () => {
  it("point at each original under its real extension, with the 1080 px copy as fallback", () => {
    // Uploaded as .jpeg: i.redd.it/<id>.jpg answers 404 for it (checked 2026-12-04).
    const [post] = parseRedditListing(fixture("reddit-byid-gallery-jpeg.json")) ?? [];
    expect(post?.kind).toBe("gallery");
    expect(post?.gallery?.map((g) => g.url)).toEqual([
      "https://i.redd.it/v77st5a23k5i1.jpeg",
      "https://i.redd.it/kwj4l6a23k5i1.jpeg",
    ]);
    expect(post?.gallery?.every((g) => g.preview?.startsWith("https://preview.redd.it/"))).toBe(true);
  });

  it("reads unescaped JSON: no HTML entities left in titles or links", () => {
    const posts = parseRedditListing(fixture("reddit-new-multi.json")) ?? [];
    const links = posts.flatMap((p) => [
      p.url,
      p.thumbnail,
      ...(p.gallery ?? []).flatMap((g) => [g.url, g.preview]),
    ]);
    expect(links.filter((l) => l?.includes("&amp;"))).toEqual([]);
  });
});
