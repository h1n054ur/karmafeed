<p align="center">
  <img alt="" src="https://gist.githubusercontent.com/h1n054ur/55d1178801539df5b923e17d45b50240/raw/icon.png" width="112">
</p>

<h1 align="center">Karmafeed</h1>

<p align="center">
  Reddit feeds for Discord. Follow any subreddit in any channel, and every new post arrives as a native card: text, pictures, galleries and video with sound.
</p>

<p align="center">
  <img alt="Licence GPL-3.0" src="https://img.shields.io/badge/licence-GPL--3.0-E2471A?style=flat-square">
  <a href="https://discord.gg/4KGkUpumpK"><img alt="Discord" src="https://img.shields.io/badge/chat-Discord-5865F2?style=flat-square"></a>
  <img alt="Runs on Cloudflare Workers" src="https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-1F2937?style=flat-square">
  <a href="https://karmafeed.app/docs/"><img alt="Docs" src="https://img.shields.io/badge/docs-karmafeed.app-E2471A?style=flat-square&labelColor=1F2937"></a>
</p>

<p align="center">
  <a href="https://karmafeed.app/add"><img alt="Add to Discord" src="https://img.shields.io/badge/Add%20to%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white" height="40"></a>
  <a href="https://discord.gg/4KGkUpumpK"><img alt="See it live" src="https://img.shields.io/badge/See%20it%20live-1F2937?style=for-the-badge&logo=discord&logoColor=white" height="40"></a>
</p>

<p align="center"><sub>Not affiliated with Reddit, Inc.</sub></p>

## What it does

Karmafeed posts a subreddit's new posts into a Discord channel, each one as a card sent under the subreddit's name (`r/aww`). The media is uploaded, so it plays and opens inside Discord: pictures, galleries up to 20, video with sound, polls, crossposts, X posts with their media, and long text drawn as clean page images. Discord keeps its own copy, and Karmafeed stores no media.

Every minute one Cloudflare Worker reads the subreddits that are due, in bundles of up to 20 at a time. It reads them from Reddit through a small fetch service, and falls back to the [Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift) archive when Reddit can't be read. Each Discord server has its own ordered outbox, so a slow or rate-limited server never holds up another. Busy subreddits are polled every minute and quiet ones less often, based on how often they post.

<p align="center">
  <a href="docs/diagrams/architecture.html"><img alt="How a post reaches Discord: the minute poll reads bundles from Reddit through the fetch service, falls back to Arctic Shift, and hands new posts to one Durable Object per server, which uploads them through channel webhooks" src="docs/diagrams/architecture.png" width="800"></a>
</p>

Karmafeed never reads Discord. It has no gateway connection and no message content, only signed slash commands and the webhooks it creates. It asks for five permissions and never Administrator, and it never pings anyone. See [Permissions](https://karmafeed.app/docs/reference/permissions/) and [Data and deletion](https://karmafeed.app/docs/reference/data/).

## Screenshots

These are real cards from the test server, posted by the live bot from public posts.

<details>
<summary>Picture</summary>

<img alt="A picture post as a card in Discord" src="https://gist.githubusercontent.com/h1n054ur/55d1178801539df5b923e17d45b50240/raw/picture.png" width="256">

The picture is uploaded into the card, with the title, author, flair and a button back to the post.

</details>

<details>
<summary>Gallery</summary>

<img alt="A gallery post as a card in Discord" src="https://gist.githubusercontent.com/h1n054ur/55d1178801539df5b923e17d45b50240/raw/gallery.png" width="550">

Up to 20 pictures with their captions. Past ten, a second message carries the rest.

</details>

<details>
<summary>Video with sound</summary>

<img alt="A video post as a card in Discord" src="https://gist.githubusercontent.com/h1n054ur/55d1178801539df5b923e17d45b50240/raw/video.png" width="330">

Uploaded with its sound when it fits the server's upload limit, otherwise as a smaller copy.

</details>

<details>
<summary>Crosspost</summary>

<img alt="A crosspost as a card in Discord" src="https://gist.githubusercontent.com/h1n054ur/55d1178801539df5b923e17d45b50240/raw/crosspost.png" width="470">

The original post's media, with a line saying where it was crossposted from.

</details>

## Commands

| Command | Does |
| --- | --- |
| `/feed add subreddits: aww, pics [channel]` | follows up to 10 subreddits in a channel (default: this one), each checked on Reddit first |
| `/feed remove subreddits: … [channel]` | stops following one or more |
| `/feed list` | what this server follows (anyone) |
| `/feed preview subreddit` | a subreddit's newest post as a card, only for you (anyone) |
| `/feed settings subreddit nsfw [channel]` | allows NSFW posts, only in an age-restricted channel |

`add`, `remove` and `settings` need Manage Server (or Administrator).

## Quick start

Karmafeed is hosted, so there is nothing to run. [Add it to a server](https://karmafeed.app/add) (you need Manage Server there), then type `/feed add` in the channel that should get the posts. [Your first feed](https://karmafeed.app/docs/start/first-feed/) walks through it.

To see it running first, [join the Karmafeed Discord](https://discord.gg/4KGkUpumpK): each showcase channel follows one subreddit, and #help and #feedback are there for questions.

## Docs

Full documentation is at [https://karmafeed.app/docs/](https://karmafeed.app/docs/), written from [`docs/`](docs/).

- Start here: [Introduction](https://karmafeed.app/docs/), [Add Karmafeed to a server](https://karmafeed.app/docs/start/install/), [Your first feed](https://karmafeed.app/docs/start/first-feed/)
- Commands: [/feed add](https://karmafeed.app/docs/commands/add/), [/feed remove](https://karmafeed.app/docs/commands/remove/), [/feed list](https://karmafeed.app/docs/commands/list/), [/feed preview](https://karmafeed.app/docs/commands/preview/), [/feed settings](https://karmafeed.app/docs/commands/settings/)
- Reference: [What gets posted](https://karmafeed.app/docs/reference/posts/), [NSFW feeds](https://karmafeed.app/docs/reference/nsfw/), [Permissions](https://karmafeed.app/docs/reference/permissions/), [Data and deletion](https://karmafeed.app/docs/reference/data/), [Troubleshooting](https://karmafeed.app/docs/reference/troubleshooting/), [FAQ](https://karmafeed.app/docs/reference/faq/)

## Repository layout

| Folder | What it is | Deploys to |
| --- | --- | --- |
| `cloud/` | the bot, one Cloudflare Worker with D1, a Queue and Durable Objects | `api.karmafeed.app` |
| `site/` | the landing page, terms, privacy and the docs site | `karmafeed.app` |
| `docs/` | the docs as plain Markdown, built into the site, and the diagrams in `docs/diagrams/` | |
| `legacy/` | the 2021 Python bot this started as, kept for the record | |

## Contributing and licence

- Contributing: see [CONTRIBUTING.md](CONTRIBUTING.md), which covers development, the checks, deploying and operations.
- Security: report vulnerabilities privately, see [SECURITY.md](SECURITY.md).
- Conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- Changes: [CHANGELOG.md](CHANGELOG.md).
- Licence: GPL-3.0, see [LICENSE](LICENSE).
