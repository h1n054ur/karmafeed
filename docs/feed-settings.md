# /feed settings

```
/feed settings subreddit: <name> nsfw: <true|false> [channel: <channel>]
```

| Option | Required | What it does |
| --- | --- | --- |
| `subreddit` | yes | The feed to change. |
| `nsfw` | yes | `true` lets NSFW posts through, `false` skips them (the default). |
| `channel` | no | Only change the feed in this channel. |

**Who can use it:** members with Manage Server or Administrator.

NSFW posts can only be allowed in a channel marked **age-restricted** in Discord. See [NSFW feeds](nsfw.md).
