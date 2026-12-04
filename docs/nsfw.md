# NSFW feeds

NSFW posts are skipped by default, in every feed.

To let them through in one feed:

1. Mark the channel **age-restricted** in Discord (Edit Channel → Overview → Age-Restricted Channel).
2. Run `/feed settings subreddit: <name> nsfw: true channel: <that channel>`.

Karmafeed refuses to allow NSFW posts in a channel that isn't age-restricted. When Reddit doesn't say whether a post is NSFW, its pictures are blurred until clicked.

Turn it off again with `nsfw: false`.
