# Introduction

Karmafeed follows the subreddits you choose and posts every new post into a Discord channel as a native card. Pictures, galleries and videos are uploaded into Discord, so people see the post without leaving the server.

[Add to Discord](https://karmafeed.app/add)

## How it works

1. Someone with **Manage Server** adds Karmafeed to the server.
2. They run [`/feed add`](feed-add.md) with one or more subreddits and a channel.
3. Karmafeed checks each subreddit and posts new posts into that channel as they appear. Older posts are never posted.

Busy subreddits are checked every minute. Quiet ones are checked less often, down to every 30 minutes, so a post usually arrives within a few minutes.

## What it never does

- It never reads your messages. It has no gateway connection and no message content access, only the slash commands you send it.
- It never pings anyone. Every message is sent with mentions turned off.
- It never asks for Administrator. See [Permissions](permissions.md).

Karmafeed is not affiliated with Reddit, Inc. or Discord Inc.
