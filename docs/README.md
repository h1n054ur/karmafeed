# Karmafeed documentation

These Markdown files are the source of the documentation at https://karmafeed.app/docs/. Edit them here. The site in `site/` builds its Starlight pages from them, using the routes, sidebar labels and descriptions in `site/scripts/docs-map.mjs`.

- **Start here:** [Introduction](overview.md), [Add Karmafeed to a server](install.md), [Your first feed](first-feed.md)
- **Commands:** [/feed add](feed-add.md), [/feed remove](feed-remove.md), [/feed list](feed-list.md), [/feed preview](feed-preview.md), [/feed settings](feed-settings.md)
- **Reference:** [What gets posted](posts.md), [Permissions](permissions.md), [NSFW feeds](nsfw.md), [Data and deletion](data.md), [Troubleshooting](troubleshooting.md), [FAQ](faq.md)

Start each page with its `# Title` on the first line and no frontmatter, and link to other pages by their bare file name (such as `feed-add.md` or `faq.md#limits`). Update a page in the same change as the behaviour it describes.
