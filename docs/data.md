# Data and deletion

Karmafeed stores only what it needs to run feeds, as IDs:

- the server ID, when it was added or removed, and who added it
- each feed: channel ID, subreddit, filters, and who added it
- one webhook per feed channel, its URL encrypted at rest
- the posts already seen and sent, so nothing is posted twice
- an audit log of feed changes

It never stores message content, usernames, pictures or videos.

| Data | Kept for |
| --- | --- |
| Seen and sent posts | 7 days |
| Audit log | 90 days |
| Everything about a server | 30 days after Karmafeed is removed from it |

Adding Karmafeed back within the 30 days picks up the server's feeds where they were.

To have a server's data deleted sooner, email [support@karmafeed.app](mailto:support@karmafeed.app) with the server ID. The full [privacy policy](https://karmafeed.app/privacy) has the details.
