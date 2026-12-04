import { parsePosts } from "./arctic-shift";
import type { Post } from "./types";

/**
 * Reddit itself, Karmafeed's first source: old.reddit.com's JSON listings, read through our own fetch service at
 * `FETCH_URL`, which needs the client id and secret in FETCH_ACCESS_ID and FETCH_ACCESS_SECRET. Reddit refuses the
 * Worker's own requests; the service passes as a browser. Its answer is Reddit's post JSON, the same objects Arctic Shift archives,
 * so one parser reads both. Arctic Shift stays the fallback for anything Reddit didn't answer (see poll.ts).
 *
 * The service speaks JSON-RPC: a `fetch` tool call returns the page as text in parts of 40,000 characters, and keeps the
 * page between parts, so later parts don't ask Reddit again.
 */

const OPEN_KEY = "reddit_open_at";
/** 40,000 characters a part: about 1.2 MB, more than a 100-post listing. */
const MAX_PARTS = 30;
const CALL_TIMEOUT_MS = 45_000;
/** Reddit throttling the service's address: wait this long before asking again (every caller falls back meanwhile). */
const THROTTLED_MS = 60_000;
/** Reddit answering with a bot check: a longer wait, so a block isn't made worse. A 403 alone may be one private
 * subreddit, so it fails only that request. */
const REFUSED_MS = 10 * 60_000;

/** The newest posts of one or more subreddits (`r/a+b` asks Reddit for them together), newest first. */
export function redditNewUrl(subreddits: string[], limit = 100): string {
  return `https://old.reddit.com/r/${subreddits.join("+")}/new.json?limit=${limit}&raw_json=1`;
}

/** Posts by id (up to 100), in the order asked. */
export function redditIdsUrl(ids: string[]): string {
  return `https://old.reddit.com/by_id/${ids.map((id) => `t3_${id}`).join(",")}.json?limit=100&raw_json=1`;
}

/** Reddit's listing JSON as Posts, or undefined when it isn't a listing (a block page, an error). */
export function parseRedditListing(json: unknown): Post[] | undefined {
  const data = (json as { kind?: unknown; data?: { children?: unknown } } | null) ?? undefined;
  if (data?.kind !== "Listing" || !Array.isArray(data.data?.children)) return undefined;
  return parsePosts(
    (data.data.children as { kind?: unknown; data?: unknown }[])
      .filter((c) => c?.kind === "t3")
      .map((c) => c.data),
  );
}

const MARKER = /\n\n\[Characters (\d+)-(\d+) of (\d+)\. Use offset=(\d+) to continue\]$/;

/**
 * One part of the service's answer: the page text in it and, when more follows, the offset to ask for next. The
 * first part starts with the page's address (and title, if any) and a blank line, which aren't page text. Pure.
 */
export function splitPart(text: string, offset: number): { body: string; next?: number } {
  let body = text;
  if (offset === 0) {
    const start = body.indexOf("\n\n");
    body = start === -1 ? "" : body.slice(start + 2);
  }
  const m = MARKER.exec(body);
  if (!m) return { body };
  const next = Number(m[4]);
  return { body: body.slice(0, m.index), ...(next > offset ? { next } : {}) };
}

type Outcome = { text: string } | { error: string; wait?: number };

/** A whole page from the service, its parts joined; or why not, with how long Reddit should be left alone. */
async function readPage(env: Env, url: string): Promise<Outcome> {
  let text = "";
  let offset = 0;
  for (let part = 0; part < MAX_PARTS; part++) {
    const res = await fetch(env.FETCH_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-access-client-id": env.FETCH_ACCESS_ID,
        "cf-access-client-secret": env.FETCH_ACCESS_SECRET,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: part + 1,
        method: "tools/call",
        params: { name: "fetch", arguments: { url, offset } },
      }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    }).catch(() => undefined);
    if (!res) return { error: "unreachable" };
    if (!res.ok) {
      await res.body?.cancel();
      return { error: `service ${res.status}` };
    }
    const body = (await res.json().catch(() => undefined)) as
      | { result?: { isError?: boolean; content?: { text?: unknown }[] } }
      | undefined;
    const got = body?.result?.content?.[0]?.text;
    if (typeof got !== "string") return { error: "malformed" };
    if (body?.result?.isError) {
      // The service's own wording: "could not load the page: HTTP 429", "...: blocked by a bot check".
      const status = /HTTP (\d{3})/.exec(got)?.[1];
      if (status === "429") return { error: "reddit 429", wait: THROTTLED_MS };
      if (/bot check/.test(got)) return { error: "reddit bot check", wait: REFUSED_MS };
      return { error: status ? `reddit ${status}` : "unreadable" };
    }
    const { body: piece, next } = splitPart(got, offset);
    text += piece;
    if (next === undefined) return { text };
    offset = next;
  }
  return { error: "too long" };
}

/**
 * The posts at an old.reddit.com JSON address, or undefined when Reddit couldn't be read: the service isn't set up or
 * didn't answer, Reddit throttled or refused it (then nobody asks until the wait is over), or the page wasn't a
 * listing. An empty array is a real answer: nothing there.
 */
export async function redditGet(env: Env, url: string, now = Date.now()): Promise<Post[] | undefined> {
  if (!env.FETCH_URL || !env.FETCH_ACCESS_ID || !env.FETCH_ACCESS_SECRET) return undefined;
  const open = await env.DB.prepare("SELECT value FROM poll_state WHERE key = ?")
    .bind(OPEN_KEY)
    .first<{ value: number }>();
  if ((open?.value ?? 0) > now) return undefined;
  const page = await readPage(env, url);
  if ("error" in page) {
    if (page.wait)
      await env.DB.prepare(
        "INSERT INTO poll_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      )
        .bind(OPEN_KEY, now + page.wait)
        .run();
    console.warn({
      msg: "reddit",
      outcome: "failed",
      error: page.error,
      ...(page.wait ? { wait_s: page.wait / 1000 } : {}),
    });
    return undefined;
  }
  let json: unknown;
  try {
    json = JSON.parse(page.text);
  } catch {
    console.warn({ msg: "reddit", outcome: "not json", chars: page.text.length });
    return undefined;
  }
  const posts = parseRedditListing(json);
  if (!posts) console.warn({ msg: "reddit", outcome: "not a listing" });
  return posts;
}
