import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { admin } from "./admin";
import { handleEvents } from "./discord/events";
import { handleInteraction } from "./discord/interactions";
import { checkGuilds, purgeRemoved } from "./discord/store";
import { purge } from "./feeds";
import { digest } from "./ops";
import { poll } from "./poll";
import { handleWork, type WorkJob } from "./work";

export { GuildDO } from "./guild-do";

const app = new Hono<{ Bindings: Env }>();

app.get("/", (c) => c.json({ service: "karmafeed", ok: true }));

app.post(
  "/discord/interactions",
  bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: "payload too large" }, 413) }),
  handleInteraction,
);

/** Discord Webhook Events: learns which servers install Karmafeed (APPLICATION_AUTHORIZED). */
app.post(
  "/discord/events",
  bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "payload too large" }, 413) }),
  handleEvents,
);

app.route("/admin", admin);

app.notFound((c) => c.json({ error: "not found" }, 404));

export const POLL_CRON = "* * * * *";

export default {
  fetch: app.fetch,
  queue: (batch, env, _ctx) => handleWork(batch, env),
  scheduled: (controller, env, ctx) =>
    ctx.waitUntil(
      controller.cron === POLL_CRON
        ? poll(env).then(() => undefined)
        : Promise.all([purge(env.DB), checkGuilds(env).then(() => purgeRemoved(env.DB))]).then(() =>
            digest(env),
          ),
    ),
} satisfies ExportedHandler<Env, WorkJob>;
