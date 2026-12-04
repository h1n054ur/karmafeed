import { subredditKey } from "./reddit/types";
import { BUNDLE_SIZE, MIN_CADENCE_S, planBundles } from "./scheduling";

/**
 * Feeds (a subreddit followed in a channel), the subreddits they need, and the polling bundles those sit in. Each
 * subreddit is stored once however many channels follow it; a bundle is up to BUNDLE_SIZE subreddits fetched in one
 * RSS request.
 */

/** A new subreddit's bundle is polled every two minutes until the next re-bundle measures it. */
const DEFAULT_CADENCE_S = 2 * MIN_CADENCE_S;

export type Filters = { nsfw?: boolean };
export type Feed = {
  guildId: string;
  channelId: string;
  subreddit: string;
  filters: Filters;
  addedAt: number;
};

type FeedRow = { guild_id: string; channel_id: string; subreddit: string; filters: string; added_at: number };

const toFeed = (r: FeedRow): Feed => ({
  guildId: r.guild_id,
  channelId: r.channel_id,
  subreddit: r.subreddit,
  filters: parseFilters(r.filters),
  addedAt: r.added_at,
});

function parseFilters(json: string): Filters {
  try {
    const f = JSON.parse(json) as Record<string, unknown>;
    return typeof f.nsfw === "boolean" ? { nsfw: f.nsfw } : {};
  } catch {
    return {};
  }
}

/** Follows a subreddit in a channel; false when it already was. Puts a new subreddit into a bundle with room. */
/** Most feeds (a subreddit in a channel) one server may have, so one server can't use up the shared media budget. */
export const MAX_FEEDS_PER_SERVER = 50;

export async function addFeed(
  db: D1Database,
  f: { guildId: string; channelId: string; subreddit: string; addedBy: string; filters?: Filters },
  now = Date.now(),
): Promise<boolean> {
  const name = subredditKey(f.subreddit);
  const known = await db.prepare("SELECT 1 FROM subreddits WHERE name = ?").bind(name).first();
  if (!known) {
    const open = await db
      .prepare(
        `SELECT b.id FROM bundles b LEFT JOIN subreddits s ON s.bundle_id = b.id
         GROUP BY b.id HAVING COUNT(s.name) < ? ORDER BY COUNT(s.name) DESC LIMIT 1`,
      )
      .bind(BUNDLE_SIZE)
      .first<{ id: string }>();
    const bundleId = open?.id ?? crypto.randomUUID();
    await db.batch([
      ...(open
        ? []
        : [
            db
              .prepare("INSERT INTO bundles (id, cadence_s, next_due_at) VALUES (?, ?, ?)")
              .bind(bundleId, DEFAULT_CADENCE_S, now),
          ]),
      db
        .prepare("INSERT INTO subreddits (name, bundle_id, added_at) VALUES (?, ?, ?)")
        .bind(name, bundleId, now),
    ]);
  }
  const r = await db
    .prepare(
      `INSERT INTO feeds (guild_id, channel_id, subreddit, filters, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    )
    .bind(f.guildId, f.channelId, name, JSON.stringify(f.filters ?? {}), f.addedBy, now)
    .run();
  return r.meta.changes > 0;
}

/** Stops following; a subreddit nobody follows any more leaves its bundle, and an empty bundle goes. */
export async function removeFeed(
  db: D1Database,
  guildId: string,
  subreddit: string,
  channelId?: string,
): Promise<number> {
  const name = subredditKey(subreddit);
  const r = await db
    .prepare(
      `DELETE FROM feeds WHERE guild_id = ? AND subreddit = ? ${channelId ? "AND channel_id = ?" : ""}`,
    )
    .bind(guildId, name, ...(channelId ? [channelId] : []))
    .run();
  await db.batch([
    db
      .prepare(
        "DELETE FROM subreddits WHERE name = ? AND NOT EXISTS (SELECT 1 FROM feeds WHERE subreddit = ?)",
      )
      .bind(name, name),
    db.prepare(
      "DELETE FROM bundles WHERE NOT EXISTS (SELECT 1 FROM subreddits WHERE bundle_id = bundles.id)",
    ),
  ]);
  return r.meta.changes;
}

export async function feedsIn(db: D1Database, guildId: string): Promise<Feed[]> {
  const { results } = await db
    .prepare(
      "SELECT guild_id, channel_id, subreddit, filters, added_at FROM feeds WHERE guild_id = ? ORDER BY subreddit",
    )
    .bind(guildId)
    .all<FeedRow>();
  return results.map(toFeed);
}

/** Active feeds (not paused) for some subreddits. */
export async function feedsFor(db: D1Database, subreddits: string[]): Promise<Feed[]> {
  if (!subreddits.length) return [];
  const keys = [...new Set(subreddits.map(subredditKey))];
  const { results } = await db
    .prepare(
      `SELECT guild_id, channel_id, subreddit, filters, added_at FROM feeds
       WHERE paused = 0 AND subreddit IN (${keys.map(() => "?").join(",")})`,
    )
    .bind(...keys)
    .all<FeedRow>();
  return results.map(toFeed);
}

export async function setFilters(
  db: D1Database,
  guildId: string,
  subreddit: string,
  change: Filters,
  channelId?: string,
): Promise<number> {
  const rows = (await feedsIn(db, guildId)).filter(
    (f) => f.subreddit === subredditKey(subreddit) && (!channelId || f.channelId === channelId),
  );
  for (const f of rows)
    await db
      .prepare("UPDATE feeds SET filters = ? WHERE guild_id = ? AND channel_id = ? AND subreddit = ?")
      .bind(JSON.stringify({ ...f.filters, ...change }), f.guildId, f.channelId, f.subreddit)
      .run();
  return rows.length;
}

/** The channel's webhook is gone: stop posting there until /feed add makes a new one. */
export async function pauseChannel(db: D1Database, channelId: string): Promise<void> {
  await db.prepare("UPDATE feeds SET paused = 1 WHERE channel_id = ?").bind(channelId).run();
}

export async function unpauseChannel(db: D1Database, channelId: string): Promise<void> {
  await db.prepare("UPDATE feeds SET paused = 0 WHERE channel_id = ?").bind(channelId).run();
}

/** The most overdue bundle, if any is due. */
export type DueBundle = { id: string; subreddits: string[]; lastPolledAt?: number; cadence_s: number };

/** The most overdue bundles, up to `limit`. */
export async function dueBundles(db: D1Database, now = Date.now(), limit = 1): Promise<DueBundle[]> {
  const { results: bundles } = await db
    .prepare(
      "SELECT id, cadence_s, last_polled_at FROM bundles WHERE next_due_at <= ? ORDER BY next_due_at LIMIT ?",
    )
    .bind(now, limit)
    .all<{ id: string; cadence_s: number; last_polled_at: number | null }>();
  const out: DueBundle[] = [];
  for (const b of bundles) {
    const { results } = await db
      .prepare("SELECT name FROM subreddits WHERE bundle_id = ? ORDER BY name")
      .bind(b.id)
      .all<{ name: string }>();
    if (!results.length) continue;
    out.push({
      id: b.id,
      subreddits: results.map((r) => r.name),
      cadence_s: b.cadence_s,
      ...(b.last_polled_at ? { lastPolledAt: b.last_polled_at } : {}),
    });
  }
  return out;
}

/** Polled: next due after its cadence. */
export async function markPolled(db: D1Database, bundleId: string, now = Date.now()): Promise<void> {
  await db
    .prepare("UPDATE bundles SET last_polled_at = ?, next_due_at = ? + cadence_s * 1000 WHERE id = ?")
    .bind(now, now, bundleId)
    .run();
}

export async function rates(db: D1Database, names: string[]): Promise<Map<string, number | undefined>> {
  if (!names.length) return new Map();
  const { results } = await db
    .prepare(
      `SELECT name, posts_per_hour, rate_measured_at FROM subreddits WHERE name IN (${names.map(() => "?").join(",")})`,
    )
    .bind(...names)
    .all<{ name: string; posts_per_hour: number; rate_measured_at: number | null }>();
  return new Map(results.map((r) => [r.name, r.rate_measured_at ? r.posts_per_hour : undefined]));
}

export async function saveRates(
  db: D1Database,
  updated: Map<string, number>,
  now = Date.now(),
): Promise<void> {
  if (!updated.size) return;
  await db.batch(
    [...updated].map(([name, perHour]) =>
      db
        .prepare("UPDATE subreddits SET posts_per_hour = ?, rate_measured_at = ? WHERE name = ?")
        .bind(perHour, now, name),
    ),
  );
}

/**
 * Re-packs every followed subreddit into bundles by measured rate (scheduling.ts). A new bundle keeps its members'
 * timing: it was last polled when the earliest of their old bundles was (so the next poll measures from there), and
 * is due at the earliest of their old due times, or sooner if its new cadence says so.
 */
export async function rebundle(db: D1Database, now = Date.now(), reddit = false): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT s.name, s.posts_per_hour, s.rate_measured_at, b.next_due_at, b.last_polled_at FROM subreddits s
       LEFT JOIN bundles b ON b.id = s.bundle_id`,
    )
    .all<{
      name: string;
      posts_per_hour: number;
      rate_measured_at: number | null;
      next_due_at: number | null;
      last_polled_at: number | null;
    }>();
  if (!results.length) return 0;
  const byName = new Map(results.map((r) => [r.name, r]));
  const planned = planBundles(
    results.map((r) => ({ name: r.name, ...(r.rate_measured_at ? { perHour: r.posts_per_hour } : {}) })),
    reddit,
  );
  const statements: D1PreparedStatement[] = [db.prepare("DELETE FROM bundles")];
  for (const b of planned) {
    const id = crypto.randomUUID();
    const members = b.subreddits.map((n) => byName.get(n));
    const polled = members.map((m) => m?.last_polled_at).filter((t): t is number => !!t);
    const lastPolled = polled.length ? Math.min(...polled) : null;
    const due = Math.min(
      ...members.map((m) => m?.next_due_at ?? now),
      lastPolled === null ? now : lastPolled + b.cadence_s * 1000,
    );
    statements.push(
      db
        .prepare("INSERT INTO bundles (id, cadence_s, next_due_at, last_polled_at) VALUES (?, ?, ?, ?)")
        .bind(id, b.cadence_s, due, lastPolled),
    );
    for (const n of b.subreddits)
      statements.push(db.prepare("UPDATE subreddits SET bundle_id = ? WHERE name = ?").bind(id, n));
  }
  await db.batch(statements);
  return planned.length;
}

/** Of these post ids, the ones never seen before. */
export async function unseen(db: D1Database, ids: string[]): Promise<Set<string>> {
  const fresh = new Set(ids);
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db
      .prepare(`SELECT post_id FROM seen WHERE post_id IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk)
      .all<{ post_id: string }>();
    for (const r of results) fresh.delete(r.post_id);
  }
  return fresh;
}

export async function markSeen(
  db: D1Database,
  posts: { id: string; subreddit: string }[],
  now = Date.now(),
): Promise<void> {
  if (!posts.length) return;
  await db.batch(
    posts.map((p) =>
      db
        .prepare(
          "INSERT INTO seen (post_id, subreddit, first_seen_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
        )
        .bind(p.id, subredditKey(p.subreddit), now),
    ),
  );
}

export async function wasSent(db: D1Database, postId: string, channelId: string): Promise<boolean> {
  return !!(await db
    .prepare("SELECT 1 FROM sends WHERE post_id = ? AND channel_id = ?")
    .bind(postId, channelId)
    .first());
}

export async function recordSend(
  db: D1Database,
  postId: string,
  channelId: string,
  messageId: string | undefined,
  now = Date.now(),
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO sends (post_id, channel_id, message_id, sent_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
    )
    .bind(postId, channelId, messageId ?? null, now)
    .run();
}

/** Daily: forget seen posts and sends after 7 days, audit entries after 90. */
export async function purge(db: D1Database, now = Date.now()): Promise<void> {
  const day = 24 * 60 * 60 * 1000;
  await db.batch([
    db.prepare("DELETE FROM seen WHERE first_seen_at < ?").bind(now - 7 * day),
    db.prepare("DELETE FROM sends WHERE sent_at < ?").bind(now - 7 * day),
    db.prepare("DELETE FROM audit WHERE at < ?").bind(now - 90 * day),
  ]);
}
