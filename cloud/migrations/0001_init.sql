-- Karmafeed's schema. Times are epoch milliseconds. Subreddit names are lower-case,
-- without the r/ prefix.

-- Servers that added Karmafeed. upload_limit_bytes follows the server's boost tier (10, 50 or 100 MB).
CREATE TABLE guilds (
  guild_id TEXT PRIMARY KEY,
  upload_limit_bytes INTEGER NOT NULL DEFAULT 10485760,
  added_at INTEGER NOT NULL
);

-- Webhooks the bot created in a channel. The token is AES-GCM sealed with KARMAFEED_MASTER_KEY; never stored plain.
CREATE TABLE channel_webhooks (
  channel_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds (guild_id) ON DELETE CASCADE,
  webhook_id TEXT NOT NULL,
  token_ciphertext TEXT NOT NULL,
  token_iv TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- Subreddits fetched together in one RSS request (/r/a+b+c/new/.rss), on a cadence set by how busy they are.
CREATE TABLE bundles (
  id TEXT PRIMARY KEY,
  cadence_s INTEGER NOT NULL,
  next_due_at INTEGER NOT NULL,
  last_polled_at INTEGER
);
CREATE INDEX bundles_due ON bundles (next_due_at);

-- Each subreddit is fetched once, however many channels follow it.
CREATE TABLE subreddits (
  name TEXT PRIMARY KEY,
  bundle_id TEXT REFERENCES bundles (id) ON DELETE SET NULL,
  icon_url TEXT,
  posts_per_hour REAL NOT NULL DEFAULT 0,
  last_post_at INTEGER,
  added_at INTEGER NOT NULL
);

-- A subreddit followed in a channel. filters is JSON: { nsfw, minScore, video, … }.
CREATE TABLE feeds (
  guild_id TEXT NOT NULL REFERENCES guilds (guild_id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  subreddit TEXT NOT NULL REFERENCES subreddits (name),
  filters TEXT NOT NULL DEFAULT '{}',
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, channel_id, subreddit)
);
CREATE INDEX feeds_by_subreddit ON feeds (subreddit);

-- Posts already fanned out, from either source (RSS or Arctic Shift). Purged after 7 days.
CREATE TABLE seen (
  post_id TEXT PRIMARY KEY,
  subreddit TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL
);
CREATE INDEX seen_by_age ON seen (first_seen_at);

-- A post sent to a channel, so a retried job never posts it twice.
CREATE TABLE sends (
  post_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, channel_id)
);
