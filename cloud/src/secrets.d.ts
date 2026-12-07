// Secrets are not in wrangler.jsonc, so `wrangler types` only sees them when a local .dev.vars exists. Declared here
// so the build typechecks the same way; at runtime any of them may still be unset, and the code checks before use.
interface Secrets {
  /** The bot's token: Discord REST only, never the gateway. */
  DISCORD_BOT_TOKEN: string;
  /** "v1:<base64 32 bytes>[,v2:…]": seals channel webhook tokens at rest. */
  KARMAFEED_MASTER_KEY: string;
  /** Bearer token for /admin/* operator tooling. */
  ADMIN_TOKEN: string;
  /** The free Streamable account that hosts videos too big for a server's Discord upload limit. */
  STREAMABLE_EMAIL: string;
  STREAMABLE_PASSWORD: string;
  /** The fetch service's address, where Reddit is read (reddit/reddit.ts). */
  FETCH_URL: string;
  /** The fetch service's client id and secret. */
  FETCH_ACCESS_ID: string;
  FETCH_ACCESS_SECRET: string;
  /** The operator channel's webhook: install, removal and daily digest cards (ops.ts). */
  OPS_WEBHOOK_URL: string;
}
interface Env extends Secrets {}
declare namespace Cloudflare {
  interface Env extends Secrets {}
}
