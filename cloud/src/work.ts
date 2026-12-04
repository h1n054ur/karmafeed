import { renderPost } from "./cards";
import { notice } from "./discord/commands";
import { bot, editOriginal, RetryLater } from "./discord/kit/rest";
import { audit, ensureGuild, ensureWebhook } from "./discord/store";
import { addFeed, feedsIn, MAX_FEEDS_PER_SERVER, unpauseChannel } from "./feeds";
import { arcticGet, arcticShiftUrl } from "./reddit/arctic-shift";
import { redditGet, redditNewUrl } from "./reddit/reddit";
import { MAX_PER_COMMAND } from "./reddit/subreddit";
import type { Post } from "./reddit/types";
import { uploadLimitForTier } from "./video";

/**
 * Queue jobs for work a slash command can't finish in Discord's 3 seconds: they edit the command's private
 * "thinking…" reply when done (GitNotify's deferred-reply pattern). A re-added server's webhooks are rebuilt here too.
 */

export type WorkJob =
  | {
      type: "feed-add";
      token: string;
      guildId: string;
      userId: string;
      channelId: string;
      subreddits: string[];
      /** What the command couldn't read as names, or past the per-command limit: reported in the same reply. */
      rejected: string[];
    }
  | { type: "feed-preview"; token: string; guildId: string; subreddit: string }
  | { type: "repair"; guildId: string; userId?: string };

// Adapted from GitNotify src/queue.ts @ e5d8c9b: unchanged.
/** 30 s, 60 s, 2 min … capped at an hour. `attempts` starts at 1. */
export function backoff(attempts: number): number {
  return Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1));
}

export async function handleWork(batch: MessageBatch<WorkJob>, env: Env): Promise<void> {
  for (const msg of batch.messages) {
    const log = { msg: msg.body.type, guild: msg.body.guildId, attempt: msg.attempts };
    try {
      if (msg.body.type === "feed-add") await feedAdd(env, msg.body);
      else if (msg.body.type === "feed-preview") await feedPreview(env, msg.body);
      else if (msg.body.type === "repair") await repair(env, msg.body.guildId);
      console.log({ ...log, outcome: "done" });
      msg.ack();
    } catch (e) {
      const delaySeconds = e instanceof RetryLater ? Math.ceil(e.after) : backoff(msg.attempts);
      console.error({ ...log, outcome: "retry", error: String(e), delaySeconds });
      msg.retry({ delaySeconds });
    }
  }
}

async function say(env: Env, token: string, text: string, heading?: string) {
  const body = notice(text, heading);
  await editOriginal(env, token, { components: body.components, allowed_mentions: body.allowed_mentions });
}

async function feedAdd(env: Env, job: Extract<WorkJob, { type: "feed-add" }>) {
  const found: string[] = [];
  const missing: string[] = [];
  const unknown: string[] = [];
  for (const sub of job.subreddits) {
    const exists = await subredditExists(env, sub);
    (exists === "yes" ? found : exists === "no" ? missing : unknown).push(sub);
  }

  if (found.length) {
    await ensureGuild(env.DB, job.guildId);
    await refreshUploadLimit(env, job.guildId);
    try {
      await ensureWebhook(env, job.guildId, job.channelId);
    } catch (e) {
      if (e instanceof RetryLater) throw e;
      return say(
        env,
        job.token,
        `${e instanceof Error ? e.message : "Discord refused."} Karmafeed needs **View Channel**, **Send Messages** and **Manage Webhooks** in <#${job.channelId}>.`,
      );
    }
    await unpauseChannel(env.DB, job.channelId);
  }
  const added: string[] = [];
  const already: string[] = [];
  const overCap: string[] = [];
  const existing = found.length ? await feedsIn(env.DB, job.guildId) : [];
  let count = existing.length;
  for (const sub of found) {
    const here = existing.some((f) => f.channelId === job.channelId && f.subreddit === sub);
    if (!here && count >= MAX_FEEDS_PER_SERVER) {
      overCap.push(sub);
      continue;
    }
    const isNew = await addFeed(env.DB, {
      guildId: job.guildId,
      channelId: job.channelId,
      subreddit: sub,
      addedBy: job.userId,
    });
    (isNew ? added : already).push(sub);
    if (isNew) count++;
    await audit(
      env.DB,
      `discord:${job.userId}`,
      isNew ? "feed.add" : "feed.add-again",
      `${job.guildId}:${job.channelId}:${sub}`,
    );
  }

  const r = (subs: string[]) => subs.map((s) => `r/${s}`).join(", ");
  const lines = [
    ...(added.length
      ? [
          `Following ${r(added)} in <#${job.channelId}>. New posts appear there within a minute or two; nothing older is posted.`,
        ]
      : []),
    ...(already.length ? [`Already following ${r(already)} there.`] : []),
    ...(missing.length
      ? [`Couldn't find ${r(missing)}: check the spelling. Private or empty subreddits can't be followed.`]
      : []),
    ...(unknown.length ? [`Reddit didn't answer for ${r(unknown)}. Try those again in a minute.`] : []),
    ...(overCap.length
      ? [
          `Skipped ${r(overCap)}: this server has reached ${MAX_FEEDS_PER_SERVER} feeds. Remove one with \`/feed remove\` to add another.`,
        ]
      : []),
    ...(job.rejected.length
      ? [
          `Skipped ${job.rejected.map((x) => `\`${x.replace(/`/g, "")}\``).join(", ")}: not subreddit names, or over ${MAX_PER_COMMAND} in one command.`,
        ]
      : []),
  ];
  await say(env, job.token, lines.join("\n"), added.length ? "Feeds added" : undefined);
}

/** A subreddit's newest posts: Reddit first, Arctic Shift when Reddit can't be read. */
async function newest(env: Env, subreddit: string, limit: number): Promise<Post[] | undefined> {
  return (
    (await redditGet(env, redditNewUrl([subreddit], limit))) ??
    (await arcticGet(env, arcticShiftUrl(subreddit, undefined, limit)))
  );
}

/**
 * Whether a subreddit exists: a real one has posts, a missing one has none (Reddit sends a name it doesn't know to its
 * subreddit search, which lists no posts). A private or empty subreddit has none either, and has nothing to post. No
 * answer means we couldn't tell, never "missing".
 */
export async function subredditExists(env: Env, subreddit: string): Promise<"yes" | "no" | "unknown"> {
  const posts = await newest(env, subreddit, 1);
  return posts === undefined ? "unknown" : posts.length > 0 ? "yes" : "no";
}

/** The subreddit's newest post as its card, privately. */
async function feedPreview(env: Env, job: Extract<WorkJob, { type: "feed-preview" }>) {
  const [post] = (await newest(env, job.subreddit, 1)) ?? [];
  if (!post) return say(env, job.token, `No recent posts found in r/${job.subreddit}.`);
  const card = renderPost(post, { blur: true });
  await editOriginal(env, job.token, {
    components: card.components,
    allowed_mentions: card.allowed_mentions,
  });
}

/** A server that removed and re-added Karmafeed lost the webhooks it made: make them again and resume its feeds. */
async function repair(env: Env, guildId: string) {
  const channels = [...new Set((await feedsIn(env.DB, guildId)).map((f) => f.channelId))];
  for (const channelId of channels) {
    await ensureWebhook(env, guildId, channelId);
    await unpauseChannel(env.DB, channelId);
  }
  await audit(env.DB, "karmafeed", "guild.repaired", guildId);
}

/** The server's upload limit follows its boost tier; read when a feed is added (a video is sized against it). */
export async function refreshUploadLimit(env: Env, guildId: string): Promise<void> {
  const g = await bot(env, "GET", `/guilds/${guildId}`);
  const tier = typeof g.data?.premium_tier === "number" ? g.data.premium_tier : undefined;
  if (!g.ok || tier === undefined) return;
  await env.DB.prepare("UPDATE discord_guilds SET upload_limit_bytes = ? WHERE guild_id = ?")
    .bind(uploadLimitForTier(tier), guildId)
    .run();
}
