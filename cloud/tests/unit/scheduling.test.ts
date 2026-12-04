import { describe, expect, it } from "vitest";
import {
  BUNDLE_SIZE,
  cadenceFor,
  MAX_CADENCE_S,
  MIN_CADENCE_S,
  planBundles,
  REDDIT_REQUESTS_PER_TICK,
  redditLimit,
  UNMEASURED_PER_HOUR,
  updateRate,
} from "../../src/scheduling";

const HOUR = 3_600_000;

describe("updateRate", () => {
  it("takes the first observation as it is", () => {
    expect(updateRate(undefined, 10, HOUR / 2)).toBe(20);
  });

  it("moves 30% of the way towards each new observation", () => {
    expect(updateRate(100, 200, HOUR)).toBeCloseTo(130);
    expect(updateRate(100, 0, HOUR)).toBeCloseTo(70);
  });

  it("keeps the old rate when no time has passed", () => {
    expect(updateRate(42, 5, 0)).toBe(42);
    expect(updateRate(undefined, 5, 0)).toBe(0);
  });
});

describe("cadenceFor", () => {
  it("aims for about 50 new posts a poll", () => {
    expect(cadenceFor(600)).toBe(300);
    expect(cadenceFor(1200)).toBe(150);
  });

  it("is never faster than a minute nor slower than half an hour", () => {
    expect(cadenceFor(1_000_000)).toBe(MIN_CADENCE_S);
    expect(cadenceFor(1)).toBe(MAX_CADENCE_S);
    expect(cadenceFor(0)).toBe(MAX_CADENCE_S);
  });
});

describe("planBundles with Reddit", () => {
  const subs = (n: number, perHour?: number) =>
    Array.from({ length: n }, (_, i) => ({ name: `s${i}`, ...(perHour === undefined ? {} : { perHour }) }));

  it("polls every bundle every minute while they all fit Reddit's per-minute budget", () => {
    const plan = planBundles(subs(3, 0.3), true);
    expect(plan.map((b) => b.cadence_s)).toEqual([MIN_CADENCE_S]);
    expect(planBundles(subs(3, 0.3)).map((b) => b.cadence_s)).toEqual([MAX_CADENCE_S]);
  });

  it("goes back to the rate-based cadence past the budget", () => {
    // 20 to a bundle, so 420 quiet subreddits make 21 bundles.
    const plan = planBundles(subs(420, 1), true);
    expect(plan.length).toBeGreaterThan(REDDIT_REQUESTS_PER_TICK);
    expect(plan.every((b) => b.cadence_s === MAX_CADENCE_S)).toBe(true);
  });
});

describe("planBundles", () => {
  it("puts subreddits of similar rate together, busiest first, each bundle within a minute's worth", () => {
    const plan = planBundles([
      { name: "quiet1", perHour: 2 },
      { name: "busy", perHour: 2500 },
      { name: "quiet2", perHour: 1 },
      { name: "mid", perHour: 600 },
    ]);
    expect(plan.map((b) => b.subreddits)).toEqual([["busy"], ["mid", "quiet1", "quiet2"]]);
    expect(plan[0]?.cadence_s).toBe(72);
    expect(plan[1]?.cadence_s).toBeGreaterThan(plan[0]?.cadence_s ?? 0);
  });

  it("never puts more than 20 in a bundle", () => {
    const subs = Array.from({ length: 45 }, (_, i) => ({
      name: `s${String(i).padStart(2, "0")}`,
      perHour: 1,
    }));
    const plan = planBundles(subs);
    expect(plan.map((b) => b.subreddits.length)).toEqual([BUNDLE_SIZE, BUNDLE_SIZE, 5]);
    expect(plan.flatMap((b) => b.subreddits).sort()).toEqual(subs.map((s) => s.name));
  });

  it("treats an unmeasured subreddit as busy, so it's polled often until measured", () => {
    const plan = planBundles([{ name: "new" }, { name: "quiet", perHour: 1 }]);
    expect(plan[0]).toMatchObject({ subreddits: ["new", "quiet"], perHour: UNMEASURED_PER_HOUR + 1 });
    expect(plan[0]?.cadence_s).toBe(cadenceFor(UNMEASURED_PER_HOUR + 1));
  });

  it("gives a subreddit busier than a minute's worth its own bundle at the fastest cadence", () => {
    const plan = planBundles([
      { name: "huge", perHour: 9000 },
      { name: "small", perHour: 5 },
    ]);
    expect(plan.map((b) => b.subreddits)).toEqual([["huge"], ["small"]]);
    expect(plan[0]?.cadence_s).toBe(MIN_CADENCE_S);
  });

  it("plans nothing for no subreddits", () => {
    expect(planBundles([])).toEqual([]);
  });
});

describe("redditLimit", () => {
  it("asks for what the rate says arrived, half again plus ten, between 10 and 100", () => {
    // 60 posts an hour over 10 minutes: 10 expected, 25 asked.
    expect(redditLimit([40, 20], 10 * 60_000)).toBe(25);
    expect(redditLimit([0.5], 5 * 60_000)).toBe(11);
    expect(redditLimit([0], 60_000)).toBe(10);
    expect(redditLimit([3000], 10 * 60_000)).toBe(100);
  });

  it("asks for a full page on a first poll or with an unmeasured subreddit", () => {
    expect(redditLimit([5], undefined)).toBe(100);
    expect(redditLimit([5, undefined], 5 * 60_000)).toBe(100);
  });
});
