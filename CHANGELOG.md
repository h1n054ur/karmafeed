# Changelog

Karmafeed release notes follow the [Keep a Changelog format](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - Unreleased

### Added

- Follow up to 10 subreddits per command in any channel, with `/feed add`, `/feed remove`, `/feed list`, `/feed preview` and `/feed settings`.
- Every new post as a native Discord card under the subreddit's name: pictures, galleries up to 20, video with sound, polls, crossposts, X posts with their media, and long text drawn as page images.
- New posts read from Reddit itself, with the Arctic Shift archive as the fallback, with each followed subreddit checked every minute.
- NSFW posts only in age-restricted channels, and only when a server turns them on.
- No message content, no gateway connection, five permissions and no pings.
