# Your first feed

In any channel, type:

```
/feed add subreddits: aww
```

Karmafeed checks that the subreddit exists and replies only to you:

> Following r/aww in #general. New posts appear there within a minute or two; nothing older is posted.

To post into a different channel, add the `channel` option:

```
/feed add subreddits: aww, pics, earthporn channel: #feeds
```

You can follow up to 10 subreddits in one command, separated by commas or spaces. `r/aww` and `aww` both work.

## Check how it will look

Before following a subreddit, [`/feed preview`](feed-preview.md) shows its newest post as a card, only to you.

## See what you follow

[`/feed list`](feed-list.md) shows every feed in the server.
