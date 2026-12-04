# What gets posted

Each post is sent by a webhook named after its subreddit (for example `r/aww`), as a card with the title, author, flair and a button back to the post.

| Post | In Discord |
| --- | --- |
| Picture | Uploaded into the card. |
| Gallery | Up to 20 pictures, uploaded with their captions. |
| Video | Uploaded with sound when it fits the server's upload limit. Otherwise a smaller copy is uploaded, or the card links to it. |
| Text | Short text goes in the card. Long posts become clean page images, or continue across a few messages for scripts that can't be drawn. Pictures inside the text are uploaded too. |
| Poll | The question and its options, with a button to vote on Reddit. |
| Crosspost | The original post, with a note saying where it was crossposted from. |
| Link | The link with Discord's own preview. X posts show their text and media. |

Posts marked spoiler are blurred until clicked. Removed and spam posts that Reddit takes down quickly are skipped.

Karmafeed uploads media to Discord, which keeps its own copy. Karmafeed itself stores no pictures or videos.
