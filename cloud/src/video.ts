import { classify, type SendResult } from "./discord/kit/send";
import { USER_AGENT } from "./poll";
import { DEFAULT_UPLOAD_LIMIT } from "./reddit/media";

/**
 * Videos inside Discord, at no cost. Streamable imports a Reddit video by its v.redd.it link (a free account;
 * Streamable fetches the file and merges its sound). Its MP4 is streamed into a webhook upload when it fits the
 * server's limit, so Discord hosts it; otherwise its link, which Discord plays inline, is posted instead.
 */

/** Discord's per-file upload limit for a server's boost tier: level 2 raises it to 50 MB, level 3 to 100 MB. */
export function uploadLimitForTier(premiumTier: number): number {
  if (premiumTier >= 3) return 100 * 1024 * 1024;
  if (premiumTier === 2) return 50 * 1024 * 1024;
  return DEFAULT_UPLOAD_LIMIT;
}

/**
 * Posts `payload` through the webhook with the MP4 attached as `video.mp4`, streaming it from Reddit: it is never held
 * in memory (Workers have 128 MB; a boost-level-3 file can be 100 MB). The multipart body's length is known up front
 * (the envelope plus the file's own length), so Discord gets a normal Content-Length.
 */
export async function uploadWithVideo(
  webhookUrl: string,
  payload: Record<string, unknown>,
  videoUrl: string,
): Promise<{ result: SendResult; messageId?: string }> {
  const source = await fetch(videoUrl, { headers: { "user-agent": USER_AGENT } });
  const size = Number(source.headers.get("content-length"));
  if (!source.ok || !source.body || !Number.isFinite(size) || size <= 0) {
    await source.body?.cancel();
    // The signed URL expired or Reddit refused: nothing Discord can do about it, so it isn't retried as is.
    return { result: { outcome: "drop", status: source.status, reason: "video-unavailable" } };
  }
  const boundary = `karmafeed${crypto.randomUUID().replace(/-/g, "")}`;
  const enc = new TextEncoder();
  const head = enc.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n` +
      `${JSON.stringify({ ...payload, attachments: [{ id: 0, filename: "video.mp4" }] })}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="files[0]"; filename="video.mp4"\r\nContent-Type: video/mp4\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const { readable, writable } = new FixedLengthStream(head.byteLength + size + tail.byteLength);
  const pump = (async () => {
    const writer = writable.getWriter();
    await writer.write(head);
    writer.releaseLock();
    await source.body!.pipeTo(writable, { preventClose: true });
    const end = writable.getWriter();
    await end.write(tail);
    await end.close();
  })();

  const url = new URL(webhookUrl);
  url.searchParams.set("with_components", "true");
  url.searchParams.set("wait", "true");
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: readable,
  });
  await pump.catch(() => undefined);
  if (!res.ok) return { result: await classify(res) };
  const sent = (await res.json().catch(() => null)) as { id?: unknown } | null;
  return {
    result: { outcome: "sent", status: res.status },
    ...(typeof sent?.id === "string" ? { messageId: sent.id } : {}),
  };
}

const STREAMABLE = "https://api.streamable.com";

function streamableAuth(env: Env): string | undefined {
  if (!env.STREAMABLE_EMAIL || !env.STREAMABLE_PASSWORD) return undefined;
  return `Basic ${btoa(`${env.STREAMABLE_EMAIL}:${env.STREAMABLE_PASSWORD}`)}`;
}

/** Asks Streamable to fetch a video by URL; its shortcode, or undefined when that isn't possible. */
export async function streamableImport(env: Env, videoUrl: string): Promise<string | undefined> {
  const auth = streamableAuth(env);
  if (!auth) {
    console.warn({ msg: "streamable", outcome: "no-credentials" });
    return undefined;
  }
  const res = await fetch(`${STREAMABLE}/import?url=${encodeURIComponent(videoUrl)}`, {
    headers: { authorization: auth, "user-agent": USER_AGENT },
  });
  const data = (await res.json().catch(() => null)) as { shortcode?: unknown } | null;
  if (res.ok && typeof data?.shortcode === "string") return data.shortcode;
  // Why an import failed (credentials, Streamable's limits, a source it can't read) shows only in its status.
  console.warn({ msg: "streamable", outcome: "import-refused", status: res.status });
  return undefined;
}

/**
 * Streamable's processing state for a shortcode (2 ready, 3 failed, anything else still working), and when ready its
 * MP4s, largest first (the full one, then its 360p "mobile" copy, about 40% smaller), so the largest that fits the
 * server's limit can be uploaded to Discord instead of linked. The URLs are signed and expire in days.
 */
export async function streamableStatus(
  shortcode: string,
): Promise<{ state: "ready" | "failed" | "working"; files?: { url: string; bytes: number }[] }> {
  const res = await fetch(`${STREAMABLE}/videos/${encodeURIComponent(shortcode)}`, {
    headers: { "user-agent": USER_AGENT },
  });
  if (!res.ok) {
    await res.body?.cancel();
    return { state: res.status === 404 ? "failed" : "working" };
  }
  const data = (await res.json().catch(() => null)) as {
    status?: unknown;
    files?: Record<string, { url?: unknown; size?: unknown }>;
  } | null;
  if (data?.status === 3) return { state: "failed" };
  if (data?.status !== 2) return { state: "working" };
  const files: { url: string; bytes: number }[] = [];
  for (const key of ["mp4", "mp4-mobile"]) {
    const f = data.files?.[key];
    if (typeof f?.url !== "string" || typeof f.size !== "number") continue;
    files.push({ url: f.url.startsWith("//") ? `https:${f.url}` : f.url, bytes: f.size });
  }
  return { state: "ready", files };
}

/** Posts `payload` with small files attached (page images), as `files[n]`. Buffered: each file is a few hundred KB. */
export async function uploadFiles(
  webhookUrl: string,
  payload: Record<string, unknown>,
  files: { name: string; type: string; bytes: Uint8Array }[],
): Promise<{ result: SendResult; messageId?: string }> {
  const form = new FormData();
  form.append(
    "payload_json",
    JSON.stringify({ ...payload, attachments: files.map((f, id) => ({ id, filename: f.name })) }),
  );
  for (const [n, f] of files.entries())
    form.append(`files[${n}]`, new Blob([f.bytes], { type: f.type }), f.name);
  const url = new URL(webhookUrl);
  url.searchParams.set("with_components", "true");
  url.searchParams.set("wait", "true");
  const res = await fetch(url, { method: "POST", body: form });
  if (!res.ok) return { result: await classify(res) };
  const sent = (await res.json().catch(() => null)) as { id?: unknown } | null;
  return {
    result: { outcome: "sent", status: res.status },
    ...(typeof sent?.id === "string" ? { messageId: sent.id } : {}),
  };
}
