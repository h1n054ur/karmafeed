import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPictures } from "../../src/images";

afterEach(() => vi.restoreAllMocks());

describe("fetchPictures", () => {
  it("falls back to Reddit's preview copy when the original isn't served", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input).startsWith("https://i.redd.it/")
        ? new Response("not found", { status: 404, headers: { "content-type": "image/png" } })
        : new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } }),
    );
    const [picture] = await fetchPictures(
      [{ url: "https://i.redd.it/a.jpg", preview: "https://preview.redd.it/a.jpeg?width=1080" }],
      10_000_000,
    );
    expect(picture).toMatchObject({ name: "image-1.jpg", type: "image/jpeg" });
  });

  it("leaves a picture out when neither copy loads", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("gone", { status: 404 }));
    expect(
      await fetchPictures(
        [{ url: "https://i.redd.it/a.jpg", preview: "https://preview.redd.it/a.jpeg" }],
        1e7,
      ),
    ).toEqual([{ missing: true }]);
  });
});
