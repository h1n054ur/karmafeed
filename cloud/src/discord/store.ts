// Adapted from GitNotify @ e5d8c9b by extraction (scripts/sync-kit.sh documents the kit). Functions copied unchanged except:
// names (GitNotify → Karmafeed, its master key's name) and, in health, the tables a removed server pauses and purges.

import { noticeRemoved } from "../ops";
import { open, seal } from "./kit/crypto";
import { bot, botAvatar } from "./kit/rest";
import { describeWebhook } from "./kit/send";

export async function ensureGuild(db: D1Database, guildId: string, now = Date.now()): Promise<void> {
  await db
    .prepare(
      "INSERT INTO discord_guilds (guild_id, status, created_at) VALUES (?, 'active', ?) ON CONFLICT DO NOTHING",
    )
    .bind(guildId, now)
    .run();
}

export async function saveWebhook(
  db: D1Database,
  masterKey: string | undefined,
  w: { guildId: string; channelId: string; webhookId: string; url: string },
  now = Date.now(),
): Promise<void> {
  const sealed = await seal(masterKey, w.url);
  await db
    .prepare(
      `INSERT INTO discord_webhooks (channel_id, guild_id, webhook_id, url_ciphertext, url_iv, key_version, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (channel_id) DO UPDATE SET guild_id = excluded.guild_id, webhook_id = excluded.webhook_id,
         url_ciphertext = excluded.url_ciphertext, url_iv = excluded.url_iv, key_version = excluded.key_version`,
    )
    .bind(w.channelId, w.guildId, w.webhookId, sealed.ciphertext, sealed.iv, sealed.version, now)
    .run();
}

/** The channel's webhook URL, decrypted; scoped to its server. */
export async function webhookUrl(
  db: D1Database,
  masterKey: string | undefined,
  guildId: string,
  channelId: string,
): Promise<string | undefined> {
  const row = await db
    .prepare(
      "SELECT url_ciphertext, url_iv, key_version FROM discord_webhooks WHERE channel_id = ? AND guild_id = ?",
    )
    .bind(channelId, guildId)
    .first<{ url_ciphertext: string; url_iv: string; key_version: number }>();
  if (!row) return undefined;
  return open(masterKey, { ciphertext: row.url_ciphertext, iv: row.url_iv, version: row.key_version });
}

export async function audit(
  db: D1Database,
  actor: string,
  action: string,
  subject: string,
  now = Date.now(),
) {
  await db
    .prepare("INSERT INTO audit (at, actor, action, subject) VALUES (?, ?, ?, ?)")
    .bind(now, actor, action, subject)
    .run();
}

// ── from setup.ts: bot-created, application-owned webhooks carrying the bot's picture ──

/** A working app-owned webhook for the channel: kept if Discord still knows it, created otherwise. */
export async function ensureWebhook(env: Env, guildId: string, channelId: string): Promise<void> {
  const existing = await webhookUrl(env.DB, env.KARMAFEED_MASTER_KEY, guildId, channelId);
  const alive = existing ? await describeWebhook(existing) : undefined;
  if (alive) {
    await ensureAvatar(env, alive);
    return;
  }
  const picture = await botAvatar(env);
  const r = await bot(env, "POST", `/channels/${channelId}/webhooks`, {
    name: "Karmafeed",
    ...(picture ? { avatar: picture } : {}),
  });
  if (!r.ok || typeof r.data?.id !== "string" || typeof r.data?.token !== "string")
    throw new Error(explain(r.status, r.data, "creating the webhook"));
  await saveWebhook(env.DB, env.KARMAFEED_MASTER_KEY, {
    guildId,
    channelId,
    webhookId: r.data.id,
    url: `https://discord.com/api/webhooks/${r.data.id}/${r.data.token}`,
  });
}

/** Webhooks made before they carried the bot's picture get it now. Best effort: a card without it still works. */
async function ensureAvatar(env: Env, hook: { id: string; avatar?: string }): Promise<boolean> {
  if (hook.avatar) return false;
  const picture = await botAvatar(env);
  if (!picture) return false;
  return (await bot(env, "PATCH", `/webhooks/${hook.id}`, { avatar: picture })).ok;
}

export function explain(status: number, data: Record<string, unknown> | undefined, what: string): string {
  const code = typeof data?.code === "number" ? data.code : undefined;
  if (status === 403)
    return `Discord refused ${what} (missing permission${code === 60003 ? ": the server requires 2FA for the app owner" : ""}).`;
  if (code === 30013) return "This server has reached Discord's 500-channel limit.";
  if (code === 30007) return "This channel has reached Discord's 15-webhook limit.";
  return `Discord answered ${status} while ${what}.`;
}

// ── from health.ts: servers that removed the bot ──

const DAY = 24 * 60 * 60 * 1000;

export async function checkGuilds(env: Env, opts: { limit?: number; guildId?: string } = {}) {
  const { results } = await env.DB.prepare(
    `SELECT guild_id FROM discord_guilds WHERE status = 'active' ${opts.guildId ? "AND guild_id = ?" : ""}
     ORDER BY COALESCE(checked_at, 0) LIMIT ?`,
  )
    .bind(...(opts.guildId ? [opts.guildId] : []), opts.limit ?? 40)
    .all<{ guild_id: string }>();
  const removed: string[] = [];
  let checked = 0;
  for (const { guild_id } of results) {
    let r: Awaited<ReturnType<typeof bot>>;
    try {
      r = await bot(env, "GET", `/guilds/${guild_id}`);
    } catch {
      break; // Discord asked us to slow down: the rest wait for the next run.
    }
    checked++;
    if (r.status === 404 || r.status === 403) {
      // Before markRemoved, while the server's feeds still count as its own.
      await noticeRemoved(env, guild_id);
      await markRemoved(env.DB, guild_id);
      removed.push(guild_id);
    } else if (r.ok) {
      await env.DB.prepare("UPDATE discord_guilds SET checked_at = ? WHERE guild_id = ?")
        .bind(Date.now(), guild_id)
        .run();
    }
  }
  console.log({ msg: "health", checked, removed: removed.length });
  return { checked, removed };
}

export async function markRemoved(db: D1Database, guildId: string, now = Date.now()) {
  await db.batch([
    db
      .prepare(
        "UPDATE discord_guilds SET status = 'removed', removed_at = ?, checked_at = ? WHERE guild_id = ?",
      )
      .bind(now, now, guildId),
    db.prepare("UPDATE feeds SET paused = 1 WHERE guild_id = ?").bind(guildId),
  ]);
  await audit(db, "health", "guild.removed", guildId);
}

/** Re-added (APPLICATION_AUTHORIZED): its feeds resume. */
export async function reactivate(db: D1Database, guildId: string): Promise<boolean> {
  const r = await db
    .prepare(
      "UPDATE discord_guilds SET status = 'active', removed_at = NULL WHERE guild_id = ? AND status = 'removed'",
    )
    .bind(guildId)
    .run();
  if (r.meta.changes) {
    await db.prepare("UPDATE feeds SET paused = 0 WHERE guild_id = ?").bind(guildId).run();
    await audit(db, "discord", "guild.reactivated", guildId);
  }
  return r.meta.changes > 0;
}

/** Deletes everything about servers removed for more than 30 days. */
export async function purgeRemoved(db: D1Database, now = Date.now()) {
  const { results } = await db
    .prepare("SELECT guild_id FROM discord_guilds WHERE status = 'removed' AND removed_at < ?")
    .bind(now - 30 * DAY)
    .all<{ guild_id: string }>();
  for (const { guild_id } of results) {
    await db.batch(
      ["feeds", "discord_webhooks", "discord_guilds"].map((t) =>
        db.prepare(`DELETE FROM ${t} WHERE guild_id = ?`).bind(guild_id),
      ),
    );
    await audit(db, "purge", "guild.deleted", guild_id);
  }
  return results.length;
}
