import {
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
  runDurableObjectAlarm,
  waitOnExecutionContext,
} from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAvatar } from "../../src/discord/kit/rest";
import { saveWebhook } from "../../src/discord/store";
import { addFeed, feedsIn, MAX_FEEDS_PER_SERVER } from "../../src/feeds";
import { deliver } from "../../src/guild-do";
import worker from "../../src/index";
import { MONTHLY_PAGE_BUDGET } from "../../src/pages";
import { poll, REDDIT_LIMIT, REQUESTS_PER_TICK, resolveCrossposts } from "../../src/poll";
import { parseArcticShift } from "../../src/reddit/arctic-shift";
import type { WorkJob } from "../../src/work";

// Node writes alg "Ed25519" into the JWK; workerd expects none (or "EdDSA"), so drop it.
const { alg: _alg, ...jwk } = JSON.parse(env.TEST_DISCORD_PRIVATE_JWK) as JsonWebKey;
const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["sign"]);
/** Arctic Shift's posts for r/aww, r/interestingasfuck and r/NoStupidQuestions (real responses, 2026-09-24). */
const ARCHIVE = JSON.parse(env.TEST_ARCTIC) as { subreddit: string; created_utc: number }[];
const archived = (sub: string) =>
  parseArcticShift({ data: ARCHIVE.filter((p) => p.subreddit.toLowerCase() === sub) });

const GUILD = "900000000000000001";
const CHANNEL = "900000000000000002";
const MANAGER = String(1n << 5n);

type Call = { method: string; url: string; body: unknown };
const json = (status: number, data: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });

/** Answers an Arctic Shift search like the API does: one subreddit, posts after `after`, newest first. */
function arctic(c: Call): Response | undefined {
  if (!c.url.startsWith("https://arctic-shift.photon-reddit.com/api/posts/search")) return undefined;
  const q = new URL(c.url).searchParams;
  const sub = q.get("subreddit")?.toLowerCase();
  const after = Number(q.get("after") ?? 0);
  const data = ARCHIVE.filter((p) => p.subreddit.toLowerCase() === sub && p.created_utc > after)
    .sort((a, b) => b.created_utc - a.created_utc)
    .slice(0, Number(q.get("limit") ?? 25));
  return json(200, { data });
}

/** The fetch service's address and credentials, which turn the Reddit path on (tests without them use Arctic Shift only). */
const FETCH_ENDPOINT = "https://fetch.example/rpc";
const REDDIT: Partial<Env> = {
  FETCH_URL: FETCH_ENDPOINT,
  FETCH_ACCESS_ID: "test-access-id",
  FETCH_ACCESS_SECRET: "test-access-secret",
};

/**
 * The fetch service answering as it does: an old.reddit.com listing as text, in parts of `part` characters,
 * the first part headed by the address and a blank line, each but the last ending in the offset to ask for next.
 * `page` gives the JSON for an address (by default the archive's posts of `r/a+b/new.json`, newest first), or a
 * string to answer as the tool's error.
 */
function service(
  c: Call,
  { part = 40_000, page }: { part?: number; page?: (url: string) => unknown } = {},
): Response | undefined {
  if (c.url !== FETCH_ENDPOINT) return undefined;
  const { id, params } = c.body as { id: number; params: { arguments: { url: string; offset?: number } } };
  const { url, offset = 0 } = params.arguments;
  const answer = page ? page(url) : listing(url);
  if (typeof answer === "string")
    return json(200, {
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: answer }], isError: true },
    });
  const text = JSON.stringify(answer);
  const end = Math.min(text.length, offset + part);
  const body =
    (offset === 0 ? `${url}\n\n` : "") +
    text.slice(offset, end) +
    (end < text.length
      ? `\n\n[Characters ${offset}-${end} of ${text.length}. Use offset=${end} to continue]`
      : "");
  return json(200, { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: body }] } });
}

/** The archive's posts of an old.reddit.com `/r/a+b/new.json?limit=n`, as Reddit's Listing. */
function listing(url: string) {
  const u = new URL(url);
  const subs = (/^\/r\/([^/]+)\/new\.json$/.exec(u.pathname)?.[1] ?? "").toLowerCase().split("+");
  const children = ARCHIVE.filter((p) => subs.includes(p.subreddit.toLowerCase()))
    .sort((a, b) => b.created_utc - a.created_utc)
    .slice(0, Number(u.searchParams.get("limit") ?? 25))
    .map((data) => ({ kind: "t3", data }));
  return { kind: "Listing", data: { after: null, dist: children.length, children } };
}

/** Stubs every outbound fetch (Arctic Shift, Discord, media): records calls, answers with `respond`. */
function stub(respond: (c: Call) => Response | undefined) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    let body: unknown;
    if (typeof init?.body === "string") body = JSON.parse(init.body);
    // A streamed upload (multipart): keep it as text.
    else if (init?.body instanceof ReadableStream) body = await new Response(init.body).text();
    // Page images (FormData): the payload and each file's name, type and size.
    else if (init?.body instanceof FormData)
      body = [...init.body.entries()].map(([k, v]) =>
        typeof v === "string"
          ? { k, v: JSON.parse(v) }
          : { k, name: (v as File).name, type: v.type, size: v.size },
      );
    const call = { method: init?.method ?? "GET", url, body };
    calls.push(call);
    return respond(call) ?? json(404, { message: "unstubbed" });
  });
  return calls;
}

function fakeQueue() {
  const sent: WorkJob[] = [];
  const queue = {
    send: async (job: WorkJob) => void sent.push(job),
    sendBatch: async () => {},
  } as unknown as Queue;
  return { queue, sent };
}

async function call(path: string, init: RequestInit = {}, bindings: Partial<Env> = {}) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`https://karmafeed.test${path}`, init) as never,
    { ...env, ...bindings },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

async function interaction(payload: unknown, bindings: Partial<Env> = {}, tamper = false) {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await crypto.subtle.sign("Ed25519", privateKey, new TextEncoder().encode(ts + body));
  return call(
    "/discord/interactions",
    {
      method: "POST",
      headers: { "x-signature-ed25519": Buffer.from(sig).toString("hex"), "x-signature-timestamp": ts },
      body: tamper ? body.replace("feed", "fees") : body,
    },
    bindings,
  );
}

const feedCommand = (
  sub: string,
  options: { name: string; type: number; value: unknown }[] = [],
  permissions = MANAGER,
) => ({
  id: "i1",
  type: 2,
  token: "tok",
  guild_id: GUILD,
  channel_id: CHANNEL,
  member: { permissions, user: { id: "u1" } },
  data: { name: "feed", options: [{ name: sub, type: 1, options }] },
});

async function runWork(job: WorkJob) {
  const batch = createMessageBatch<WorkJob>("karmafeed-work", [
    { id: "m1", timestamp: new Date(), attempts: 1, body: job },
  ]);
  const ctx = createExecutionContext();
  await worker.queue(batch, env, ctx);
  return getQueueResult(batch, ctx);
}

// D1 persists across the tests in a file: each test starts from empty tables.
beforeEach(async () => {
  resetAvatar();
  await env.DB.batch(
    [
      "feeds",
      "subreddits",
      "bundles",
      "seen",
      "sends",
      "poll_state",
      "discord_webhooks",
      "discord_guilds",
      "audit",
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});
afterEach(() => vi.restoreAllMocks());

describe("GET /", () => {
  it("says who it is", async () => {
    expect(await (await call("/")).json()).toEqual({ service: "karmafeed", ok: true });
  });
});

describe("POST /discord/interactions", () => {
  it("answers a signed PING, refuses a bad signature", async () => {
    expect(await (await interaction({ id: "1", type: 1 })).json()).toEqual({ type: 1 });
    expect((await interaction(feedCommand("list"), {}, true)).status).toBe(401);
  });

  it("is unavailable until the public key is deployed", async () => {
    expect(
      (await call("/discord/interactions", { method: "POST", body: "{}" }, { DISCORD_PUBLIC_KEY: "" }))
        .status,
    ).toBe(503);
  });

  it("needs Manage Server (or Administrator) to change feeds; anyone may list", async () => {
    const refused = (await (await interaction(feedCommand("add", [], "0"))).json()) as { data: unknown };
    expect(JSON.stringify(refused.data)).toContain("Manage Server");
    const admin = fakeQueue();
    const ok = (await (
      await interaction(
        feedCommand("add", [{ name: "subreddits", type: 3, value: "r/Aww" }], String(1n << 3n)),
        {
          WORK: admin.queue,
        },
      )
    ).json()) as { type: number };
    expect(ok.type).toBe(5);
    const listed = (await (await interaction(feedCommand("list", [], "0"))).json()) as {
      type: number;
      data: { flags: number };
    };
    expect(listed.type).toBe(4);
    expect(listed.data.flags).toBe((1 << 15) | (1 << 6));
  });

  it("defers /feed add to a work job for this channel, with the name normalised", async () => {
    const q = fakeQueue();
    const res = (await (
      await interaction(
        feedCommand("add", [
          { name: "subreddits", type: 3, value: "https://reddit.com/r/Aww/, pics +memes not!valid" },
        ]),
        {
          WORK: q.queue,
        },
      )
    ).json()) as { type: number; data: { flags: number } };
    expect(res).toEqual({ type: 5, data: { flags: 64 } });
    expect(q.sent).toEqual([
      {
        type: "feed-add",
        token: "tok",
        guildId: GUILD,
        userId: "u1",
        channelId: CHANNEL,
        subreddits: ["aww", "pics", "memes"],
        rejected: ["not!valid"],
      },
    ]);
  });

  it("refuses a name that can't be a subreddit, and NSFW outside an age-restricted channel", async () => {
    const bad = await interaction(
      feedCommand("add", [{ name: "subreddits", type: 3, value: "not!a sub! ??" }]),
    );
    expect(JSON.stringify(await bad.json())).toContain("aren't subreddit names");
    const nsfw = await interaction(
      feedCommand("settings", [
        { name: "subreddit", type: 3, value: "aww" },
        { name: "nsfw", type: 5, value: true },
      ]),
    );
    expect(JSON.stringify(await nsfw.json())).toContain("age-restricted");
  });
});

describe("/feed add (work job)", () => {
  const posts = (sub: string, n: number) =>
    json(200, {
      data: Array.from({ length: n }, (_, i) => ({
        id: `${sub}${i}`,
        subreddit: sub,
        title: "t",
        created_utc: 1,
        permalink: `/r/${sub}/comments/${sub}${i}/t/`,
      })),
    });
  const archive = (counts: Record<string, number>) => (c: Call) => {
    const sub = new URL(c.url).searchParams.get("subreddit");
    return c.url.includes("arctic-shift") && sub ? posts(sub, counts[sub] ?? 0) : undefined;
  };
  const discordSetup = (c: Call) => {
    if (c.url.endsWith("/users/@me")) return json(200, { id: "bot1", avatar: null });
    if (c.url.endsWith("/applications/@me")) return json(200, { id: "app1", icon: null });
    if (c.method === "POST" && c.url.endsWith(`/channels/${CHANNEL}/webhooks`))
      return json(200, { id: "wh1", token: "secret-token" });
    if (c.method === "PATCH" && c.url.includes("/messages/@original")) return json(200, {});
    return undefined;
  };
  const job = (subreddits: string[], rejected: string[] = []): WorkJob => ({
    type: "feed-add",
    token: "tok",
    guildId: GUILD,
    userId: "u1",
    channelId: CHANNEL,
    subreddits,
    rejected,
  });

  it("checks each subreddit on Arctic Shift, makes the webhook once, saves the feeds and answers once", async () => {
    const has = archive({ aww: 1, pics: 1, memez: 0 });
    const calls = stub((c) => has(c) ?? discordSetup(c));
    const result = await runWork(job(["aww", "pics", "memez"], ["not!valid"]));
    expect(result.explicitAcks).toEqual(["m1"]);
    expect(calls.filter((c) => c.url.includes("arctic-shift")).every((c) => c.url.includes("limit=1"))).toBe(
      true,
    );
    expect(calls.filter((c) => c.url.endsWith(`/channels/${CHANNEL}/webhooks`))).toHaveLength(1);
    expect(calls.find((c) => c.url.endsWith(`/channels/${CHANNEL}/webhooks`))?.body).toEqual({
      name: "Karmafeed",
    });
    expect((await feedsIn(env.DB, GUILD)).map((f) => f.subreddit)).toEqual(["aww", "pics"]);
    const stored = await env.DB.prepare("SELECT url_ciphertext FROM discord_webhooks WHERE channel_id = ?")
      .bind(CHANNEL)
      .first<{ url_ciphertext: string }>();
    expect(stored?.url_ciphertext).not.toContain("secret-token");
    const answers = calls.filter((c) => c.url.includes("/messages/@original"));
    expect(answers).toHaveLength(1);
    const text = JSON.stringify(answers[0]?.body);
    expect(text).toContain("Following r/aww, r/pics");
    expect(text).toContain("Couldn't find r/memez");
    expect(text).toContain("not!valid");
  });

  it("tells missing apart from unanswered: an error or a busy reply is never 'missing'", async () => {
    const calls = stub((c) => {
      if (c.url.includes("arctic-shift") && c.url.includes("subreddit=aww"))
        return json(200, {
          data: [
            { id: "abc", subreddit: "aww", title: "t", created_utc: 1, permalink: "/r/aww/comments/abc/t/" },
          ],
        });
      if (c.url.includes("arctic-shift") && c.url.includes("subreddit=nope")) return json(200, { data: [] });
      if (c.url.includes("arctic-shift") && c.url.includes("subreddit=busy"))
        return json(200, { data: null, error: "Timeout. Maybe slow down a bit" });
      if (c.url.includes("arctic-shift")) return new Response("", { status: 502 });
      return discordSetup(c);
    });
    await runWork(job(["aww", "nope", "down", "busy"]));
    expect((await feedsIn(env.DB, GUILD)).map((f) => f.subreddit)).toEqual(["aww"]);
    const text = JSON.stringify(calls.find((c) => c.url.includes("@original"))?.body);
    expect(text).toContain("Following r/aww");
    expect(text).toContain("Couldn't find r/nope");
    expect(text).toContain("Reddit didn't answer for r/down, r/busy");
  });

  it("says which are already followed", async () => {
    await addFeed(env.DB, { guildId: GUILD, channelId: CHANNEL, subreddit: "aww", addedBy: "u1" });
    await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
      guildId: GUILD,
      channelId: CHANNEL,
      webhookId: "wh1",
      url: "https://discord.com/api/webhooks/wh1/secret-token",
    });
    const calls = stub((c) => {
      if (c.url.includes("arctic-shift")) return posts("aww", 1);
      if (c.url.startsWith("https://discord.com/api/webhooks/wh1/secret-token"))
        return json(200, { id: "wh1", avatar: "a" });
      return discordSetup(c);
    });
    await runWork(job(["aww"]));
    expect(JSON.stringify(calls.find((c) => c.url.includes("@original"))?.body)).toContain(
      "Already following r/aww",
    );
  });

  it("stops at the per-server feed cap and says which were over it", async () => {
    for (let n = 0; n < MAX_FEEDS_PER_SERVER - 1; n++)
      await addFeed(env.DB, { guildId: GUILD, channelId: "other", subreddit: `sub${n}`, addedBy: "u1" });
    const has = archive({ aww: 1, pics: 1 });
    const calls = stub((c) => has(c) ?? discordSetup(c));
    await runWork(job(["aww", "pics"]));
    const subs = (await feedsIn(env.DB, GUILD)).map((f) => f.subreddit);
    expect(subs).toHaveLength(MAX_FEEDS_PER_SERVER);
    expect(subs).toContain("aww");
    expect(subs).not.toContain("pics");
    const text = JSON.stringify(calls.find((c) => c.url.includes("@original"))?.body);
    expect(text).toContain("Following r/aww");
    expect(text).toContain(`r/pics: this server has reached ${MAX_FEEDS_PER_SERVER} feeds`);
  });

  it("makes no webhook and saves nothing when none exist", async () => {
    const calls = stub((c) => (c.url.includes("arctic-shift") ? json(200, { data: [] }) : discordSetup(c)));
    await runWork(job(["nope"]));
    expect(calls.some((c) => c.url.endsWith("/webhooks"))).toBe(false);
    expect(JSON.stringify(calls.find((c) => c.url.includes("@original"))?.body)).toContain(
      "Couldn't find r/nope",
    );
    expect(await feedsIn(env.DB, GUILD)).toEqual([]);
  });
});

describe("/feed remove", () => {
  it("removes several at once and says which weren't followed", async () => {
    for (const sub of ["aww", "pics"])
      await addFeed(env.DB, { guildId: GUILD, channelId: CHANNEL, subreddit: sub, addedBy: "u1" });
    const res = await interaction(
      feedCommand("remove", [{ name: "subreddits", type: 3, value: "aww, pics, memes" }]),
    );
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Stopped following r/aww, r/pics");
    expect(text).toContain("doesn't follow r/memes");
    expect(await feedsIn(env.DB, GUILD)).toEqual([]);
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM subreddits").first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});

describe("poll → GuildDO → channel", () => {
  const added = Date.parse("2026-09-23T23:00:00Z");
  const now = Date.parse("2026-09-24T01:05:00Z");
  const expected = () => archived("aww").filter((p) => !p.removed && p.createdAt >= added).length;
  const seedFeed = async () => {
    await addFeed(env.DB, { guildId: GUILD, channelId: CHANNEL, subreddit: "aww", addedBy: "u1" }, added);
    await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
      guildId: GUILD,
      channelId: CHANNEL,
      webhookId: "wh1",
      url: "https://discord.com/api/webhooks/wh1/secret-token",
    });
  };

  it("posts each new post once, as r/<sub>, then never again", async () => {
    await seedFeed();
    const posted: Call[] = [];
    const cards = () =>
      posted.filter((c) => (c.body as { flags?: number } | undefined)?.flags === 1 << 15).length;
    stub((c) => {
      if (c.url.startsWith("https://discord.com/api/webhooks/wh1/secret-token")) {
        posted.push(c);
        return json(200, { id: `msg${posted.length}` });
      }
      return arctic(c);
    });
    const first = await poll(env, now);
    expect(expected()).toBeGreaterThan(3);
    expect(first.sent).toBe(expected());

    const stub_ = env.GUILD_DO.get(env.GUILD_DO.idFromName(GUILD));
    expect(await runDurableObjectAlarm(stub_)).toBe(true);
    // One card per post; a gallery over ten pictures continues in a follow-up message.
    expect(cards()).toBe(expected());
    expect(posted.length).toBeGreaterThanOrEqual(expected());
    const card = posted[0]?.body as { username: string; allowed_mentions: unknown; flags: number };
    expect(card.username).toBe("r/aww");
    expect(card.allowed_mentions).toEqual({ parse: [] });
    expect(card.flags).toBe(1 << 15);
    // Arctic Shift freezes score and comments at ingest (1 and 0): cards leave them out.
    expect(JSON.stringify(card)).not.toContain("▲");
    expect(posted.every((c) => c.url.includes("with_components=true") && c.url.includes("wait=true"))).toBe(
      true,
    );

    // Due again: Arctic Shift answers the same posts, nothing is new, nothing is posted.
    await env.DB.prepare("UPDATE bundles SET next_due_at = 0").run();
    const again = await poll(env, now + 61_000);
    expect(again.bundles).toBe(1);
    expect(again.sent).toBe(0);
  });

  it("waits out Discord's 429 in that server and resumes", async () => {
    await seedFeed();
    let limited = true;
    stub((c) => {
      if (c.url.startsWith("https://discord.com/api/webhooks/")) {
        if (limited) {
          limited = false;
          return json(429, { retry_after: 2 });
        }
        return json(200, { id: "m" });
      }
      return arctic(c);
    });
    await poll(env, now);
    const stub_ = env.GUILD_DO.get(env.GUILD_DO.idFromName(GUILD));
    await runDurableObjectAlarm(stub_);
    const sentAfterLimit = await env.DB.prepare("SELECT COUNT(*) AS n FROM sends").first<{ n: number }>();
    expect(sentAfterLimit?.n).toBe(0);
    await runDurableObjectAlarm(stub_);
    const sent = await env.DB.prepare("SELECT COUNT(*) AS n FROM sends WHERE post_id NOT LIKE '%:%'").first<{
      n: number;
    }>();
    expect(sent?.n).toBe(expected());
  });

  it("leaves the bundle due when Arctic Shift rate-limits, and asks nothing until its reset", async () => {
    await seedFeed();
    const calls = stub((c) =>
      c.url.includes("arctic-shift")
        ? json(429, { error: "rate limited" }, { "x-ratelimit-reset": "30" })
        : undefined,
    );
    expect((await poll(env, now)).bundles).toBe(0);
    const open = await env.DB.prepare("SELECT value FROM poll_state WHERE key = 'arctic_open_at'").first<{
      value: number;
    }>();
    expect(open?.value).toBe(now + 30_000);
    const asked = calls.length;
    expect((await poll(env, now + 10_000)).bundles).toBe(0);
    expect(calls).toHaveLength(asked);
    const due = await env.DB.prepare("SELECT next_due_at FROM bundles").first<{ next_due_at: number }>();
    expect(due?.next_due_at).toBeLessThanOrEqual(now);
  });

  it("asks again once when Arctic Shift says to slow down", async () => {
    await seedFeed();
    let busy = true;
    stub((c) => {
      if (c.url.startsWith("https://discord.com/api/webhooks/")) return json(200, { id: "m" });
      if (c.url.includes("arctic-shift") && busy) {
        busy = false;
        return json(422, { error: "Timeout. Maybe slow down a bit" });
      }
      return arctic(c);
    });
    expect((await poll(env, now)).sent).toBe(expected());
  });
});

describe("Reddit first, Arctic Shift as fallback", () => {
  const added = Date.parse("2026-09-23T23:00:00Z");
  const now = Date.parse("2026-09-24T01:05:00Z");
  const follow = async (...subs: string[]) => {
    for (const subreddit of subs)
      await addFeed(env.DB, { guildId: GUILD, channelId: CHANNEL, subreddit, addedBy: "u1" }, added);
  };
  const expected = (...subs: string[]) =>
    subs.flatMap((s) => archived(s)).filter((p) => !p.removed && p.createdAt >= added).length;
  const withReddit = { ...env, ...REDDIT } as Env;

  it("reads a whole bundle from Reddit in one request, its parts joined, and asks Arctic Shift nothing", async () => {
    await follow("aww", "nostupidquestions");
    const calls = stub((c) => service(c, { part: 7_000 }));
    const r = await poll(withReddit, now);
    // A first poll takes Reddit's page as it is: the bundle's 100 newest.
    const page = parseArcticShift({
      data: listing(
        `https://old.reddit.com/r/aww+nostupidquestions/new.json?limit=${REDDIT_LIMIT}&raw_json=1`,
      ).data.children.map((c) => c.data),
    });
    expect(r.sent).toBe(page.filter((p) => !p.removed && !p.nsfw && p.createdAt >= added).length);
    expect(r.sent).toBeGreaterThan(20);
    expect(r).toMatchObject({ reddit: 1, arctic: 0 });
    const asked = calls.filter((c) => c.url === FETCH_ENDPOINT);
    // One page, read in several parts: the first at offset 0, each next one where the last ended.
    expect(asked.length).toBeGreaterThan(2);
    const args = asked.map(
      (c) => (c.body as { params: { arguments: { url: string; offset: number } } }).params.arguments,
    );
    expect(new Set(args.map((a) => a.url))).toEqual(
      new Set([`https://old.reddit.com/r/aww+nostupidquestions/new.json?limit=${REDDIT_LIMIT}&raw_json=1`]),
    );
    expect(args[0]?.offset).toBe(0);
    expect(calls.some((c) => c.url.includes("arctic-shift"))).toBe(false);
    // Measured from Reddit, like from Arctic Shift.
    const measured = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM subreddits WHERE rate_measured_at IS NULL",
    ).first<{ n: number }>();
    expect(measured?.n).toBe(2);
    await env.DB.prepare("UPDATE bundles SET next_due_at = 0").run();
    await poll(withReddit, now + 61_000);
    const rated = await env.DB.prepare("SELECT COUNT(*) AS n FROM subreddits WHERE rate_measured_at = ?")
      .bind(now + 61_000)
      .first<{ n: number }>();
    expect(rated?.n).toBe(2);
  });

  it("sends the fetch service's credentials, and never without them", async () => {
    await follow("aww");
    const headers: Headers[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === FETCH_ENDPOINT) headers.push(new Headers(init?.headers));
      const call = {
        method: init?.method ?? "GET",
        url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      return service(call) ?? arctic(call) ?? json(404, {});
    });
    await poll(withReddit, now);
    expect(headers[0]?.get("cf-access-client-id")).toBe("test-access-id");
    expect(headers[0]?.get("cf-access-client-secret")).toBe("test-access-secret");
    headers.length = 0;
    await env.DB.prepare("UPDATE bundles SET next_due_at = 0").run();
    await poll(env, now + 61_000);
    expect(headers).toHaveLength(0);
  });

  it("falls back to Arctic Shift when Reddit throttles, and leaves Reddit alone until the wait is over", async () => {
    await follow("aww");
    const calls = stub(
      (c) =>
        service(c, { page: () => "could not load the page: HTTP 429" }) ??
        arctic(c) ??
        json(200, { id: "m" }),
    );
    const r = await poll(withReddit, now);
    expect(r.sent).toBe(expected("aww"));
    expect(r).toMatchObject({ reddit: 1, arctic: 1 });
    const open = await env.DB.prepare("SELECT value FROM poll_state WHERE key = 'reddit_open_at'").first<{
      value: number;
    }>();
    expect(open?.value).toBe(now + 60_000);
    await env.DB.prepare("UPDATE bundles SET next_due_at = 0").run();
    const before = calls.filter((c) => c.url === FETCH_ENDPOINT).length;
    await poll(withReddit, now + 30_000);
    expect(calls.filter((c) => c.url === FETCH_ENDPOINT)).toHaveLength(before);
  });

  it("a 403 (a private subreddit) fails that request only, with no wait for the rest", async () => {
    await follow("aww");
    stub(
      (c) =>
        service(c, { page: () => "could not load the page: HTTP 403" }) ??
        arctic(c) ??
        json(200, { id: "m" }),
    );
    expect((await poll(withReddit, now)).sent).toBe(expected("aww"));
    const open = await env.DB.prepare("SELECT value FROM poll_state WHERE key = 'reddit_open_at'").first();
    expect(open).toBeNull();
  });

  it("a page that isn't a listing (a block page) falls back the same way", async () => {
    await follow("aww");
    stub(
      (c) =>
        service(c, { page: () => ({ html: "<title>blocked</title>" }) }) ??
        arctic(c) ??
        json(200, { id: "m" }),
    );
    const r = await poll(withReddit, now);
    expect(r).toMatchObject({ reddit: 1, arctic: 1, sent: expected("aww") });
  });

  it("is short when a full page is all newer than the last poll: Arctic Shift fills the rest", async () => {
    await follow("aww");
    const lastPoll = now - 60 * 60_000;
    await env.DB.prepare("UPDATE bundles SET last_polled_at = ?, next_due_at = 0").bind(lastPoll).run();
    // A full page (as many as asked) whose oldest is still after the last poll.
    const full = () => {
      const newest = ARCHIVE.filter((p) => p.subreddit.toLowerCase() === "aww").sort(
        (a, b) => b.created_utc - a.created_utc,
      )[0]!;
      const children = Array.from({ length: REDDIT_LIMIT }, (_, i) => ({
        kind: "t3",
        data: {
          ...newest,
          id: `${(newest as unknown as { id: string }).id}x${i}`,
          created_utc: lastPoll / 1000 + 60 + i,
        },
      }));
      return { kind: "Listing", data: { children } };
    };
    const calls = stub((c) => service(c, { page: full }) ?? arctic(c) ?? json(200, { id: "m" }));
    const r = await poll(withReddit, now);
    expect(r).toMatchObject({ reddit: 1, arctic: 1 });
    expect(
      calls.some((c) => c.url.includes("arctic-shift") && c.url.includes(`after=${lastPoll / 1000}`)),
    ).toBe(true);
    const seen = await env.DB.prepare("SELECT COUNT(*) AS n FROM seen").first<{ n: number }>();
    const ids = await env.DB.prepare("SELECT COUNT(DISTINCT post_id) AS n FROM seen").first<{ n: number }>();
    expect(seen?.n).toBe(ids?.n);
  });

  it("resolves crossposts from Reddit by id, and asks Arctic Shift only for originals Reddit didn't return", async () => {
    const [xpost] = parseArcticShift(JSON.parse(env.TEST_CROSSPOST));
    const text = ARCHIVE.find((p) => p.subreddit.toLowerCase() === "nostupidquestions")!;
    const original = { ...text, id: "1yc8luh" };
    const byId = (url: string) => ({
      kind: "Listing",
      data: { children: url.includes("t3_1yc8luh") ? [{ kind: "t3", data: original }] : [] },
    });
    let calls = stub((c) => service(c, { page: byId }));
    const [resolved] = await resolveCrossposts(withReddit, [xpost!]);
    expect(resolved?.kind).toBe("text");
    expect(resolved?.crosspostFrom?.subreddit).toBe(text.subreddit);
    const asked = calls.find((c) => c.url === FETCH_ENDPOINT)?.body as {
      params: { arguments: { url: string } };
    };
    expect(asked.params.arguments.url).toBe(
      "https://old.reddit.com/by_id/t3_1yc8luh.json?limit=100&raw_json=1",
    );
    expect(calls.some((c) => c.url.includes("arctic-shift"))).toBe(false);

    vi.restoreAllMocks();
    calls = stub(
      (c) =>
        service(c, { page: () => ({ kind: "Listing", data: { children: [] } }) }) ??
        (c.url.includes("/api/posts/ids") ? json(200, { data: [original] }) : undefined),
    );
    const [fromArchive] = await resolveCrossposts(withReddit, [xpost!]);
    expect(fromArchive?.kind).toBe("text");
    expect(
      calls.some((c) => c.url === "https://arctic-shift.photon-reddit.com/api/posts/ids?ids=1yc8luh"),
    ).toBe(true);
  });

  it("leaves the bundle due and sends nothing when neither answers", async () => {
    await follow("aww");
    stub((c) =>
      c.url === FETCH_ENDPOINT ? json(502, {}) : c.url.includes("arctic-shift") ? json(500, {}) : undefined,
    );
    const r = await poll(withReddit, now);
    expect(r).toMatchObject({ bundles: 0, sent: 0 });
    const due = await env.DB.prepare("SELECT next_due_at FROM bundles").first<{ next_due_at: number }>();
    expect(due?.next_due_at).toBeLessThanOrEqual(now);
  });
});

describe("scheduling (P4)", () => {
  const follow = async (...subs: string[]) => {
    for (const subreddit of subs)
      await addFeed(env.DB, { guildId: GUILD, channelId: CHANNEL, subreddit, addedBy: "u1" }, 0);
  };
  const bundles = async () =>
    (
      await env.DB.prepare(
        `SELECT b.id, b.cadence_s, b.next_due_at, b.last_polled_at, group_concat(s.name) AS subs
         FROM bundles b JOIN subreddits s ON s.bundle_id = b.id GROUP BY b.id ORDER BY b.cadence_s`,
      ).all<{
        id: string;
        cadence_s: number;
        next_due_at: number;
        last_polled_at: number | null;
        subs: string;
      }>()
    ).results;

  it("measures each subreddit's rate from what arrived since the last poll, across a re-bundle", async () => {
    await follow("nostupidquestions", "aww", "pics");
    const since = Date.parse("2026-09-24T00:00:00Z");
    const now = Date.parse("2026-09-24T01:05:00Z");
    await env.DB.prepare("UPDATE bundles SET last_polled_at = ?, next_due_at = 0").bind(since).run();
    const calls = stub(arctic);
    // No re-bundle yet this run, so this poll re-bundles first: the last poll's time must survive it.
    // Unmeasured, each counts as busy (1500/h): three become two bundles, both measured from the same last poll.
    const r = await poll(env, now);
    expect(r.bundles).toBe(2);
    // Each subreddit is asked only for what came after the last poll.
    expect(calls.every((c) => c.url.includes(`after=${since / 1000}`))).toBe(true);
    const perHour = (sub: string) => (archived(sub).filter((p) => p.createdAt > since).length / 65) * 60;
    const { results } = await env.DB.prepare(
      "SELECT name, posts_per_hour, rate_measured_at FROM subreddits ORDER BY name",
    ).all<{ name: string; posts_per_hour: number; rate_measured_at: number }>();
    for (const row of results) {
      expect(row.posts_per_hour).toBeCloseTo(perHour(row.name));
      expect(row.rate_measured_at).toBe(now);
    }
    expect(results.find((x) => x.name === "nostupidquestions")?.posts_per_hour).toBeGreaterThan(20);
  });

  it("re-bundles by rate: busy and quiet apart, each on its own cadence, keeping when they were last polled", async () => {
    await follow("busy", "mid", "quiet1", "quiet2");
    const now = Date.parse("2026-09-24T01:05:00Z");
    const lastPolled = now - 2 * 60_000;
    const rate = (name: string, perHour: number) =>
      env.DB.prepare("UPDATE subreddits SET posts_per_hour = ?, rate_measured_at = ? WHERE name = ?")
        .bind(perHour, lastPolled, name)
        .run();
    await rate("busy", 2500);
    await rate("mid", 600);
    await rate("quiet1", 2);
    await rate("quiet2", 1);
    await env.DB.prepare("UPDATE bundles SET last_polled_at = ?, next_due_at = ?")
      .bind(lastPolled, now + 20 * 60_000)
      .run();
    stub(arctic);
    await poll(env, now);
    const b = await bundles();
    expect(b.map((x) => x.subs.split(",").sort())).toEqual([["busy"], ["mid", "quiet1", "quiet2"]]);
    expect(b[0]?.cadence_s).toBe(72);
    expect(b[1]?.cadence_s).toBeGreaterThan(250);
    // The busy bundle's new cadence made it due at once, so it was polled now; the quiet one waits out its cadence.
    expect(b[0]?.last_polled_at).toBe(now);
    expect(b[1]?.last_polled_at).toBe(lastPolled);
    expect(b[1]?.next_due_at).toBe(lastPolled + (b[1]?.cadence_s ?? 0) * 1000);
    // Re-bundling waits 15 minutes before it runs again.
    const ids = b.map((x) => x.id);
    await poll(env, now + 60_000);
    expect((await bundles()).map((x) => x.id)).toEqual(ids);
  });

  it(`asks Arctic Shift at most ${REQUESTS_PER_TICK} times a minute, leaving the rest due`, async () => {
    // Unmeasured subreddits pack two to a bundle: 16 bundles, 32 requests.
    await follow(...Array.from({ length: 32 }, (_, n) => `sub${n}`));
    const calls = stub(arctic);
    const r = await poll(env, Date.parse("2026-09-24T01:05:00Z"));
    expect(calls.length).toBeLessThanOrEqual(REQUESTS_PER_TICK);
    expect(r.bundles).toBe(15);
  });
});

describe("external links", () => {
  it("follow the card with the bare URL so Discord unfurls it, and a retry sends neither twice", async () => {
    await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
      guildId: GUILD,
      channelId: CHANNEL,
      webhookId: "wh1",
      url: "https://discord.com/api/webhooks/wh1/secret-token",
    });
    const posted: Call[] = [];
    stub((c) => {
      if (!c.url.startsWith("https://discord.com/api/webhooks/wh1/")) return undefined;
      posted.push(c);
      return json(200, { id: `m${posted.length}` });
    });
    const job = {
      guildId: GUILD,
      channelId: CHANNEL,
      blur: false,
      post: {
        id: "yt1",
        subreddit: "pakistan",
        title: "Petrol prices",
        author: "someone",
        permalink: "https://www.reddit.com/r/pakistan/comments/yt1/petrol/",
        createdAt: Date.now(),
        kind: "link" as const,
        url: "https://youtube.com/shorts/O6GpI_Tiz1E",
        thumbnail: "https://external-preview.redd.it/tiny.jpeg?width=140",
      },
    };
    expect((await deliver(env, job, {})).outcome).toBe("sent");
    expect(posted).toHaveLength(2);
    expect(posted[1]?.body).toEqual({
      content: "https://youtube.com/shorts/O6GpI_Tiz1E",
      username: "r/pakistan",
      allowed_mentions: { parse: [] },
    });
    expect(JSON.stringify(posted[0]?.body)).not.toContain("tiny.jpeg");
    await deliver(env, job, {});
    expect(posted).toHaveLength(2);
  });
});

describe("videos, inside Discord", () => {
  it("go through Streamable from their v.redd.it link, and its MP4 is uploaded when it fits", async () => {
    await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
      guildId: GUILD,
      channelId: CHANNEL,
      webhookId: "wh1",
      url: "https://discord.com/api/webhooks/wh1/secret-token",
    });
    let ready = false;
    let mobile = false;
    const calls = stub((c) => {
      if (c.url.startsWith("https://api.streamable.com/import"))
        return json(200, { shortcode: "sm1", status: 1 });
      if (c.url === "https://api.streamable.com/videos/sm1")
        return json(
          200,
          ready
            ? {
                status: 2,
                files: {
                  mp4: { url: "//cdn.streamable.test/big.mp4", size: 40 * 1024 * 1024 },
                  ...(mobile ? { "mp4-mobile": { url: "//cdn.streamable.test/sm1.mp4", size: 3000 } } : {}),
                },
              }
            : { status: 1 },
        );
      if (c.url === "https://cdn.streamable.test/sm1.mp4")
        return new Response(new Uint8Array(3000).fill(1), { headers: { "content-length": "3000" } });
      if (c.url.startsWith("https://discord.com/api/webhooks/wh1/")) return json(200, { id: "m1" });
      return undefined;
    });
    const job = {
      guildId: GUILD,
      channelId: CHANNEL,
      blur: false,
      post: {
        id: "nomp4",
        subreddit: "PublicFreakout",
        title: "A video",
        author: "someone",
        permalink: "https://www.reddit.com/r/PublicFreakout/comments/nomp4/a/",
        createdAt: Date.now(),
        kind: "video" as const,
        url: "https://v.redd.it/eb29lk5mherh1",
        nsfw: false,
      },
    };
    const env2 = { ...env, STREAMABLE_EMAIL: "e@x.test", STREAMABLE_PASSWORD: "pw" };
    expect((await deliver(env2, job, {})).status).toBe(202);
    const imported = calls.find((c) => c.url.startsWith("https://api.streamable.com/import"));
    expect(decodeURIComponent(imported?.url ?? "")).toContain("https://v.redd.it/eb29lk5mherh1");
    ready = true;
    // Ready, but the full MP4 is too big and the 360p copy isn't there yet: keep waiting.
    expect((await deliver(env2, job, {})).status).toBe(202);
    mobile = true;
    expect((await deliver(env2, job, {})).outcome).toBe("sent");
    const posts = calls.filter((c) => c.url.startsWith("https://discord.com/api/webhooks/wh1/"));
    expect(posts).toHaveLength(1);
    expect(String(posts[0]?.body)).toContain('filename="video.mp4"');
    expect(String(posts[0]?.body)).toContain("attachment://video.mp4");
  });
});

describe("long text posts as pages", () => {
  const long = (id: string) => ({
    guildId: GUILD,
    channelId: CHANNEL,
    blur: false,
    post: {
      id,
      subreddit: "pakistan",
      title: "A long post about something",
      author: "someone",
      permalink: `https://www.reddit.com/r/pakistan/comments/${id}/a/`,
      createdAt: Date.now(),
      kind: "text" as const,
      text: Array.from(
        { length: 12 },
        (_, i) => `Paragraph ${i + 1}. ${"This is a sentence that goes on for a while. ".repeat(6)}`,
      ).join("\n\n"),
      nsfw: false,
    },
  });

  it("renders PNG pages inside the Worker, uploads them with the card, once per post", async () => {
    await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
      guildId: GUILD,
      channelId: CHANNEL,
      webhookId: "wh1",
      url: "https://discord.com/api/webhooks/wh1/secret-token",
    });
    const posted: Call[] = [];
    stub((c) => {
      if (c.url.startsWith("https://discord.com/api/webhooks/wh1/")) {
        posted.push(c);
        return json(200, { id: `m${posted.length}` });
      }
      return undefined; // Google Fonts isn't needed for Latin text: Noto Sans is bundled.
    });
    const job = long(`long${Date.now()}`);
    expect((await deliver(env, job, {})).outcome).toBe("sent");
    const parts = posted[0]?.body as {
      k: string;
      v?: { components: unknown; attachments: unknown[] };
      name?: string;
      type?: string;
      size?: number;
    }[];
    const files = parts.filter((p) => p.k.startsWith("files["));
    expect(files.length).toBeGreaterThan(1);
    expect(files.every((f) => f.type === "image/png" && (f.size ?? 0) > 10_000)).toBe(true);
    const payload = parts.find((p) => p.k === "payload_json")?.v;
    expect(payload?.attachments).toHaveLength(files.length);
    expect(JSON.stringify(payload?.components)).toContain("attachment://page-1.png");
    const used = await env.DB.prepare("SELECT value FROM poll_state WHERE key LIKE 'pages_%'").first<{
      value: number;
    }>();
    expect(used?.value).toBe(files.length);

    // Another server following the same subreddit reuses the cached pages: nothing is drawn again.
    await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
      guildId: GUILD,
      channelId: "900000000000000003",
      webhookId: "wh1",
      url: "https://discord.com/api/webhooks/wh1/secret-token",
    });
    await deliver(env, { ...job, channelId: "900000000000000003" }, {});
    const again = await env.DB.prepare("SELECT value FROM poll_state WHERE key LIKE 'pages_%'").first<{
      value: number;
    }>();
    expect(again?.value).toBe(files.length);
    expect(posted).toHaveLength(2);
  });

  it("falls back to native text past the month's page budget", async () => {
    await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
      guildId: GUILD,
      channelId: CHANNEL,
      webhookId: "wh1",
      url: "https://discord.com/api/webhooks/wh1/secret-token",
    });
    const month = `pages_${new Date().toISOString().slice(0, 7)}`;
    await env.DB.prepare("INSERT INTO poll_state (key, value) VALUES (?, ?)")
      .bind(month, MONTHLY_PAGE_BUDGET)
      .run();
    const posted: Call[] = [];
    stub((c) => {
      if (!c.url.startsWith("https://discord.com/api/webhooks/wh1/")) return undefined;
      posted.push(c);
      return json(200, { id: "m" });
    });
    await deliver(env, long(`budget${Date.now()}`), {});
    expect(JSON.stringify(posted[0]?.body)).toContain("Paragraph 1.");
    expect(JSON.stringify(posted[0]?.body)).not.toContain("attachment://");
  });
});

describe("pictures go up with the card", () => {
  it("uploads a gallery's pictures, leaves out one Reddit deleted, links one too big to upload", async () => {
    await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
      guildId: GUILD,
      channelId: CHANNEL,
      webhookId: "wh1",
      url: "https://discord.com/api/webhooks/wh1/secret-token",
    });
    const posted: Call[] = [];
    stub((c) => {
      if (c.url === "https://i.redd.it/ok.jpg")
        return new Response(new Uint8Array(1000).fill(1), { headers: { "content-type": "image/jpeg" } });
      if (c.url === "https://i.redd.it/gone.jpg") return new Response("", { status: 404 });
      if (c.url === "https://i.redd.it/huge.png")
        return new Response(new Uint8Array(8).fill(1), {
          headers: { "content-type": "image/png", "content-length": String(40 * 1024 * 1024) },
        });
      if (c.url.startsWith("https://discord.com/api/webhooks/wh1/")) {
        posted.push(c);
        return json(200, { id: "m1" });
      }
      return undefined;
    });
    const job = {
      guildId: GUILD,
      channelId: CHANNEL,
      blur: false,
      post: {
        id: "gal1",
        subreddit: "aww",
        title: "Dogs",
        author: "someone",
        permalink: "https://www.reddit.com/r/aww/comments/gal1/dogs/",
        createdAt: Date.now(),
        kind: "gallery" as const,
        url: "https://www.reddit.com/gallery/gal1",
        nsfw: false,
        gallery: [
          { url: "https://i.redd.it/ok.jpg" },
          { url: "https://i.redd.it/gone.jpg" },
          { url: "https://i.redd.it/huge.png" },
        ],
      },
    };
    expect((await deliver(env, job, {})).outcome).toBe("sent");
    const parts = posted[0]?.body as { k: string; v?: { components: unknown }; name?: string }[];
    expect(parts.filter((p) => p.k.startsWith("files[")).map((p) => p.name)).toEqual(["image-1.jpg"]);
    const components = JSON.stringify(parts.find((p) => p.k === "payload_json")?.v?.components);
    expect(components).toContain("attachment://image-1.jpg");
    expect(components).toContain("https://i.redd.it/huge.png");
    expect(components).not.toContain("gone.jpg");
  });
});

describe("galleries over ten pictures", () => {
  it("continue in a second message, with captions, and a retry doesn't repeat the first", async () => {
    await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
      guildId: GUILD,
      channelId: CHANNEL,
      webhookId: "wh1",
      url: "https://discord.com/api/webhooks/wh1/secret-token",
    });
    const posted: Call[] = [];
    let failSecond = true;
    stub((c) => {
      if (c.url.startsWith("https://i.redd.it/"))
        return new Response(new Uint8Array(500).fill(1), { headers: { "content-type": "image/jpeg" } });
      if (c.url.startsWith("https://discord.com/api/webhooks/wh1/")) {
        posted.push(c);
        if (posted.length === 2 && failSecond) {
          failSecond = false;
          return json(500, {});
        }
        return json(200, { id: `m${posted.length}` });
      }
      return undefined;
    });
    const gallery = Array.from({ length: 13 }, (_, i) => ({
      url: `https://i.redd.it/p${i}.jpg`,
      ...(i === 11 ? { caption: "the twelfth" } : {}),
    }));
    const job = {
      guildId: GUILD,
      channelId: CHANNEL,
      blur: false,
      post: {
        id: "big1",
        subreddit: "pics",
        title: "Thirteen",
        author: "someone",
        permalink: "https://www.reddit.com/r/pics/comments/big1/x/",
        createdAt: Date.now(),
        kind: "gallery" as const,
        nsfw: false,
        gallery,
      },
    };
    expect((await deliver(env, job, {})).outcome).toBe("retry");
    expect((await deliver(env, job, {})).outcome).toBe("sent");
    // First message once (10 pictures), the failed second, then the second again (3 pictures).
    expect(posted).toHaveLength(3);
    const files = (c: Call) => (c.body as { k: string }[]).filter((p) => p.k.startsWith("files[")).length;
    expect(posted.map(files)).toEqual([10, 3, 3]);
    const parts = (posted[2]?.body ?? []) as { k: string; v?: unknown }[];
    const second = JSON.stringify(parts.find((p) => p.k === "payload_json")?.v);
    expect(second).toContain("Pictures 11–13 of 13");
    expect(second).toContain("the twelfth");
    expect(second).toContain("attachment://image-12.jpg");
  });
});

describe("long text that isn't drawn as pages", () => {
  it("continues across follow-up messages instead of being cut", async () => {
    await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
      guildId: GUILD,
      channelId: CHANNEL,
      webhookId: "wh1",
      url: "https://discord.com/api/webhooks/wh1/secret-token",
    });
    const posted: Call[] = [];
    stub((c) => {
      if (!c.url.startsWith("https://discord.com/api/webhooks/wh1/")) return undefined;
      posted.push(c);
      return json(200, { id: `m${posted.length}` });
    });
    const text = Array.from(
      { length: 10 },
      (_, i) => `अनुच्छेद ${i + 1}: ${"यह एक लंबा परीक्षण वाक्य है। ".repeat(40)}`,
    ).join("\n\n");
    const job = {
      guildId: GUILD,
      channelId: CHANNEL,
      blur: false,
      post: {
        id: "hindi1",
        subreddit: "india",
        title: "लंबी पोस्ट",
        author: "someone",
        permalink: "https://www.reddit.com/r/india/comments/hindi1/x/",
        createdAt: Date.now(),
        kind: "text" as const,
        text,
        nsfw: false,
      },
    };
    expect((await deliver(env, job, {})).outcome).toBe("sent");
    expect(posted.length).toBeGreaterThan(2);
    const all = posted.map((c) => JSON.stringify(c.body)).join("");
    expect(all).toContain("अनुच्छेद 1\\\\:");
    expect(all).toContain("अनुच्छेद 10\\\\:");
    expect(JSON.stringify(posted.at(-1)?.body)).toContain(`${posted.length} / ${posted.length}`);
    const sent = posted.length;
    await deliver(env, job, {});
    expect(posted.length).toBe(sent);
  });
});

describe("Streamable refusing an import", () => {
  it("logs its status (and nothing of the post), so the reason shows in the logs", async () => {
    const { streamableImport } = await import("../../src/video");
    stub((c) =>
      c.url.startsWith("https://api.streamable.com/import") ? json(429, { error: "limit" }) : undefined,
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const code = await streamableImport(
      { ...env, STREAMABLE_EMAIL: "e", STREAMABLE_PASSWORD: "p" },
      "https://v.redd.it/abc123",
    );
    expect(code).toBeUndefined();
    expect(warn).toHaveBeenCalledWith({ msg: "streamable", outcome: "import-refused", status: 429 });
  });
});

describe("/admin", () => {
  const auth = { authorization: "Bearer test-admin-token" };
  const app = { id: "100000000000000042", name: "Karmafeed", verify_key: env.DISCORD_PUBLIC_KEY };

  it("refuses without the admin token", async () => {
    expect((await call("/admin/discord/application")).status).toBe(401);
    expect(
      (await call("/admin/poll", { method: "POST", headers: { authorization: "Bearer nope" } })).status,
    ).toBe(401);
  });

  it("sets the interactions and event URLs and registers the commands", async () => {
    const calls = stub((c) =>
      c.method === "PUT" ? json(200, [{ id: "c1", name: "feed" }]) : json(200, app),
    );
    const res = await call("/admin/discord/setup", { method: "POST", headers: auth });
    expect(res.status).toBe(200);
    expect(calls[1]?.body).toEqual({
      interactions_endpoint_url: "https://karmafeed.test/discord/interactions",
      event_webhooks_url: "https://karmafeed.test/discord/events",
      event_webhooks_status: 2,
      event_webhooks_types: ["APPLICATION_AUTHORIZED"],
      integration_types_config: {
        "0": {
          oauth2_install_params: { scopes: ["bot", "applications.commands"], permissions: "536923136" },
        },
      },
    });
    expect(((await res.json()) as { commands: string[] }).commands).toEqual(["feed"]);
  });

  it("refuses setup until the deployed key matches the application", async () => {
    stub(() => json(200, { ...app, verify_key: "00".repeat(32) }));
    expect((await call("/admin/discord/setup", { method: "POST", headers: auth })).status).toBe(409);
  });
});
