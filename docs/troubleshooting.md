# Troubleshooting

## `/feed` doesn't appear

Karmafeed isn't in the server, or a server admin has hidden the command under Server Settings → Integrations. [Add it](install.md) again or check the integration settings.

## "You need Manage Server"

Adding, removing and changing feeds needs Manage Server or Administrator. Ask someone who has it.

## The reply says a permission is missing

Karmafeed needs View Channel, Send Messages and Manage Webhooks in the feed channel. Check the channel's permission overrides, then run `/feed add` again.

## "Couldn't find" a subreddit

Check the spelling. Private, banned and empty subreddits can't be followed.

## "This server has reached 50 feeds"

A server can have up to 50 feeds, where a feed is one subreddit in one channel. Remove one with [`/feed remove`](feed-remove.md) to add another.

## No posts yet

Only posts made after the feed was added are sent. A quiet subreddit may not post for hours. Use [`/feed preview`](feed-preview.md) to check the subreddit has recent posts.

## Someone deleted the webhook

If the webhook in a feed channel is deleted, Karmafeed pauses that channel's feeds. Run `/feed add` for any of its subreddits in that channel: it makes a new webhook and the channel's feeds resume.

## Still stuck

Email [support@karmafeed.app](mailto:support@karmafeed.app) with your server ID and what you tried.
