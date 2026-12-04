import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseArcticShift } from "../../../src/reddit/arctic-shift";
import { crosspostOriginId, resolveCrosspost } from "../../../src/reddit/crosspost";
import type { Post } from "../../../src/reddit/types";

const xpost: Post = {
  id: "x1",
  subreddit: "pakistan",
  title: "Look at this",
  author: "sharer",
  permalink: "https://www.reddit.com/r/pakistan/comments/x1/look/",
  createdAt: 1,
  kind: "crosspost",
  url: "https://www.reddit.com/r/PakistaniTech/comments/orig1/is_regen_good/",
};
const original = (over: Partial<Post>): Post => ({
  id: "orig1",
  subreddit: "PakistaniTech",
  title: "Original title",
  author: "op",
  permalink: "https://www.reddit.com/r/PakistaniTech/comments/orig1/is_regen_good/",
  createdAt: 0,
  kind: "text",
  ...over,
});

describe("crossposts", () => {
  it("takes the original's id from Arctic Shift and resolves a shared YouTube link to a link post", () => {
    const [post] = parseArcticShift(
      JSON.parse(readFileSync("tests/fixtures/reddit/arctic-crosspost-youtube.json", "utf8")),
    );
    expect(post?.kind).toBe("crosspost");
    expect(post && crosspostOriginId(post)).toBe("1yc8luh");
    const resolved = resolveCrosspost(
      post as Post,
      original({ id: "1yc8luh", kind: "link", url: post?.url }),
    );
    expect(resolved).toMatchObject({
      kind: "link",
      url: expect.stringMatching(/^https:\/\/youtube\.com\/watch/),
    });
  });

  it("finds the original's id in the crosspost's link", () => {
    expect(crosspostOriginId(xpost)).toBe("orig1");
    expect(crosspostOriginId({ ...xpost, kind: "link" })).toBeUndefined();
  });

  it("shows the original's text under the crossposter's title, and says where it came from", () => {
    const r = resolveCrosspost(xpost, original({ text: "Is REGEN trusted?" }));
    expect(r).toMatchObject({
      id: "x1",
      title: "Look at this",
      kind: "text",
      text: "Is REGEN trusted?",
      url: undefined,
    });
    expect(r.crosspostFrom).toEqual({
      subreddit: "PakistaniTech",
      author: "op",
      permalink: original({}).permalink,
    });
  });

  it("takes the original's video and keeps NSFW if either is", () => {
    const video = { duration: 42 };
    const r = resolveCrosspost(
      xpost,
      original({ kind: "video", url: "https://v.redd.it/abc", nsfw: true, video }),
    );
    expect(r).toMatchObject({ kind: "video", url: "https://v.redd.it/abc", video, nsfw: true });
  });

  it("stays a link when the original can't be found", () => {
    expect(resolveCrosspost(xpost, undefined)).toBe(xpost);
  });
});

describe("Arctic Shift galleries", () => {
  it("reads the originals in the gallery's order from Reddit's media metadata", () => {
    const [post] = parseArcticShift({
      data: [
        {
          id: "g1",
          subreddit: "aww",
          title: "Two dogs",
          permalink: "/r/aww/comments/g1/two/",
          created_utc: 1,
          is_gallery: true,
          url: "https://www.reddit.com/gallery/g1",
          gallery_data: {
            items: [{ media_id: "bbb", caption: " First " }, { media_id: "aaa" }, { media_id: "ccc" }],
          },
          media_metadata: {
            aaa: { status: "valid", m: "image/png" },
            bbb: { status: "valid", m: "image/jpg" },
            ccc: { status: "unprocessed" },
          },
        },
      ],
    });
    expect(post?.gallery).toEqual([
      { url: "https://i.redd.it/bbb.jpg", caption: "First" },
      { url: "https://i.redd.it/aaa.png" },
    ]);
  });
});

describe("pictures inside text posts", () => {
  it("come out of the text as their originals, in order, once each", async () => {
    const { inlineImages } = await import("../../../src/reddit/inline");
    const text =
      "Why even have a sale?\n\nhttps://preview.redd.it/ly9gehw2ierh1.png?width=650&format=png&auto=webp&s=afc2\n\nand again https://preview.redd.it/some-title-v0-abc123xyz.jpeg?width=640 then https://i.redd.it/ly9gehw2ierh1.png";
    expect(inlineImages(text)).toEqual({
      text: "Why even have a sale?\n\nand again  then",
      images: ["https://i.redd.it/ly9gehw2ierh1.png", "https://i.redd.it/abc123xyz.jpeg"],
    });
    expect(inlineImages("no pictures here")).toEqual({ text: "no pictures here", images: [] });
  });
});
