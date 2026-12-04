/**
 * Bundles and cadence from each subreddit's measured rate. Pure, so it's unit-tested.
 *
 * Each subreddit is one Arctic Shift request of up to 100 posts. Subreddits of similar rate go together, and each
 * bundle is polled often enough that a poll finds about TARGET_PER_POLL new posts, well inside a page with room for
 * bursts. A quiet bundle still comes round every MAX_CADENCE_S, so its posts are at most that late.
 */

export const BUNDLE_SIZE = 20;
export const TARGET_PER_POLL = 50;
export const MIN_CADENCE_S = 60;
export const MAX_CADENCE_S = 10 * 60;
/** Reddit requests a minute: one per bundle (reddit/reddit.ts). While every bundle fits, every bundle is polled every
 * minute, whatever its rate. */
export const REDDIT_REQUESTS_PER_TICK = 20;
/** A subreddit not measured yet is treated as fairly busy, so a new feed is polled often until its rate is known. */
export const UNMEASURED_PER_HOUR = 1500;
/** Weight of the newest observation in the moving average. */
const ALPHA = 0.3;

/** A new posts-per-hour estimate from what a poll found since the last one. */
export function updateRate(previous: number | undefined, found: number, elapsedMs: number): number {
  if (elapsedMs <= 0) return previous ?? 0;
  const observed = (found / elapsedMs) * 3_600_000;
  return previous === undefined ? observed : previous + ALPHA * (observed - previous);
}

/** Seconds between polls for a bundle whose subreddits add up to `perHour` posts. */
export function cadenceFor(perHour: number): number {
  if (perHour <= 0) return MAX_CADENCE_S;
  const seconds = Math.round((TARGET_PER_POLL / perHour) * 3600);
  return Math.min(MAX_CADENCE_S, Math.max(MIN_CADENCE_S, seconds));
}

export type Rated = { name: string; perHour?: number };
export type Planned = { subreddits: string[]; perHour: number; cadence_s: number };

/**
 * Subreddits sorted busiest first and packed greedily: a bundle takes the next subreddit while it has fewer than
 * BUNDLE_SIZE and its total stays within what a one-minute cadence can carry. Similar rates end up together, so a
 * quiet bundle is polled rarely and a busy one often. With Reddit as the source and every bundle inside its per-minute
 * budget, they are all polled every minute instead: one request a bundle costs little, and a quiet subreddit's post
 * shouldn't wait ten minutes. Arctic Shift alone keeps the rate-based cadence, one request a subreddit being dearer.
 */
export function planBundles(subreddits: Rated[], reddit = false): Planned[] {
  const perMinuteCap = TARGET_PER_POLL * 60;
  const rated = subreddits
    .map((s) => ({ name: s.name, perHour: s.perHour ?? UNMEASURED_PER_HOUR }))
    .sort((a, b) => b.perHour - a.perHour || a.name.localeCompare(b.name));
  const bundles: { subreddits: string[]; perHour: number }[] = [];
  for (const s of rated) {
    const last = bundles.at(-1);
    if (last && last.subreddits.length < BUNDLE_SIZE && last.perHour + s.perHour <= perMinuteCap) {
      last.subreddits.push(s.name);
      last.perHour += s.perHour;
    } else bundles.push({ subreddits: [s.name], perHour: s.perHour });
  }
  const everyMinute = reddit && bundles.length <= REDDIT_REQUESTS_PER_TICK;
  return bundles.map((b) => ({ ...b, cadence_s: everyMinute ? MIN_CADENCE_S : cadenceFor(b.perHour) }));
}

/**
 * How many posts to ask Reddit for in one bundle's poll: what its rate says arrived since the last poll, half again
 * plus ten for bursts, between 10 and 100 (a page costs about a part per seven posts, see reddit/reddit.ts). A short
 * page isn't lost: the poll then reads Arctic Shift too. Unmeasured subreddits count as busy.
 */
export function redditLimit(perHour: (number | undefined)[], elapsedMs: number | undefined): number {
  if (elapsedMs === undefined) return 100;
  const rate = perHour.reduce<number>((sum, r) => sum + (r ?? UNMEASURED_PER_HOUR), 0);
  const expected = (rate * elapsedMs) / 3_600_000;
  return Math.min(100, Math.max(10, Math.ceil(expected * 1.5) + 10));
}
