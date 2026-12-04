// Adapted from GitNotify src/discord/admin.ts and commands.ts @ e5d8c9b: the admin bearer check and command rate limit.
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ux = new Uint8Array(x);
  const uy = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < ux.length; i++) diff |= (ux[i] ?? 0) ^ (uy[i] ?? 0);
  return diff === 0;
}

/** Per server and person: a few /setup, /github connect and /link a minute, so nobody can hammer Discord through us. */
export async function tooFast(env: Env, what: string, guildId: string, userId: string): Promise<boolean> {
  if (!env.RL_COMMANDS) return false;
  const { success } = await env.RL_COMMANDS.limit({ key: `${what}:${guildId}:${userId}` });
  return !success;
}
