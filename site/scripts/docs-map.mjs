// Adapted from GitNotify (site/scripts/docs-map.mjs): one route list drives the generated collection and the
// Starlight sidebar. Each entry: [route, source file in ../docs, sidebar label, page description].
export const sections = [
  ["Get started", [
    ["docs", "overview.md", "Introduction", "What Karmafeed is and how it works."],
    ["docs/start/install", "install.md", "Add Karmafeed to a server", "Install the app in your Discord server."],
    ["docs/start/first-feed", "first-feed.md", "Your first feed", "Follow a subreddit in a channel."],
  ]],
  ["Commands", [
    ["docs/commands/add", "feed-add.md", "/feed add", "Follow one or more subreddits in a channel."],
    ["docs/commands/remove", "feed-remove.md", "/feed remove", "Stop following one or more subreddits."],
    ["docs/commands/list", "feed-list.md", "/feed list", "See every feed in this server."],
    ["docs/commands/preview", "feed-preview.md", "/feed preview", "See a subreddit's newest post as a card."],
    ["docs/commands/settings", "feed-settings.md", "/feed settings", "Change a feed's filters."],
  ]],
  ["Posts", [
    ["docs/reference/posts", "posts.md", "What gets posted", "How each kind of Reddit post looks in Discord."],
    ["docs/reference/nsfw", "nsfw.md", "NSFW feeds", "How NSFW posts are handled."],
  ]],
  ["Privacy and permissions", [
    ["docs/reference/permissions", "permissions.md", "Permissions", "What Karmafeed asks for and why."],
    ["docs/reference/data", "data.md", "Data and deletion", "What Karmafeed stores and how to delete it."],
  ]],
  ["Help", [
    ["docs/reference/troubleshooting", "troubleshooting.md", "Troubleshooting", "When posts don't show up."],
    ["docs/reference/faq", "faq.md", "FAQ", "Common questions."],
  ]],
].map(([label, entries]) => ({
  label,
  pages: entries.map(([slug, source, label, description]) => ({ slug, source, label, description })),
}));

export const pages = sections.flatMap(({ pages }) => pages);

const routes = new Map(pages.map(({ slug, source }) => [source, `/${slug}/`]));
routes.set("README.md", "/docs/");

// Keep repository-relative Markdown links working on the forge. Rewrite them only in
// the rendered site, never in the authored docs or the generated Markdown.
export function remarkGuideLinks() {
  return (tree) => {
    function visit(node) {
      if ((node.type === "link" || node.type === "definition") && node.url) {
        const match = /^(?:\.\/)?([\w-]+\.md)([?#].*)?$/.exec(node.url);
        if (match) {
          const route = routes.get(match[1]);
          if (!route) throw new Error(`No site route for documentation link ${node.url}`);
          node.url = route + (match[2] || "");
        }
      }
      node.children?.forEach(visit);
    }
    visit(tree);
  };
}
