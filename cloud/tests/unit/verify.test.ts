import { describe, expect, it } from "vitest";
import { verifyInteraction } from "../../src/discord/kit/verify";

const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
  "sign",
  "verify",
])) as CryptoKeyPair;
const publicHex = Buffer.from((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer).toString(
  "hex",
);

async function sign(timestamp: string, body: string) {
  const sig = await crypto.subtle.sign(
    "Ed25519",
    keys.privateKey,
    new TextEncoder().encode(timestamp + body),
  );
  return Buffer.from(sig).toString("hex");
}

const body = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const now = 1_790_000_000_000;
const ts = String(now / 1000);

describe("verifyInteraction", () => {
  it("accepts Discord's signature over timestamp + body", async () => {
    expect(
      await verifyInteraction(publicHex, await sign(ts, '{"type":1}'), ts, body('{"type":1}'), now),
    ).toBe(true);
  });

  it("refuses a changed body", async () => {
    expect(
      await verifyInteraction(publicHex, await sign(ts, '{"type":1}'), ts, body('{"type":2}'), now),
    ).toBe(false);
  });

  it("refuses a replay older than five minutes", async () => {
    const old = String(now / 1000 - 301);
    expect(await verifyInteraction(publicHex, await sign(old, "{}"), old, body("{}"), now)).toBe(false);
  });

  it("refuses missing or malformed headers", async () => {
    expect(await verifyInteraction(publicHex, undefined, ts, body("{}"), now)).toBe(false);
    expect(await verifyInteraction(publicHex, "zz", ts, body("{}"), now)).toBe(false);
    expect(await verifyInteraction(publicHex, await sign(ts, "{}"), "soon", body("{}"), now)).toBe(false);
  });
});
