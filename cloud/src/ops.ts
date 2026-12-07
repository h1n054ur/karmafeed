// Notices for the operator: a card when a server adds or removes Karmafeed, and a daily digest of usage. They go to
// one private channel through the webhook in OPS_WEBHOOK_URL; with it unset nothing is sent.

import { type Card, colours, md, message } from "./discord/kit/message";
import { bot } from "./discord/kit/rest";
import { postWebhook } from "./discord/kit/send";
import { MONTHLY_PAGE_BUDGET } from "./pages";

export { countRequests } from "./stats";

const DAY = 24 * 60 * 60 * 1000;
const SITE = "https://karmafeed.app";

const num = (n: number) => n.toLocaleString("en-US");
const stamp = (now: number) => `<t:${Math.floor(now / 1000)}:f>`;

async function post(env: Env, kind: string, card: Card): Promise<boolean> {
  if (!env.OPS_WEBHOOK_URL) return false;
  try {
    const { result } = await postWebhook(env.OPS_WEBHOOK_URL, message(card));
    console.log({ msg: "ops", kind, outcome: result.outcome, status: result.status });
    return result.outcome === "sent";
  } catch (e) {
    console.error({ msg: "ops", kind, outcome: "error", error: String(e) });
    return false;
  }
}

async function activeServers(db: D1Database): Promise<number> {
  const r = await db
    .prepare("SELECT COUNT(*) AS n FROM discord_guilds WHERE status = 'active'")
    .first<{ n: number }>();
  return r?.n ?? 0;
}

export async function noticeInstalled(env: Env, guildId: string, returning: boolean, now = Date.now()) {
  if (!env.OPS_WEBHOOK_URL) return;
  let name: string | undefined;
  let members: number | undefined;
  try {
    const g = await bot(env, "GET", `/guilds/${guildId}?with_counts=true`);
    if (g.ok) {
      name = typeof g.data?.name === "string" ? g.data.name : undefined;
      members =
        typeof g.data?.approximate_member_count === "number" ? g.data.approximate_member_count : undefined;
    }
  } catch {
    // Discord asked to slow down: the card goes out without the name.
  }
  const total = await activeServers(env.DB);
  await post(env, "installed", {
    accent: colours.success,
    heading: `🟢 ${returning ? "Added again" : "Added"} to ${name ? md(name, 100) : "a server"}`,
    lines: [
      [members === undefined ? undefined : `${num(members)} members`, `${num(total)} servers now`]
        .filter(Boolean)
        .join(" · "),
      `**Server** · \`${guildId}\``,
    ],
    footer: `Karmafeed · installs · ${stamp(now)}`,
    buttons: [],
  });
}

export async function noticeRemoved(env: Env, guildId: string, now = Date.now()) {
  if (!env.OPS_WEBHOOK_URL) return;
  const row = await env.DB.prepare("SELECT installed_at, created_at FROM discord_guilds WHERE guild_id = ?")
    .bind(guildId)
    .first<{ installed_at: number | null; created_at: number }>();
  const feeds = await env.DB.prepare("SELECT COUNT(*) AS n FROM feeds WHERE guild_id = ?")
    .bind(guildId)
    .first<{ n: number }>();
  const since = row?.installed_at ?? row?.created_at;
  const days = since === undefined ? undefined : Math.max(0, Math.round((now - since) / DAY));
  // Still counted as active: markRemoved runs after this card.
  const total = Math.max(0, (await activeServers(env.DB)) - 1);
  await post(env, "removed", {
    accent: colours.failure,
    heading: "🔴 Removed from a server",
    lines: [
      [
        days === undefined ? undefined : `stayed ${days === 1 ? "1 day" : `${num(days)} days`}`,
        `${num(feeds?.n ?? 0)} ${feeds?.n === 1 ? "feed" : "feeds"} paused`,
        `${num(total)} servers now`,
      ]
        .filter(Boolean)
        .join(" · "),
      `**Server** · \`${guildId}\``,
    ],
    footer: `Karmafeed · installs · ${stamp(now)}`,
    buttons: [],
  });
}

export type Digest = {
  servers: number;
  added: number;
  removed: number;
  feeds: number;
  paused: number;
  subreddits: number;
  found: number;
  sent: number;
  reddit: number;
  arctic: number;
  pages: number;
  top: { subreddit: string; sent: number }[];
};

export async function digestFigures(db: D1Database, now = Date.now()): Promise<Digest> {
  const since = now - DAY;
  const day = new Date(since).toISOString().slice(0, 10);
  const today = new Date(now).toISOString().slice(0, 10);
  const one = async (sql: string, ...args: unknown[]) =>
    (
      await db
        .prepare(sql)
        .bind(...args)
        .first<{ n: number | null }>()
    )?.n ?? 0;
  const top = await db
    .prepare(
      `SELECT seen.subreddit AS subreddit, COUNT(*) AS sent FROM sends JOIN seen ON seen.post_id = sends.post_id
       WHERE sends.sent_at >= ? GROUP BY seen.subreddit ORDER BY sent DESC LIMIT 5`,
    )
    .bind(since)
    .all<{ subreddit: string; sent: number }>();
  const requests = (source: string) =>
    one(
      "SELECT SUM(value) AS n FROM poll_state WHERE key IN (?, ?)",
      `requests_${source}_${day}`,
      `requests_${source}_${today}`,
    );
  return {
    servers: await one("SELECT COUNT(*) AS n FROM discord_guilds WHERE status = 'active'"),
    added: await one("SELECT COUNT(*) AS n FROM audit WHERE action = 'guild.installed' AND at >= ?", since),
    removed: await one("SELECT COUNT(*) AS n FROM audit WHERE action = 'guild.removed' AND at >= ?", since),
    feeds: await one("SELECT COUNT(*) AS n FROM feeds WHERE paused = 0"),
    paused: await one("SELECT COUNT(*) AS n FROM feeds WHERE paused = 1"),
    subreddits: await one("SELECT COUNT(DISTINCT subreddit) AS n FROM feeds WHERE paused = 0"),
    found: await one("SELECT COUNT(*) AS n FROM seen WHERE first_seen_at >= ?", since),
    // Cards only: a gallery's or a long post's follow-up messages are stored as "<post>:<n>".
    sent: await one("SELECT COUNT(*) AS n FROM sends WHERE sent_at >= ? AND post_id NOT LIKE '%:%'", since),
    reddit: await requests("reddit"),
    arctic: await requests("arctic"),
    pages: await one("SELECT value AS n FROM poll_state WHERE key = ?", `pages_${today.slice(0, 7)}`),
    top: top.results,
  };
}

export function digestCard(d: Digest, now = Date.now()): Card {
  const requests = d.reddit + d.arctic;
  const share = requests ? Math.round((d.reddit / requests) * 100) : 0;
  const budget = Math.round((d.pages / MONTHLY_PAGE_BUDGET) * 100);
  const change = [d.added ? `+${num(d.added)}` : "", d.removed ? `−${num(d.removed)}` : ""]
    .filter(Boolean)
    .join(" ");
  // Amber when the sources lean on the fallback or the page budget runs short, so a glance says whether to look.
  const warn = (requests > 0 && share < 50) || budget >= 80;
  return {
    accent: warn ? colours.waiting : colours.success,
    heading: "📬 Daily digest",
    lines: [
      `**${num(d.sent)} cards sent** in the last 24 hours`,
      `**Servers** · ${num(d.servers)}${change ? ` (${change} in 24 h)` : ""}`,
      `**Feeds** · ${num(d.feeds)} across ${num(d.subreddits)} subreddits${d.paused ? ` · ${num(d.paused)} paused` : ""}`,
      `**New posts found** · ${num(d.found)}`,
      `**Requests** · Reddit ${num(d.reddit)} · Arctic Shift ${num(d.arctic)}${requests ? ` (${share}% Reddit)` : ""}`,
      `**Text pages this month** · ${num(d.pages)} of ${num(MONTHLY_PAGE_BUDGET)} (${budget}%)`,
    ],
    sections: d.top.length
      ? [
          [
            "**Busiest subreddits**",
            ...d.top.map((t) => `- r/${md(t.subreddit, 40)} · ${num(t.sent)} cards`),
          ].join("\n"),
        ]
      : [],
    footer: `Karmafeed · daily digest · ${stamp(now)}`,
    buttons: [{ label: "Open karmafeed.app", url: SITE }],
  };
}

export async function digest(env: Env, now = Date.now()) {
  if (!env.OPS_WEBHOOK_URL) return;
  await post(env, "digest", digestCard(await digestFigures(env.DB, now), now));
  // The digest reads two days of counters: a week is kept, the rest goes.
  await env.DB.prepare("DELETE FROM poll_state WHERE key LIKE 'requests_%' AND substr(key, -10) < ?")
    .bind(new Date(now - 7 * DAY).toISOString().slice(0, 10))
    .run();
}
