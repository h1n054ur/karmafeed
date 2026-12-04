# /feed add

```
/feed add subreddits: <names> [channel: <channel>]
```

| Option | Required | What it does |
| --- | --- | --- |
| `subreddits` | yes | Up to 10 names, separated by commas or spaces. `aww`, `r/aww` and a full reddit.com link all work. |
| `channel` | no | The text or announcement channel to post in. Defaults to the channel you run the command in. |

**Who can use it:** members with Manage Server or Administrator.

Each name is checked on Reddit before it is saved. The reply, which only you see, says what happened to each one:

- **Following** the subreddits that were added.
- **Already following** the ones that channel already had.
- **Couldn't find** names that don't exist, or private or empty subreddits.
- **Reddit didn't answer** for any Reddit couldn't check just then. Try those again in a minute.
- **Skipped** anything that isn't a subreddit name, names past the 10 limit, or anything past the server's cap of 50 feeds.

The first time Karmafeed posts in a channel it creates a webhook there, so it needs **Manage Webhooks** in that channel. If it's missing, the reply says which permission to add.

Only new posts are sent. Nothing posted before the feed was added shows up.
