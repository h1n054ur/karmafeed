-- The Discord side takes GitNotify's table names and shapes, so its code (src/discord/kit, and the functions adapted
-- in src/discord/store.ts) runs here unchanged. Nothing was stored in these tables yet.

DROP TABLE feeds;
DROP TABLE channel_webhooks;
DROP TABLE guilds;

-- Servers that added Karmafeed (from APPLICATION_AUTHORIZED, or the first /feed add), as in GitNotify.
-- upload_limit_bytes follows the server's boost tier (10, 50 or 100 MB), for videos.
CREATE TABLE discord_guilds (
  guild_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  installed_by TEXT,
  installed_at INTEGER,
  scopes TEXT,
  removed_at INTEGER,
  checked_at INTEGER,
  upload_limit_bytes INTEGER NOT NULL DEFAULT 10485760
);

-- Application-owned channel webhooks the bot created. The URL carries the token: AES-GCM sealed, as in GitNotify.
CREATE TABLE discord_webhooks (
  channel_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  webhook_id TEXT NOT NULL,
  url_ciphertext TEXT NOT NULL,
  url_iv TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  subject TEXT NOT NULL
);

-- A subreddit followed in a channel. filters is JSON: { nsfw, video }. paused: the server removed the bot, or the
-- channel's webhook is gone (re-running /feed add in that channel makes a new one).
CREATE TABLE feeds (
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  subreddit TEXT NOT NULL REFERENCES subreddits (name),
  filters TEXT NOT NULL DEFAULT '{}',
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, channel_id, subreddit)
);
CREATE INDEX feeds_by_subreddit ON feeds (subreddit);

-- When Reddit's feed may be asked again (its rate limit is per IP, reset on the minute), and similar small state.
CREATE TABLE poll_state (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
