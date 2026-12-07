import { Hono } from "hono";
import { BOT_PERMISSIONS, COMMANDS, installUrl } from "./discord/commands";
import { sameSecret } from "./discord/guards";
import { bot, botAvatar } from "./discord/kit/rest";
import { checkGuilds, webhookUrl } from "./discord/store";
import { deliver } from "./guild-do";
import { digest, noticeInstalled, noticeRemoved } from "./ops";
import { type PostJob, poll, resolveCrossposts } from "./poll";
import type { Post } from "./reddit/types";

/**
 * Operator tooling, behind `Authorization: Bearer <ADMIN_TOKEN>` compared in constant time (GitNotify's check). The
 * Worker holds the bot token, so it does the Discord setup nobody else needs the token for.
 */
export const admin = new Hono<{ Bindings: Env }>();

admin.use("*", async (c, next) => {
  const token = c.env.ADMIN_TOKEN;
  const given = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!token || !(await sameSecret(token, given))) return c.json({ error: "unauthorized" }, 401);
  await next();
});

/** The application as Discord knows it: what goes in wrangler.jsonc vars, and the install link. */
admin.get("/discord/application", async (c) => {
  const app = await bot(c.env, "GET", "/applications/@me");
  if (!app.ok || !app.data) return c.json({ error: "Discord refused", status: app.status }, 502);
  const d = app.data as Record<string, unknown>;
  return c.json({
    id: d.id,
    name: d.name,
    publicKey: d.verify_key,
    interactionsEndpointUrl: d.interactions_endpoint_url ?? null,
    eventWebhooksUrl: d.event_webhooks_url ?? null,
    botPublic: d.bot_public ?? null,
    installUrl: installUrl(String(d.id)),
    deployed: { applicationId: c.env.DISCORD_APPLICATION_ID, publicKey: c.env.DISCORD_PUBLIC_KEY },
  });
});

/**
 * Points the Interactions Endpoint URL and the event webhooks (APPLICATION_AUTHORIZED: which servers install
 * Karmafeed) at this Worker, sets the server install's scopes and permissions, and registers the commands. Discord checks both URLs with a signed PING, so this refuses
 * to run until the deployed public key matches the application's.
 */
admin.post("/discord/setup", async (c) => {
  const app = await bot(c.env, "GET", "/applications/@me");
  const d = (app.data ?? {}) as Record<string, unknown>;
  if (d.id !== c.env.DISCORD_APPLICATION_ID || d.verify_key !== c.env.DISCORD_PUBLIC_KEY)
    return c.json({ error: "deploy DISCORD_APPLICATION_ID and DISCORD_PUBLIC_KEY from GET first" }, 409);
  const origin = new URL(c.req.url).origin;
  const patched = await bot(c.env, "PATCH", "/applications/@me", {
    interactions_endpoint_url: `${origin}/discord/interactions`,
    event_webhooks_url: `${origin}/discord/events`,
    event_webhooks_status: 2,
    event_webhooks_types: ["APPLICATION_AUTHORIZED"],
    // Discord's own "Add App" button installs to a server with the same scopes and permissions as karmafeed.app/add.
    integration_types_config: {
      "0": {
        oauth2_install_params: { scopes: ["bot", "applications.commands"], permissions: BOT_PERMISSIONS },
      },
    },
  });
  if (!patched.ok) return c.json({ error: "Discord refused the URLs", discord: patched.data }, 502);
  const registered = await bot(c.env, "PUT", `/applications/${d.id}/commands`, COMMANDS);
  if (!registered.ok) return c.json({ error: "Discord refused the commands", discord: registered.data }, 502);
  const names = (registered.data as unknown as { name: string }[]).map((r) => r.name);
  console.log({ msg: "admin", outcome: "discord-setup", commands: names.length });
  return c.json({
    interactionsEndpointUrl: `${origin}/discord/interactions`,
    eventWebhooksUrl: `${origin}/discord/events`,
    commands: names,
  });
});

/** Runs one poll now (the cron does this every minute). */
admin.post("/poll", async (c) => c.json(await poll(c.env)));

/**
 * Sends a `[test]` post through the real delivery path into a channel that already has a feed (the test server
 * only), then reads back what Discord made of those messages (their embeds), through the webhook's own token. This
 * verifies rendering against Discord itself rather than assuming it. Nothing else in the channel is read.
 */
admin.post("/test-post", async (c) => {
  const b = await c.req.json<{ guildId?: string; channelId?: string; post?: Partial<Post> }>();
  if (!b.guildId || !b.channelId || !b.post?.kind)
    return c.json({ error: "guildId, channelId and post are required" }, 400);
  const feed = await c.env.DB.prepare("SELECT 1 FROM feeds WHERE guild_id = ? AND channel_id = ?")
    .bind(b.guildId, b.channelId)
    .first();
  if (!feed) return c.json({ error: "that channel has no feed" }, 404);
  const id = `test${Date.now().toString(36)}`;
  const post: Post = {
    id,
    subreddit: "karmafeed",
    title: `[test] ${b.post.title ?? "ignore me"}`,
    author: null,
    permalink: "https://www.reddit.com/r/karmafeed/",
    createdAt: Date.now(),
    ...b.post,
    kind: b.post.kind,
  };
  // As the poller would: a crosspost becomes its original's content.
  const [ready] = await resolveCrossposts(c.env, [post]);
  const job = { guildId: b.guildId, channelId: b.channelId, post: ready ?? post, blur: false };
  // A video waiting on Streamable comes back as 202: keep delivering it, as its server's GuildDO would (up to 3 min).
  let result = await deliver(c.env, job as PostJob, { msg: "test-post" });
  for (let i = 0; i < 18 && result.outcome === "retry" && result.status === 202; i++) {
    await new Promise((r) => setTimeout(r, 10_000));
    result = await deliver(c.env, job as PostJob, { msg: "test-post" });
  }
  const url = await webhookUrl(c.env.DB, c.env.KARMAFEED_MASTER_KEY, b.guildId, b.channelId);
  // Discord unfurls links a moment after the message lands.
  await new Promise((r) => setTimeout(r, 4000));
  const { results } = await c.env.DB.prepare(
    "SELECT post_id, message_id FROM sends WHERE post_id LIKE ? AND channel_id = ?",
  )
    .bind(`${id}%`, b.channelId)
    .all<{ post_id: string; message_id: string }>();
  const messages = [];
  for (const r of results) {
    const res = url ? await fetch(`${url}/messages/${r.message_id}`) : undefined;
    const m = res?.ok
      ? ((await res.json()) as {
          embeds?: { type?: string; provider?: { name?: string }; video?: unknown; thumbnail?: unknown }[];
          attachments?: { content_type?: string; size?: number; filename?: string }[];
        })
      : undefined;
    messages.push({
      part: r.post_id === id ? "card" : r.post_id.slice(id.length + 1),
      attachments: (m?.attachments ?? []).map((a) => ({
        type: a.content_type,
        bytes: a.size,
        name: a.filename,
      })),
      // Discord's stored message minus text: what an upload actually became (components, attachments, flags).
      raw: m ? { ...m, content: undefined, embeds: undefined } : undefined,
      embeds: (m?.embeds ?? []).map((e) => ({
        type: e.type,
        provider: e.provider?.name,
        video: !!e.video,
        thumbnail: !!e.thumbnail,
      })),
    });
  }
  return c.json({ result, messages });
});

/** Checks which servers still have the bot (the daily cron does a batch). */
admin.post("/health", async (c) => c.json(await checkGuilds(c.env, { limit: 100 })));

/**
 * Makes the operator channel's webhook through the bot and returns its URL, for the OPS_WEBHOOK_URL secret. The
 * channel is named in the request, so its id never lands in the repository.
 */
admin.post("/ops/webhook", async (c) => {
  const { channelId } = await c.req.json<{ channelId?: string }>().catch(() => ({ channelId: undefined }));
  if (!channelId || !/^\d{17,20}$/.test(channelId)) return c.json({ error: "channelId required" }, 400);
  const avatar = await botAvatar(c.env);
  const r = await bot(c.env, "POST", `/channels/${channelId}/webhooks`, {
    name: "Karmafeed ops",
    ...(avatar ? { avatar } : {}),
  });
  if (!r.ok || typeof r.data?.id !== "string" || typeof r.data?.token !== "string")
    return c.json({ error: "Discord refused the webhook", status: r.status }, 502);
  return c.json({ url: `https://discord.com/api/webhooks/${r.data.id}/${r.data.token}` });
});

/** Sends the operator cards now: a digest, and with a server id, its install and removal cards (nothing changes). */
admin.post("/ops/preview", async (c) => {
  const { guildId } = await c.req.json<{ guildId?: string }>().catch(() => ({ guildId: undefined }));
  if (!c.env.OPS_WEBHOOK_URL) return c.json({ error: "OPS_WEBHOOK_URL is not set" }, 400);
  if (guildId && /^\d{17,20}$/.test(guildId)) {
    await noticeInstalled(c.env, guildId, false);
    await noticeRemoved(c.env, guildId);
  }
  await digest(c.env);
  return c.json({ ok: true });
});
