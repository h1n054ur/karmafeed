import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// A throwaway Ed25519 pair: the worker checks interactions with the public half, the tests sign with the private.
const discordKeys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
  "sign",
  "verify",
])) as CryptoKeyPair;
const DISCORD_PUBLIC_KEY = Buffer.from(
  (await crypto.subtle.exportKey("raw", discordKeys.publicKey)) as ArrayBuffer,
).toString("hex");
const TEST_DISCORD_PRIVATE_JWK = JSON.stringify(await crypto.subtle.exportKey("jwk", discordKeys.privateKey));

// Two projects: pure unit tests in Node, and integration tests that run the Worker in workerd with a local,
// migrated D1.
export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["tests/unit/**/*.test.ts"], environment: "node" } },
      {
        plugins: [
          cloudflareTest(async () => ({
            wrangler: { configPath: "./wrangler.jsonc" },
            main: "./src/index.ts",
            miniflare: {
              bindings: {
                TEST_MIGRATIONS: await readD1Migrations("./migrations"),
                DISCORD_APPLICATION_ID: "100000000000000042",
                DISCORD_PUBLIC_KEY,
                KARMAFEED_MASTER_KEY: `v1:${Buffer.alloc(32, 7).toString("base64")}`,
                ADMIN_TOKEN: "test-admin-token",
                DISCORD_BOT_TOKEN: "test-bot-token",
                TEST_DISCORD_PRIVATE_JWK,
                // workerd can't read the repository: fixtures travel as bindings.
                TEST_CROSSPOST: readFileSync("tests/fixtures/reddit/arctic-crosspost-youtube.json", "utf8"),
                TEST_ARCTIC: JSON.stringify(
                  ["aww", "interestingasfuck", "NoStupidQuestions"].flatMap(
                    (s) => JSON.parse(readFileSync(`tests/fixtures/reddit/arctic-${s}.json`, "utf8")).data,
                  ),
                ),
              },
            },
          })),
        ],
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          setupFiles: ["./tests/integration/setup.ts"],
        },
      },
    ],
  },
});
