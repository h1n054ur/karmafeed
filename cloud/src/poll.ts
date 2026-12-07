import {
  type DueBundle,
  dueBundles,
  type Feed,
  feedsFor,
  markPolled,
  markSeen,
  rates,
  rebundle,
  saveRates,
  unseen,
} from "./feeds";
import { arcticGet, arcticShiftIdsUrl, arcticShiftUrl, USER_AGENT } from "./reddit/arctic-shift";
import { crosspostOriginId, resolveCrosspost } from "./reddit/crosspost";
import { redditGet, redditIdsUrl, redditNewUrl } from "./reddit/reddit";
import { type Post, subredditKey } from "./reddit/types";
import { REDDIT_REQUESTS_PER_TICK, redditLimit, updateRate } from "./scheduling";
import { countRequests } from "./stats";

/**
 * The minute poll: overdue bundles, each read from Reddit first (one request for the whole bundle, `r/a+b+c/new`,
 * through our fetch service, see reddit/reddit.ts), up to REDDIT_REQUESTS_PER_TICK a minute. When Reddit doesn't answer, or
 * its 100 newest don't reach back to the last poll, the bundle's subreddits are read from Arctic Shift as before (one
 * request each, up to REQUESTS_PER_TICK a minute, so a free service isn't hammered). Each poll measures its
 * subreddits' rates, which re-bundling (every REBUNDLE_EVERY_MS) turns into bundles and cadence (scheduling.ts). New
 * posts go to each following server's GuildDO at once.
 */

export { USER_AGENT };
/** Older posts are never sent, even if never seen. */
export const MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;
/** Arctic Shift requests per minute tick, across bundles. */
export const REQUESTS_PER_TICK = 30;
export { REDDIT_REQUESTS_PER_TICK };
/** Most posts asked of Reddit per bundle (one page): twice the TARGET_PER_POLL cadence aims for. */
export const REDDIT_LIMIT = 100;
export const REBUNDLE_EVERY_MS = 15 * 60_000;

export type PostJob = {
  guildId: string;
  channelId: string;
  post: Post;
  blur: boolean;
  /** A video too big for the server's limit, being imported by Streamable (see guild-do.ts). */
  streamable?: { code: string; since: number };
};

/**
 * Which new posts go to which channels. Pure: a post older than MAX_AGE, or than the feed itself, is skipped; NSFW
 * goes only where the feed allows it; when the partial didn't say (nsfw unknown), media is blurred.
 */
export function plan(posts: Post[], feeds: Feed[], now: number): PostJob[] {
  const jobs: PostJob[] = [];
  for (const post of posts) {
    if (post.createdAt < now - MAX_AGE_MS) continue;
    for (const feed of feeds) {
      if (feed.subreddit !== subredditKey(post.subreddit) || post.createdAt < feed.addedAt) continue;
      if (post.nsfw === true && feed.filters.nsfw !== true) continue;
      jobs.push({ guildId: feed.guildId, channelId: feed.channelId, post, blur: post.nsfw === undefined });
    }
  }
  // Oldest first, so a channel reads in the order Reddit posted them.
  return jobs.sort((a, b) => a.post.createdAt - b.post.createdAt);
}

export type PollResult = {
  bundle?: string;
  posts: number;
  sent: number;
  bundles?: number;
  /** Requests made: one per bundle to Reddit, one per subreddit to Arctic Shift. */
  reddit?: number;
  arctic?: number;
};

export async function poll(env: Env, now = Date.now()): Promise<PollResult> {
  const last = await env.DB.prepare("SELECT value FROM poll_state WHERE key = 'rebundled_at'").first<{
    value: number;
  }>();
  if ((last?.value ?? 0) <= now - REBUNDLE_EVERY_MS) {
    const bundles = await rebundle(
      env.DB,
      now,
      !!(env.FETCH_URL && env.FETCH_ACCESS_ID && env.FETCH_ACCESS_SECRET),
    );
    await env.DB.prepare(
      "INSERT INTO poll_state (key, value) VALUES ('rebundled_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    )
      .bind(now)
      .run();
    console.log({ msg: "rebundle", bundles });
  }
  const due = await dueBundles(env.DB, now, Math.max(REQUESTS_PER_TICK, REDDIT_REQUESTS_PER_TICK));
  const total: PollResult = { posts: 0, sent: 0, bundles: 0, reddit: 0, arctic: 0 };
  for (const bundle of due) {
    const budget = {
      reddit: REDDIT_REQUESTS_PER_TICK - total.reddit!,
      arctic: REQUESTS_PER_TICK - total.arctic!,
    };
    // A bundle is polled whole or left for the next tick, so its rates are measured over one interval.
    if (budget.reddit <= 0 && bundle.subreddits.length > budget.arctic && total.bundles) break;
    const r = await pollBundle(env, bundle, now, budget);
    total.reddit! += r.reddit ?? 0;
    total.arctic! += r.arctic ?? 0;
    if (r.bundle === undefined) {
      // Neither source answered: Arctic Shift's window is closed or it failed, so the rest would fail too.
      if (budget.reddit <= 0 || !r.reddit) break;
      continue;
    }
    total.bundles! += 1;
    total.posts += r.posts;
    total.sent += r.sent;
    total.bundle ??= r.bundle;
  }
  await countRequests(env.DB, { reddit: total.reddit!, arctic: total.arctic! }, now);
  return total;
}

/**
 * One bundle's poll. Reddit first; Arctic Shift for the subreddits Reddit didn't cover. A result without `bundle`
 * means nothing answered (the bundle stays due for the next tick).
 */
async function pollBundle(
  env: Env,
  bundle: DueBundle,
  now: number,
  budget: { reddit: number; arctic: number },
): Promise<PollResult> {
  const log = { msg: "poll", bundle: bundle.id, subreddits: bundle.subreddits.length };
  const since = bundle.lastPolledAt;
  const posts: Post[] = [];
  let measured: string[] = [];
  const used = { reddit: 0, arctic: 0 };
  let source = "arctic-shift";

  if (budget.reddit > 0) {
    used.reddit = 1;
    const known = await rates(env.DB, bundle.subreddits);
    const limit = Math.min(
      REDDIT_LIMIT,
      redditLimit(
        bundle.subreddits.map((s) => known.get(s)),
        since === undefined ? undefined : now - since,
      ),
    );
    const got = await redditGet(env, redditNewUrl(bundle.subreddits, limit), now);
    if (got) {
      posts.push(...got);
      // Covered when the listing reaches back to the last poll: fewer than asked, or its oldest is no newer.
      const oldest = Math.min(...got.map((p) => p.createdAt));
      if (since === undefined || got.length < limit || oldest <= since) {
        measured = [...bundle.subreddits];
        source = "reddit";
      } else console.warn({ ...log, msg: "reddit", outcome: "short", posts: got.length });
    }
  }
  if (!measured.length && bundle.subreddits.length <= budget.arctic) {
    source = posts.length ? "reddit+arctic-shift" : "arctic-shift";
    for (const sub of bundle.subreddits) {
      used.arctic += 1;
      const got = await arcticGet(env, arcticShiftUrl(sub, since ?? now - MAX_AGE_MS, 100), now);
      if (!got) continue;
      measured.push(sub);
      posts.push(...got);
    }
  }
  if (!measured.length && !posts.length) {
    console.warn({ ...log, outcome: "unanswered" });
    return { posts: 0, sent: 0, ...used };
  }

  // A subreddit nobody answered is asked again next tick from the same point, so the bundle stays due and its rates
  // wait for a full interval. Posts already found go out now; de-dup keeps them from repeating.
  const complete = measured.length === bundle.subreddits.length;
  // Each subreddit's rate, from what arrived since the last poll: re-bundling turns it into cadence.
  if (complete && since && now > since) {
    const previous = await rates(env.DB, measured);
    const updated = new Map<string, number>();
    for (const name of measured) {
      const found = posts.filter((p) => subredditKey(p.subreddit) === name && p.createdAt > since).length;
      updated.set(name, updateRate(previous.get(name), found, now - since));
    }
    await saveRates(env.DB, updated, now);
  }

  const fresh = await unseen(
    env.DB,
    posts.map((p) => p.id),
  );
  // Removed posts still count toward the rate above (each request returns 100 posts, removed or not), but never go out.
  let news = posts.filter((p) => fresh.has(p.id) && !p.removed && p.createdAt >= now - MAX_AGE_MS);
  news = await resolveCrossposts(env, news);
  const jobs = plan(news, await feedsFor(env.DB, bundle.subreddits), now);

  const byGuild = new Map<string, PostJob[]>();
  for (const j of jobs) byGuild.set(j.guildId, [...(byGuild.get(j.guildId) ?? []), j]);
  for (const [guildId, list] of byGuild)
    await env.GUILD_DO.get(env.GUILD_DO.idFromName(guildId)).enqueue(guildId, list);

  await markSeen(env.DB, news, now);
  if (complete) await markPolled(env.DB, bundle.id, now);
  console.log({
    ...log,
    source,
    answered: measured.length,
    cadence: bundle.cadence_s,
    posts: posts.length,
    news: news.length,
    jobs: jobs.length,
  });
  return { bundle: bundle.id, posts: news.length, sent: jobs.length, ...used };
}

/**
 * Crossposts become their original's content (one lookup for all of them, Reddit first, then Arctic Shift for any it
 * didn't return); unresolved ones stay links.
 */
export async function resolveCrossposts(env: Env, posts: Post[]): Promise<Post[]> {
  const ids = [...new Set(posts.map(crosspostOriginId).filter((id): id is string => !!id))].slice(0, 100);
  if (!ids.length) return posts;
  const originals = (await redditGet(env, redditIdsUrl(ids))) ?? [];
  const missing = ids.filter((id) => !originals.some((o) => o.id === id));
  if (missing.length) originals.push(...((await arcticGet(env, arcticShiftIdsUrl(missing))) ?? []));
  if (originals.length < ids.length)
    console.warn({ msg: "crossposts", outcome: "unresolved", wanted: ids.length, found: originals.length });
  const byId = new Map(originals.map((o) => [o.id, o]));
  return posts.map((p) => {
    const id = crosspostOriginId(p);
    return id ? resolveCrosspost(p, byId.get(id)) : p;
  });
}
