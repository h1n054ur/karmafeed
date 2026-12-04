# Permissions

Karmafeed asks for five permissions, the least it needs to post. It never asks for Administrator.

| Permission | Why |
| --- | --- |
| View Channel | To see the channels you choose for feeds. |
| Send Messages | To reply to commands and post. |
| Embed Links | So links in a post show their preview. |
| Attach Files | To upload pictures, videos and text pages. |
| Manage Webhooks | To create one webhook per feed channel, so posts appear under the subreddit's name and picture. |

If you limit a channel with permission overrides, Karmafeed needs **View Channel**, **Send Messages** and **Manage Webhooks** in each feed channel. When one is missing, `/feed add` says which.

## Who can manage feeds

`/feed add`, `/feed remove` and `/feed settings` need **Manage Server** or **Administrator**. `/feed list` and `/feed preview` are open to everyone. Server admins can narrow this further under **Server Settings → Integrations → Karmafeed**.

## What Karmafeed can't see

Karmafeed has no gateway connection and no message content intent. It can't read messages, members or voice. It only receives the slash commands people send it, each signed by Discord.
