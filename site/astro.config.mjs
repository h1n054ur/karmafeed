// @ts-check
import starlight from "@astrojs/starlight";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { remarkGuideLinks, sections } from "./scripts/docs-map.mjs";

// Static pages plus the docs under /docs, built from ../docs by scripts/sync-docs.mjs.
// worker.ts serves dist/ and handles the redirects (www, docs., /add).
export default defineConfig({
  site: "https://karmafeed.app",
  trailingSlash: "always",
  markdown: { smartypants: false, remarkPlugins: [remarkGuideLinks] },
  vite: { plugins: [tailwindcss()] },
  integrations: [
    starlight({
      title: "Karmafeed",
      description: "Subreddit feeds for Discord, as native cards.",
      favicon: "/icon.png",
      disable404Route: true,
      customCss: ["./src/styles/starlight.css"],
      // The site's wordmark, and Home plus Add to Discord where the social icons go.
      components: {
        SiteTitle: "./src/components/docs/SiteTitle.astro",
        SocialIcons: "./src/components/docs/SocialIcons.astro",
      },
      sidebar: sections.map(({ label, pages }) => ({
        label,
        items: pages.map(({ label, slug }) => ({ label, slug })),
      })),
    }),
  ],
});
