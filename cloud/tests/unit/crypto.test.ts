import { describe, expect, it } from "vitest";
import { open, seal } from "../../src/discord/kit/crypto";

const key = (version: number, fill: number) => `v${version}:${Buffer.alloc(32, fill).toString("base64")}`;

describe("seal / open", () => {
  it("round-trips a webhook token", async () => {
    const sealed = await seal(key(1, 1), "webhook-token");
    expect(sealed.version).toBe(1);
    expect(sealed.ciphertext).not.toContain("webhook-token");
    expect(await open(key(1, 1), sealed)).toBe("webhook-token");
  });

  it("seals with the newest version and still opens older ones", async () => {
    const old = await seal(key(1, 1), "old");
    const both = `${key(1, 1)},${key(2, 2)}`;
    expect(await open(both, old)).toBe("old");
    expect((await seal(both, "new")).version).toBe(2);
  });

  it("refuses a missing or malformed master key", async () => {
    await expect(seal(undefined, "x")).rejects.toThrow("not set");
    await expect(seal("v1:short", "x")).rejects.toThrow();
  });
});
