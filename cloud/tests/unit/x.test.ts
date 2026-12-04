import { describe, expect, it } from "vitest";
import { parseFx, xStatus } from "../../src/external/x";

describe("X links", () => {
  it("recognises X, Twitter and the embed-fixer hosts", () => {
    expect(xStatus("https://x.com/somniasolaris/status/2097491761996169258?s=20")).toEqual({
      user: "somniasolaris",
      id: "2097491761996169258",
    });
    expect(xStatus("https://twitter.com/a_b/status/123456")).toEqual({ user: "a_b", id: "123456" });
    expect(xStatus("https://fixupx.com/a/status/123456")?.id).toBe("123456");
    expect(xStatus("https://x.com/somniasolaris")).toBeUndefined();
    expect(xStatus("https://example.com/a/status/123456")).toBeUndefined();
  });

  it("reads FxTwitter's text, photos and videos (highest bitrate first)", () => {
    const x = parseFx({
      tweet: {
        text: "hello",
        author: { screen_name: "a", name: "A" },
        media: {
          photos: [{ url: "https://pbs.twimg.com/media/p.jpg" }],
          videos: [
            {
              url: "https://video.twimg.com/v.mp4",
              variants: [
                { url: "https://video.twimg.com/low.mp4", bitrate: 256000, content_type: "video/mp4" },
                { url: "https://video.twimg.com/v.m3u8", content_type: "application/x-mpegURL" },
                { url: "https://video.twimg.com/high.mp4", bitrate: 2176000, content_type: "video/mp4" },
              ],
            },
          ],
        },
      },
    });
    expect(x).toEqual({
      handle: "a",
      name: "A",
      text: "hello",
      photos: ["https://pbs.twimg.com/media/p.jpg"],
      videos: [["https://video.twimg.com/high.mp4", "https://video.twimg.com/low.mp4"]],
    });
    expect(parseFx({ code: 404 })).toBeUndefined();
  });
});
