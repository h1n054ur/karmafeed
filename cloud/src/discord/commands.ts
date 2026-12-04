import { ACCENT } from "../cards";
import { type Feed, feedsIn, removeFeed, setFilters } from "../feeds";
import { MAX_PER_COMMAND, normalizeSubreddit, parseSubreddits } from "../reddit/subreddit";
import type { WorkJob } from "../work";
import { tooFast } from "./guards";
import { type DiscordMessage, message } from "./kit/message";
import { has } from "./kit/rest";

/**
 * The slash commands Karmafeed registers, and their handlers. `/feed` has subcommands; who may use which is checked
 * when it runs (Discord's permission gate is per command, and server admins can override it). Work that calls Reddit
 * or Discord (add, preview) is deferred to a queue job that edits the private reply, the way GitNotify's repair is.
 */

const SUB_COMMAND = 1;
const STRING = 3;
const BOOLEAN = 5;
const CHANNEL = 7;
const GUILD_TEXT = 0;
const GUILD_ANNOUNCEMENT = 5;
const EPHEMERAL = 1 << 6;

/** View Channel, Send Messages, Embed Links, Attach Files, Manage Webhooks. Never Administrator. */
export const BOT_PERMISSIONS = String((1n << 10n) | (1n << 11n) | (1n << 14n) | (1n << 15n) | (1n << 29n));
/** Manage Server: needed to add, remove or change a feed (the kit's `has` also accepts Administrator). */
export const MANAGE_GUILD = 1n << 5n;

const subreddit = (description: string, list = false) => ({
  type: STRING,
  name: list ? "subreddits" : "subreddit",
  description,
  required: true,
  min_length: 2,
  max_length: list ? 300 : 60,
});
const channel = (description: string) => ({
  type: CHANNEL,
  name: "channel",
  description,
  channel_types: [GUILD_TEXT, GUILD_ANNOUNCEMENT],
});

export const FEED_COMMAND = {
  name: "feed",
  type: 1,
  description: "Subreddit feeds in this server",
  contexts: [0],
  integration_types: [0],
  options: [
    {
      type: SUB_COMMAND,
      name: "add",
      description: "Follow subreddits in a channel",
      options: [
        subreddit(`One or more, like: aww, pics, memes (up to ${MAX_PER_COMMAND})`, true),
        channel("Where posts go (default: this channel)"),
      ],
    },
    {
      type: SUB_COMMAND,
      name: "remove",
      description: "Stop following subreddits",
      options: [
        subreddit(`One or more, like: aww, pics (up to ${MAX_PER_COMMAND})`, true),
        channel("Only in this channel"),
      ],
    },
    { type: SUB_COMMAND, name: "list", description: "The subreddits this server follows" },
    {
      type: SUB_COMMAND,
      name: "preview",
      description: "See how a subreddit's posts will look (only you see it)",
      options: [subreddit("The subreddit to preview")],
    },
    {
      type: SUB_COMMAND,
      name: "settings",
      description: "Change a feed's filters",
      // Discord wants required options before optional ones.
      options: [
        subreddit("The feed to change"),
        {
          type: BOOLEAN,
          name: "nsfw",
          description: "Allow NSFW posts (only in age-restricted channels)",
          required: true,
        },
        channel("Only in this channel"),
      ],
    },
  ],
} as const;

export const COMMANDS = [FEED_COMMAND];

/** Subcommands anyone may run; the rest need Manage Server. */
export const OPEN_SUBCOMMANDS: ReadonlySet<string> = new Set(["list", "preview"]);

export function installUrl(applicationId: string): string {
  const q = new URLSearchParams({
    client_id: applicationId,
    scope: "bot applications.commands",
    permissions: BOT_PERMISSIONS,
    integration_type: "0",
  });
  return `https://discord.com/oauth2/authorize?${q}`;
}

type Option = { name: string; type: number; value?: string | boolean | number; options?: Option[] };
export type CommandInteraction = {
  id: string;
  type: number;
  token?: string;
  guild_id?: string;
  channel_id?: string;
  channel?: { id?: string; nsfw?: boolean };
  member?: { permissions?: string; user?: { id?: string } };
  data?: {
    name?: string;
    options?: Option[];
    resolved?: { channels?: Record<string, { id: string; nsfw?: boolean; type?: number }> };
  };
};

export type Reply = { type: 4 | 5; data: Record<string, unknown> };

// Adapted from GitNotify src/discord/commands.ts @ e5d8c9b: private replies are Components V2 cards.
export function reply(body: DiscordMessage): Reply {
  return { type: 4, data: { ...body, flags: body.flags | EPHEMERAL } };
}
export function notice(text: string, heading = "Karmafeed"): DiscordMessage {
  return message({ accent: ACCENT, heading, lines: [text], buttons: [] });
}
const deferred = (): Reply => ({ type: 5, data: { flags: EPHEMERAL } });

export async function handleCommand(env: Env, i: CommandInteraction): Promise<Reply> {
  const guildId = i.guild_id;
  const userId = i.member?.user?.id;
  if (!guildId || !userId) return reply(notice("Karmafeed works inside servers."));
  const sub = i.data?.options?.[0];
  const name = sub?.name ?? "";
  const opt = (key: string) => sub?.options?.find((o) => o.name === key)?.value;

  if (!OPEN_SUBCOMMANDS.has(name) && !has(i.member?.permissions, MANAGE_GUILD))
    return reply(notice("You need **Manage Server** to change this server's feeds."));

  if (name === "list") return reply(list(await feedsIn(env.DB, guildId)));

  const channelId = typeof opt("channel") === "string" ? (opt("channel") as string) : undefined;
  const r = (subs: string[]) => subs.map((x) => `r/${x}`).join(", ");

  if (name === "add" || name === "remove") {
    const { names, invalid, overLimit } = parseSubreddits(String(opt("subreddits") ?? ""));
    if (!names.length)
      return reply(notice("Those aren't subreddit names. Try something like `aww, pics, memes`."));
    if (name === "remove") {
      const gone: string[] = [];
      const absent: string[] = [];
      for (const sub of names)
        ((await removeFeed(env.DB, guildId, sub, channelId)) ? gone : absent).push(sub);
      const lines = [
        ...(gone.length ? [`Stopped following ${r(gone)}${where(channelId)}.`] : []),
        ...(absent.length ? [`This server doesn't follow ${r(absent)}${where(channelId)}.`] : []),
      ];
      return reply(notice(lines.join("\n")));
    }
    if (await tooFast(env, name, guildId, userId))
      return reply(notice("That's a lot of requests in a short time. Give it a minute and try again."));
    const target = channelId ?? i.channel_id;
    if (!i.token || !target) return reply(notice("Discord didn't say which channel this is; try again."));
    const job: WorkJob = {
      type: "feed-add",
      token: i.token,
      guildId,
      userId,
      channelId: target,
      subreddits: names,
      rejected: [...invalid, ...overLimit],
    };
    await env.WORK.send(job, { contentType: "json" });
    return deferred();
  }

  const subreddit = normalizeSubreddit(String(opt("subreddit") ?? ""));
  if (!subreddit) return reply(notice("That isn't a subreddit name. Try something like `aww` or `r/aww`."));

  if (name === "settings") {
    const nsfw = opt("nsfw") === true;
    if (nsfw && !channelNsfw(i, channelId ?? i.channel_id))
      return reply(notice("NSFW posts can only be allowed in an age-restricted channel."));
    const n = await setFilters(env.DB, guildId, subreddit, { nsfw }, channelId);
    return reply(
      notice(
        n
          ? `r/${subreddit}${where(channelId)}: NSFW posts ${nsfw ? "allowed" : "left out"}.`
          : `This server doesn't follow r/${subreddit}${where(channelId)}.`,
      ),
    );
  }

  if (name === "preview") {
    if (await tooFast(env, name, guildId, userId))
      return reply(notice("That's a lot of requests in a short time. Give it a minute and try again."));
    if (!i.token) return reply(notice("Discord didn't send a reply token; try again."));
    const job: WorkJob = { type: "feed-preview", token: i.token, guildId, subreddit };
    await env.WORK.send(job, { contentType: "json" });
    return deferred();
  }
  return reply(notice("That command isn't recognised."));
}

function list(feeds: Feed[]): DiscordMessage {
  if (!feeds.length)
    return notice("This server doesn't follow any subreddits yet. Add one with `/feed add`.");
  return message({
    accent: ACCENT,
    heading: "Feeds in this server",
    lines: feeds.map((f) => `r/${f.subreddit} → <#${f.channelId}>${f.filters.nsfw ? " · NSFW allowed" : ""}`),
    buttons: [],
  });
}

function channelNsfw(i: CommandInteraction, channelId: string | undefined): boolean {
  if (!channelId) return false;
  const resolved = i.data?.resolved?.channels?.[channelId];
  if (resolved) return resolved.nsfw === true;
  return i.channel?.id === channelId && i.channel.nsfw === true;
}

const where = (channelId: string | undefined) => (channelId ? ` in <#${channelId}>` : "");
