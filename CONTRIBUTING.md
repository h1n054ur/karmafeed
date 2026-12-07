# Contributing

How Karmafeed is built, tested, deployed and run. What it is and how it works: [README.md](README.md).

## Development

The bot lives in `cloud/`: run everything below from there.

Requires [bun](https://bun.sh).

```sh
bun install
cp .dev.vars.example .dev.vars   # local values only; never commit it
bun run db:migrate:local
bun run dev                      # wrangler dev on http://localhost:8787
```

| Command | Does |
| --- | --- |
| `bun run verify` | everything below; run before every push |
| `bunx biome ci .` | lint + format check |
| `bun run check` | `wrangler types` + `tsc --noEmit` |
| `bun run test` | Vitest: `unit` (Node) and `integration` (workerd, local D1) |

### The Discord kit (shared with GitNotify)

`src/discord/kit/` holds GitNotify's generic Discord files, copied verbatim by `bun run kit:sync` from a GitNotify commit (recorded in `kit/SOURCE`): signature checks, sealing, the Components V2 builder and escaping, webhook sending and `classify()`, the bot's REST calls with `RetryLater`, and the loading spinner. **Never edit kit files here.** Change them in GitNotify and re-sync. Files marked "Adapted from GitNotify" (`discord/store.ts`, `discord/events.ts`, `discord/guards.ts`, `guild-do.ts`, and `backoff` in `work.ts`) are GitNotify's functions with the listed changes. The Discord-side tables use GitNotify's names (`discord_guilds`, `discord_webhooks`, `audit`), so that code runs unchanged.

```text
cloud/src/index.ts                Hono: GET /, POST /discord/interactions, POST /discord/events, /admin; cron; queue
cloud/src/admin.ts                operator routes (bearer ADMIN_TOKEN): Discord setup, run a poll, test a post, check servers
cloud/src/poll.ts                 the minute poll: due bundles → Reddit (Arctic Shift fallback) → crossposts → GuildDOs
cloud/src/guild-do.ts             one per server: renders and uploads each post, in order, waiting out 429s
cloud/src/cards.ts                Components V2 cards, sent as r/<sub>
cloud/src/feeds.ts                feeds, subreddits, bundles and their rates, the seen and sent ledgers
cloud/src/scheduling.ts           rate average, bundle packing and cadence (pure)
cloud/src/work.ts                 queue jobs for /feed add and /feed preview, and repairs of re-added servers
cloud/src/images.ts               pictures fetched for upload, fair-shared, with Reddit's 1080 px copy as fallback
cloud/src/video.ts                MP4 choice, streamed upload, Streamable import and its copies
cloud/src/pages.ts                long-text page budget and cache
cloud/src/render/                 resvg page renderer: layout, scripts and bidi placement, bundled Noto Sans
cloud/src/reddit/                 reddit (fetch service), arctic-shift, crosspost, inline pictures, media, subreddit, text
cloud/src/external/x.ts           X posts via FxTwitter's API
cloud/src/discord/                commands, interactions, events, store, guards
cloud/src/discord/kit/            GitNotify's Discord kit (synced, never edited here)
cloud/tests/fixtures/reddit/      real old.reddit.com and Arctic Shift responses (not linted)
cloud/migrations/                 D1 schema
legacy/                           the 2021 Python bot, unchanged
```

## Deploying

The hosted Karmafeed is deployed from our own repository, which this one follows as a squashed snapshot after each change. Pull requests here are reviewed and applied there, with the author credited. Each change deploys only what it touches: the bot from `cloud/`, the site and docs from `site/` and `docs/`. The Cloudflare token and account id live in CI, never in the repository.

- The bot's deploy runs `bun run deploy`, which applies D1 migrations and then runs `wrangler deploy`, then checks that `/` answers.
- `name` in `cloud/wrangler.jsonc` must stay `karmafeed`.

### Worker secrets

| Name | Holds |
| --- | --- |
| `DISCORD_BOT_TOKEN` | the Karmafeed bot's token (REST only) |
| `KARMAFEED_MASTER_KEY` | `v1:<base64 32 bytes>`: seals channel webhook tokens |
| `ADMIN_TOKEN` | bearer token for `/admin/*` |
| `FETCH_URL` | the fetch service's address, where Reddit is read |
| `FETCH_ACCESS_ID`, `FETCH_ACCESS_SECRET` | the fetch service's client id and secret |
| `OPS_WEBHOOK_URL` | optional: a private channel's webhook for the operator's install, removal and daily digest cards (`POST /admin/ops/webhook` makes one) |
| `STREAMABLE_EMAIL`, `STREAMABLE_PASSWORD` | the free Streamable account that hosts videos Reddit didn't package (also in `~/.config/karmafeed/`) |

Set them as encrypted secrets (`printf '%s' '<value>' | bunx wrangler secret put <NAME>`), never plain-text variables, because a Git deploy wipes dashboard-only variables.

### Discord setup (once, and after a key change)

The Worker holds the bot token, so it does the Discord setup itself:

1. `GET /admin/discord/application` returns the application id and public key, and the install link.
2. Put the id and key in `wrangler.jsonc` `vars` (`DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`) and push.
3. `POST /admin/discord/setup` points the Interactions Endpoint URL at `/discord/interactions` and the event webhooks (`APPLICATION_AUTHORIZED`) at `/discord/events`, and registers `/feed`. It refuses to run until the deployed key matches Discord's.

Bot permissions: View Channel, Send Messages, Embed Links, Attach Files, Manage Webhooks (`536923136`). Never Administrator.

## Resources (Borderless account)

| Resource | Name / id |
| --- | --- |
| Worker | `karmafeed` (`api.karmafeed.app`) |
| D1 | `karmafeed`, `4afdc841-3821-4cea-a685-78f1e3dc73c9` |
| Queue | `karmafeed-work` (deferred command work; `max_retries` 8) and its dead-letter queue `karmafeed-work-dlq` |
| Durable Objects | `GuildDO`, one per Discord server |
| Fetch service | our own service at `FETCH_URL`, which reads old.reddit.com for the poll |
| Rate limit | `RL_COMMANDS` (namespace 3002): 5 `/feed add` or `/feed preview` a minute per server and person |
| Crons | `* * * * *` poll; `23 3 * * *` purge the ledgers and check which servers removed the bot |

## Operations

The Wrangler configs carry no account id. Set it for every wrangler command, so a login that sees several accounts can't pick the wrong one:

```sh
export CLOUDFLARE_ACCOUNT_ID=<the account id>
```

| Task | How |
| --- | --- |
| Watch live traffic | `bunx wrangler tail karmafeed --format pretty`. Lines carry ids and outcomes, never post or message content |
| Check a post against Discord | `POST /admin/test-post` with `{guildId, channelId, post}` (test server only): sends a `[test]` post through the real path and returns what Discord stored |
| Run a poll now | `curl -X POST -H @<(printf 'authorization: Bearer %s\n' "$(cat ~/.config/karmafeed/admin-token)") https://api.karmafeed.app/admin/poll` (the token stays off the command line) |
| Query D1 | `bunx wrangler d1 execute karmafeed --remote --command "SELECT …"` |
| "Secret edit failed … latest version isn't deployed" | `bunx wrangler versions list`, then `bunx wrangler versions deploy <id>@100% --yes` |
