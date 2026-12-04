/**
 * What someone types for a subreddit (`aww`, `r/aww`, `/r/aww/`, a full URL) to Reddit's name, or undefined when it
 * can't be one. Names are 2–21 letters, digits or underscores, not starting with an underscore (a few old ones are
 * two characters). Returned lower-cased: Reddit treats names case-insensitively.
 */
export function normalizeSubreddit(input: string): string | undefined {
  let name = input.trim();
  const fromUrl = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?reddit\.com\/r\/([^/?#\s]+)/i.exec(name);
  if (fromUrl?.[1]) name = fromUrl[1];
  name = name.replace(/^\/?r\//i, "").replace(/\/+$/, "");
  return /^[A-Za-z0-9][A-Za-z0-9_]{1,20}$/.test(name) ? name.toLowerCase() : undefined;
}

/** Most subreddits one command may add or remove. */
export const MAX_PER_COMMAND = 10;

/**
 * A list as people type it (`aww, pics memes`, `r/aww+r/pics`) → the valid names (deduplicated, in order) and what
 * couldn't be a name. Past MAX_PER_COMMAND the rest are reported as over the limit.
 */
export function parseSubreddits(input: string): { names: string[]; invalid: string[]; overLimit: string[] } {
  const names: string[] = [];
  const invalid: string[] = [];
  const overLimit: string[] = [];
  for (const part of input.split(/[\s,+]+/).filter(Boolean)) {
    const name = normalizeSubreddit(part);
    if (!name) invalid.push(part);
    else if (names.includes(name)) continue;
    else if (names.length >= MAX_PER_COMMAND) overLimit.push(name);
    else names.push(name);
  }
  return { names, invalid, overLimit };
}
