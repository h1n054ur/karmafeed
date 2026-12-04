import type { Context } from "hono";
import { type CommandInteraction, handleCommand } from "./commands";
import { verifyInteraction } from "./kit/verify";

/**
 * Discord's interactions endpoint: slash commands. Nothing is read before the Ed25519 signature verifies, and
 * replays older than five minutes are refused (the kit's verifier).
 */

const PING = 1;
const APPLICATION_COMMAND = 2;
const PONG = 1;

export async function handleInteraction(c: Context<{ Bindings: Env }>) {
  const publicKey = c.env.DISCORD_PUBLIC_KEY;
  if (!publicKey) {
    console.error({ msg: "interaction", outcome: "not-configured" });
    return c.json({ error: "not configured" }, 503);
  }
  const raw = await c.req.arrayBuffer();
  const ok = await verifyInteraction(
    publicKey,
    c.req.header("x-signature-ed25519"),
    c.req.header("x-signature-timestamp"),
    raw,
  );
  if (!ok) {
    console.warn({ msg: "interaction", outcome: "bad-signature" });
    return c.json({ error: "invalid request signature" }, 401);
  }
  let body: CommandInteraction;
  try {
    body = JSON.parse(new TextDecoder().decode(raw)) as CommandInteraction;
  } catch {
    return c.json({ error: "invalid JSON" }, 400);
  }
  if (body.type === PING) return c.json({ type: PONG });
  if (body.type !== APPLICATION_COMMAND || body.data?.name !== "feed")
    return c.json({ error: "unsupported interaction" }, 400);
  const response = await handleCommand(c.env, body);
  console.log({
    msg: "interaction",
    interaction: body.id,
    guild: body.guild_id,
    command: body.data.options?.[0]?.name,
    outcome: response.type === 5 ? "deferred" : "answered",
  });
  return c.json(response);
}
