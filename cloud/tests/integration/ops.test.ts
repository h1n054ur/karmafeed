import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAvatar } from "../../src/discord/kit/rest";
import { checkGuilds } from "../../src/discord/store";
import worker from "../../src/index";
import { countRequests, digest, digestFigures, noticeInstalled } from "../../src/ops";

const OPS = "https://discord.com/api/webhooks/1/ops-token";
const opsEnv = { ...env, OPS_WEBHOOK_URL: OPS } as Env;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 7, 3, 23);

type Call = { url: string; body: any };

function stub(guild: Record<string, unknown> | number) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (url.startsWith(OPS)) return Response.json({ id: "1" });
    if (url.includes("/guilds/"))
      return typeof guild === "number"
        ? Response.json({ message: "Unknown Guild" }, { status: guild })
        : Response.json(guild);
    return Response.json({ message: "unstubbed" }, { status: 404 });
  });
  return calls;
}

const text = (body: any): string =>
  body.components[0].components
    .filter((c: { type: number }) => c.type === 10)
    .map((c: { content: string }) => c.content)
    .join("\n");

async function guild(id: string, status: "active" | "removed", installedAt: number) {
  await env.DB.prepare(
    "INSERT INTO discord_guilds (guild_id, status, created_at, installed_at) VALUES (?, ?, ?, ?)",
  )
    .bind(id, status, installedAt, installedAt)
    .run();
}

beforeEach(async () => {
  for (const t of ["discord_guilds", "feeds", "sends", "seen", "audit", "poll_state", "subreddits"])
    await env.DB.prepare(`DELETE FROM ${t}`).run();
});
afterEach(() => vi.restoreAllMocks());

describe("operator notices", () => {
  it("sends nothing without OPS_WEBHOOK_URL", async () => {
    const calls = stub({ name: "Somewhere" });
    await noticeInstalled({ ...env, OPS_WEBHOOK_URL: "" } as Env, "500", false, NOW);
    await digest({ ...env, OPS_WEBHOOK_URL: "" } as Env, NOW);
    expect(calls).toEqual([]);
  });

  it("an install card names the server, its members and the new total, and pings no one", async () => {
    await guild("500", "active", NOW);
    await guild("501", "active", NOW - DAY);
    const calls = stub({ name: "Cat *Lovers*", approximate_member_count: 1234 });
    await noticeInstalled(opsEnv, "500", false, NOW);
    expect(calls[0]?.url).toContain("/guilds/500?with_counts=true");
    const card = calls.find((c) => c.url.startsWith(OPS))!;
    expect(new URL(card.url).searchParams.get("with_components")).toBe("true");
    expect(card.body.allowed_mentions).toEqual({ parse: [] });
    expect(card.body.flags).toBe(1 << 15);
    const t = text(card.body);
    expect(t).toContain("🟢 Added to Cat \\*Lovers\\*");
    expect(t).toContain("1,234 members · 2 servers now");
    expect(t).toContain("`500`");
  });

  it("the health check sends a removal card with how long it stayed and its feeds", async () => {
    await guild("600", "active", NOW - 10 * DAY);
    await env.DB.prepare("INSERT INTO subreddits (name, added_at) VALUES ('aww', 0)").run();
    await env.DB.prepare(
      "INSERT INTO feeds (guild_id, channel_id, subreddit, added_by, added_at) VALUES ('600', '7', 'aww', 'u', 0)",
    ).run();
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const calls = stub(404);
    await checkGuilds(opsEnv);
    vi.useRealTimers();
    const card = calls.find((c) => c.url.startsWith(OPS))!;
    const t = text(card.body);
    expect(t).toContain("🔴 Removed from a server");
    expect(t).toContain("stayed 10 days · 1 feed paused · 0 servers now");
    expect(card.body.components[0].accent_color).toBe(0x7f1d1d);
  });

  it("the digest counts the last 24 hours and keeps only a week of request counters", async () => {
    await guild("700", "active", NOW - 5 * DAY);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO subreddits (name, added_at) VALUES ('aww', 0), ('pics', 0)"),
      env.DB.prepare(
        "INSERT INTO feeds (guild_id, channel_id, subreddit, added_by, added_at) VALUES ('700', '1', 'aww', 'u', 0), ('700', '1', 'pics', 'u', 0)",
      ),
      env.DB.prepare(
        "INSERT INTO seen (post_id, subreddit, first_seen_at) VALUES ('a1', 'aww', ?), ('a2', 'aww', ?), ('p1', 'pics', ?), ('old', 'pics', ?)",
      ).bind(NOW - 1000, NOW - 2000, NOW - 3000, NOW - 2 * DAY),
      env.DB.prepare(
        "INSERT INTO sends (post_id, channel_id, sent_at) VALUES ('a1', '1', ?), ('a2', '1', ?), ('a2:1', '1', ?), ('p1', '1', ?), ('old', '1', ?)",
      ).bind(NOW - 900, NOW - 1900, NOW - 1900, NOW - 2900, NOW - 2 * DAY),
      env.DB.prepare(
        "INSERT INTO audit (at, actor, action, subject) VALUES (?, 'd', 'guild.installed', '700')",
      ).bind(NOW - 1000),
      env.DB.prepare("INSERT INTO poll_state (key, value) VALUES ('requests_reddit_2026-11-20', 5)"),
    ]);
    await countRequests(env.DB, { reddit: 30, arctic: 10 }, NOW - 6 * 60 * 60 * 1000);
    await countRequests(env.DB, { reddit: 30, arctic: 0 }, NOW);

    const d = await digestFigures(env.DB, NOW);
    expect(d).toMatchObject({ servers: 1, added: 1, removed: 0, feeds: 2, subreddits: 2, found: 3, sent: 3 });
    expect(d).toMatchObject({ reddit: 60, arctic: 10 });
    expect(d.top).toEqual([
      { subreddit: "aww", sent: 2 },
      { subreddit: "pics", sent: 1 },
    ]);

    const calls = stub({});
    await digest(opsEnv, NOW);
    const t = text(calls.find((c) => c.url.startsWith(OPS))!.body);
    expect(t).toContain("📬 Daily digest");
    expect(t).toContain("**3 cards sent**");
    expect(t).toContain("**Servers** · 1 (+1 in 24 h)");
    expect(t).toContain("Reddit 60 · Arctic Shift 10 (86% Reddit)");
    expect(t).toContain("- r/aww · 2 cards");
    const left = await env.DB.prepare(
      "SELECT key FROM poll_state WHERE key LIKE 'requests_%' ORDER BY key",
    ).all();
    expect(left.results.map((r) => r.key)).not.toContain("requests_reddit_2026-11-20");
    expect(left.results).toHaveLength(3);
  });

  it("/admin/ops/webhook makes the channel's webhook through the bot and returns its URL", async () => {
    resetAvatar();
    const calls: Call[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      if (url.endsWith("/webhooks")) return Response.json({ id: "42", token: "secret-token" });
      return Response.json({ message: "unstubbed" }, { status: 404 });
    });
    const ask = async (body: unknown) => {
      const ctx = createExecutionContext();
      const r = await worker.fetch(
        new Request("https://x/admin/ops/webhook", {
          method: "POST",
          headers: { authorization: "Bearer test-admin-token" },
          body: JSON.stringify(body),
        }),
        env,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return r;
    };
    expect((await ask({ channelId: "nope" })).status).toBe(400);
    const r = await ask({ channelId: "123456789012345678" });
    expect(await r.json()).toEqual({ url: "https://discord.com/api/webhooks/42/secret-token" });
    const made = calls.find((c) => c.url.endsWith("/channels/123456789012345678/webhooks"))!;
    expect(made.body.name).toBe("Karmafeed ops");
  });
});
