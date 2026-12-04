// Serves the static site and the docs under /docs. www redirects to the bare domain, docs.karmafeed.app to /docs, and /add sends people to Discord's install screen
// with the bot's permissions filled in, so the button and any shared link stay one short URL.
const APEX = "https://karmafeed.app";
const INSTALL = `https://discord.com/oauth2/authorize?${new URLSearchParams({
  client_id: "847848941789904906",
  scope: "bot applications.commands",
  // View Channel, Send Messages, Embed Links, Attach Files, Manage Webhooks. Never Administrator.
  permissions: "536923136",
  integration_type: "0",
})}`;

type Env = { ASSETS: { fetch(request: Request): Promise<Response> } };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === "www.karmafeed.app") return Response.redirect(`${APEX}${url.pathname}${url.search}`, 301);
    if (url.hostname === "docs.karmafeed.app") {
      const path = url.pathname.replace(/^\/+|\/+$/g, "");
      return Response.redirect(`${APEX}/docs/${path ? `${path}/` : ""}${url.search}`, 301);
    }
    if (/^\/(add|invite)\/?$/.test(url.pathname)) return Response.redirect(INSTALL, 302);
    return env.ASSETS.fetch(request);
  },
};
