-- P4: each subreddit's rate is measured from the polls (posts_per_hour already exists); NULL until first measured,
-- so a new subreddit is treated as busy and polled often until its rate is known.
ALTER TABLE subreddits ADD COLUMN rate_measured_at INTEGER;
