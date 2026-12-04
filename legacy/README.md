# pyredditcord (2021 to 2022)

The Python Discord bot this repository started as, kept unchanged for the record. It is not run or maintained. Karmafeed, at the repository root, replaces it.

The browser-driver binaries and saved server data from the original tree are left out.

> *"Async Reddit Scraper Bot that handles ALL types of reddit posts and brings them to your discord server."*

## What it did

| Command | Does |
| --- | --- |
| `*redinit` | creates `#reddit-feed` |
| `*redsub <sub>` / `*redunsub <sub>` | subscribe (checked against Reddit) / unsubscribe, per server |
| `*showsub` | lists subscriptions, 5 per page |
| `*reddit <sub> <listing> <limit>` | posts a listing now |
| `*redhook` | top of the day for every subscription, skipping posts already sent |

Every post type got its own treatment:

- **Text:** wrapped, drawn as PNG pages with Pillow (`src/PillowSheet.py`, `HelveticaMono.ttf`), uploaded to imgbb and shown as a paginated embed.
- **Video:** headless Firefox (arsenic + geckodriver) on redditsave for HD and SD files. Uploaded if under 7.9 MB, otherwise uploaded to Streamable through a scripted login.
- **Images:** embedded directly.
- **Known players and links:** posted bare, so Discord embeds them.

State lived in `reddit/<guild id>/`: a `subscriptions` file, plus the last 50 post ids per subreddit.

## Files

| File | |
| --- | --- |
| `red-bot.py` | the whole bot (discord.py, httpx, arsenic, BeautifulSoup) |
| `src/modules.py` | imports |
| `src/PillowSheet.py` | text-to-image helper (Apache-2.0, by Joni Larsen-Haikarainen) |
| `example.env` | the credentials it expected: Discord bot token, Reddit script app and account, Streamable login, imgbb key |
| `README-2021.md` | the original README (UTF-16) |
| `LICENSE` | the Unlicense, which covered this code |

It needed Python 3.7+, Firefox and the geckodriver binaries (only in `v2021`), and ran as `python3 red-bot.py` from this folder.
