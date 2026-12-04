import { DurableObject } from "cloudflare:workers";
import { bodyChunks, moreCard, renderPost, textCard, type VideoMode } from "./cards";
import type { DiscordMessage } from "./discord/kit/message";
import { postWebhook, type SendResult } from "./discord/kit/send";
import { webhookUrl } from "./discord/store";
import { fetchXPost, xStatus } from "./external/x";
import { pauseChannel, recordSend, wasSent } from "./feeds";
import { fetchPictures, PICTURES_PER_MESSAGE, pictureSources } from "./images";
import { pagesFor, wantsPages } from "./pages";
import { type PostJob, USER_AGENT } from "./poll";
import { inlineImages } from "./reddit/inline";
import { DEFAULT_UPLOAD_LIMIT } from "./reddit/media";
import { streamableImport, streamableStatus, uploadFiles, uploadWithVideo } from "./video";

/**
 * Adapted from GitNotify src/discord/guild-do.ts @ e5d8c9b: one per Discord server, so that server's posts go out in
 * order and paced, and a 429 (or an outage) in one server never holds up another. GitNotify keeps "entity X changed"
 * marks and redraws from D1; Karmafeed keeps the posts themselves (new messages, never edits), oldest first. A video
 * waiting on Streamable goes to the back of the queue instead of holding up the rest.
 */

const DEBOUNCE_MS = 1000;
const PER_ALARM = 25;
/** How often a video waiting on Streamable is looked at again, and how long it may wait before giving up. */
const STREAMABLE_POLL_S = 15;
const STREAMABLE_MAX_MS = 15 * 60_000;
/** A SendResult status meaning "waiting on Streamable": the job goes to the back of the queue, not a pause. */
const PENDING = 202;
/** Room in the upload limit for the multipart envelope around the file. */
const UPLOAD_ENVELOPE = 256 * 1024;

export class GuildDO extends DurableObject<Env> {
  async enqueue(guildId: string, jobs: PostJob[]): Promise<void> {
    let seq = (await this.ctx.storage.get<number>("seq")) ?? 0;
    const entries: Record<string, unknown> = { guild: guildId };
    for (const job of jobs) entries[`p:${String(++seq).padStart(12, "0")}`] = job;
    entries.seq = seq;
    await this.ctx.storage.put(entries);
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + DEBOUNCE_MS);
  }

  override async alarm(): Promise<void> {
    const pending = await this.ctx.storage.list<PostJob>({ prefix: "p:", limit: PER_ALARM });
    let waitMs = 0;
    for (const [key, job] of pending) {
      const log = { msg: "post", guild: job.guildId, channel: job.channelId, post: job.post.id };
      try {
        const result = await deliver(this.env, job, log);
        if (result.outcome === "retry" && result.status === PENDING) {
          // Streamable is still processing: keep the job (with its shortcode) at the back of the queue.
          let seq = (await this.ctx.storage.get<number>("seq")) ?? 0;
          await this.ctx.storage.put({ seq: ++seq, [`p:${String(seq).padStart(12, "0")}`]: job });
          await this.ctx.storage.delete(key);
          continue;
        }
        if (result.outcome === "retry") {
          // Discord asked this server to slow down: the rest would hit the same wall, so wait and resume.
          waitMs = Math.max(1000, Math.ceil((result.after ?? 30) * 1000));
          break;
        }
      } catch (e) {
        console.error({ ...log, outcome: "error", error: String(e) });
        waitMs = 30_000;
        break;
      }
      await this.ctx.storage.delete(key);
    }
    const left = await this.ctx.storage.list<PostJob>({ prefix: "p:" });
    if (!left.size) return;
    // Only videos waiting on Streamable left: look again in a while, not every second.
    const onlyWaiting = [...left.values()].every((j) => j.streamable);
    await this.ctx.storage.setAlarm(
      Date.now() + (waitMs || (onlyWaiting ? STREAMABLE_POLL_S * 1000 : DEBOUNCE_MS)),
    );
  }
}

/**
 * Sends one post to one channel, once (the sends ledger survives retries and redeliveries). An external link then
 * goes out again as a bare URL, so Discord unfurls it (YouTube's player, imgur, Streamable; verified live): a
 * Components V2 card can't carry text Discord would unfurl. It has its own ledger entry, `<post id>:link`.
 */
export async function deliver(env: Env, job: PostJob, log: Record<string, unknown>): Promise<SendResult> {
  const url = await webhookUrl(env.DB, env.KARMAFEED_MASTER_KEY, job.guildId, job.channelId);
  if (!url) {
    console.warn({ ...log, outcome: "dropped", reason: "no-webhook" });
    return { outcome: "drop", status: 0, reason: "no-webhook" };
  }
  if (job.post.kind === "video") return deliverVideo(env, url, job, log);
  if (wantsPages(job.post) && !(await wasSent(env.DB, job.post.id, job.channelId))) {
    // A long text post as page images (the 2021 bot's idea, drawn in the Worker); native text if that isn't possible.
    // The pages hold the text without its picture links; the pictures follow the pages in the same gallery.
    const inline = inlineImages(job.post.text ?? "");
    const pngs = await pagesFor(env, { ...job.post, text: inline.text });
    if (pngs?.length) {
      const pages = pngs.map((bytes, n) => ({ name: `page-${n + 1}.png`, type: "image/png", bytes }));
      const room = Math.max(0, 10 - pages.length);
      const pictures = room
        ? await fetchPictures(
            inline.images.slice(0, room).map((url) => ({ url })),
            await uploadLimit(env.DB, job.guildId),
          )
        : [];
      const extra = pictures.filter((p) => "bytes" in p);
      const files = [...pages, ...extra];
      const media = [
        ...pages.map((p) => `attachment://${p.name}`),
        ...pictures.flatMap((p) => ("bytes" in p ? [`attachment://${p.name}`] : "url" in p ? [p.url] : [])),
      ];
      const card = renderPost(job.post, { blur: job.blur, media });
      const posted = await uploadFiles(url, card, files);
      if (posted.result.outcome === "sent")
        await recordSend(env.DB, job.post.id, job.channelId, posted.messageId);
      if (posted.result.outcome === "drop" && posted.result.reason === "unknown-webhook")
        await pauseChannel(env.DB, job.channelId);
      console.log({
        ...log,
        outcome: posted.result.outcome,
        status: posted.result.status,
        pages: pngs.length,
      });
      return posted.result;
    }
  }
  const sources = pictureSources(job.post);
  if (sources.length) {
    // Pictures go up with the card, so Discord holds its own copy and nothing breaks when Reddit deletes one. A
    // gallery over ten continues in a second message (its own ledger entry, so a retry resumes where it stopped).
    const limit = await uploadLimit(env.DB, job.guildId);
    let result: SendResult = { outcome: "sent", status: 0 };
    for (let start = 0; start < sources.length; start += PICTURES_PER_MESSAGE) {
      const key = start ? `${job.post.id}:more${start / PICTURES_PER_MESSAGE}` : job.post.id;
      if (await wasSent(env.DB, key, job.channelId)) continue;
      const part = sources.slice(start, start + PICTURES_PER_MESSAGE);
      const fetched = await fetchPictures(part, limit, start + 1);
      const shown = fetched
        .map((p, i) => ({ p, caption: part[i]?.caption }))
        .filter((x) => !("missing" in x.p));
      const files = shown.flatMap((x) => ("bytes" in x.p ? [x.p] : []));
      const media = shown.map((x) =>
        "bytes" in x.p ? `attachment://${x.p.name}` : "url" in x.p ? x.p.url : "",
      );
      const captions = shown.map((x) => x.caption);
      const body = start
        ? moreCard(
            job.post.subreddit,
            start + 1,
            start + part.length,
            sources.length,
            media,
            captions,
            job.blur,
          )
        : renderPost(job.post, { blur: job.blur, media, captions });
      if (start && !media.length) continue;
      const posted = files.length
        ? await uploadFiles(url, body, files)
        : await postWebhook(url, body as unknown as DiscordMessage);
      if (posted.result.outcome === "sent") await recordSend(env.DB, key, job.channelId, posted.messageId);
      if (posted.result.outcome === "drop" && posted.result.reason === "unknown-webhook")
        await pauseChannel(env.DB, job.channelId);
      console.log({
        ...log,
        part: start / PICTURES_PER_MESSAGE,
        outcome: posted.result.outcome,
        status: posted.result.status,
        uploaded: files.length,
        linked: media.length - files.length,
        missing: part.length - media.length,
      });
      result = posted.result;
      if (result.outcome !== "sent") return result;
    }
    return sendTextRest(env, url, job, log);
  }
  if (
    job.post.kind === "link" &&
    xStatus(job.post.url) &&
    !(await wasSent(env.DB, job.post.id, job.channelId))
  ) {
    const sent = await deliverX(env, url, job, log);
    if (sent) return sent;
  }
  // The kit's sender posts any JSON body; a post card adds a media gallery and the r/<sub> name to its message shape.
  const card = renderPost(job.post, { blur: job.blur });
  const first = await sendOnce(env, url, job, job.post.id, card as unknown as DiscordMessage, log);
  if (first.outcome !== "sent") return first;
  if (job.post.kind === "text" || job.post.kind === "poll") return sendTextRest(env, url, job, log);
  // A crosspost whose original couldn't be found still links what it shared, unless that is a Reddit thread.
  const shared =
    job.post.kind === "link" ||
    (job.post.kind === "crosspost" && !/^https:\/\/(www\.)?reddit\.com\//.test(job.post.url ?? ""));
  if (!shared || !job.post.url?.startsWith("https://")) return first;
  return sendLink(env, url, job, job.post.url, card.username, log);
}

/**
 * A video inside Discord: Streamable imports it from its v.redd.it link; once ready, its MP4 is uploaded with the card
 * when it fits the server's limit, else its link follows the card. The job remembers the shortcode.
 */
async function deliverVideo(
  env: Env,
  url: string,
  job: PostJob,
  log: Record<string, unknown>,
): Promise<SendResult> {
  const card = (video: VideoMode) => renderPost(job.post, { blur: job.blur, video });

  const limit = await uploadLimit(env.DB, job.guildId);
  const upload = async (videoUrl: string, extra: Record<string, unknown>) => {
    const posted = await uploadWithVideo(url, card("attached"), videoUrl);
    if (posted.result.outcome === "sent")
      await recordSend(env.DB, job.post.id, job.channelId, posted.messageId);
    if (posted.result.outcome === "drop" && posted.result.reason === "unknown-webhook")
      await pauseChannel(env.DB, job.channelId);
    console.log({ ...log, outcome: posted.result.outcome, status: posted.result.status, ...extra });
    return posted.result;
  };

  if (job.streamable) {
    const state = await streamableStatus(job.streamable.code);
    if (state.state === "working" && Date.now() - job.streamable.since < STREAMABLE_MAX_MS) {
      console.log({ ...log, outcome: "streamable-working", code: job.streamable.code });
      return { outcome: "retry", status: PENDING, after: STREAMABLE_POLL_S };
    }
    if (state.state === "ready") {
      // Streamable merged the sound: its MP4 (or 360p copy) goes up to Discord when it fits (permanent), else its link (90 days).
      const fits = state.files?.find((f) => f.bytes <= limit - UPLOAD_ENVELOPE);
      if (fits) return upload(fits.url, { via: "streamable", bytes: fits.bytes });
      // The 360p copy appears a little after Streamable reports "ready" (seen live: ~10 s later): wait for it.
      const hasMobile = (state.files?.length ?? 0) > 1;
      if (!hasMobile && Date.now() - job.streamable.since < STREAMABLE_MAX_MS) {
        console.log({ ...log, outcome: "streamable-waiting-mobile", code: job.streamable.code });
        return { outcome: "retry", status: PENDING, after: STREAMABLE_POLL_S };
      }
      const first = await sendOnce(
        env,
        url,
        job,
        job.post.id,
        card("linked") as unknown as DiscordMessage,
        log,
      );
      if (first.outcome !== "sent") return first;
      const link = `https://streamable.com/${job.streamable.code}`;
      return sendLink(env, url, job, link, `r/${job.post.subreddit}`, log);
    }
    console.warn({ ...log, outcome: "streamable-failed", code: job.streamable.code, state: state.state });
    return sendOnce(env, url, job, job.post.id, card("unavailable") as unknown as DiscordMessage, log);
  }

  if (await wasSent(env.DB, job.post.id, job.channelId)) return { outcome: "sent", status: 0 };
  // Streamable fetches the video from its v.redd.it link and merges its sound.
  const source = job.post.url?.startsWith("https://v.redd.it/") ? job.post.url : undefined;
  const code = source ? await streamableImport(env, source) : undefined;
  if (!code) {
    console.warn({ ...log, outcome: "no-video-source", limit });
    return sendOnce(env, url, job, job.post.id, card("unavailable") as unknown as DiscordMessage, log);
  }
  job.streamable = { code, since: Date.now() };
  console.log({ ...log, outcome: "streamable-import", code, limit });
  return { outcome: "retry", status: PENDING, after: STREAMABLE_POLL_S };
}

async function uploadLimit(db: D1Database, guildId: string): Promise<number> {
  const row = await db
    .prepare("SELECT upload_limit_bytes FROM discord_guilds WHERE guild_id = ?")
    .bind(guildId)
    .first<{ upload_limit_bytes: number }>();
  return row?.upload_limit_bytes ?? DEFAULT_UPLOAD_LIMIT;
}

/**
 * An X link with media: the post's text quoted in the card, and its video (the largest file that fits) or photos
 * uploaded with it, since Discord's own X preview often leaves the media out. Undefined when there's nothing to
 * upload, so the link goes out with Discord's preview as before.
 */
async function deliverX(env: Env, url: string, job: PostJob, log: Record<string, unknown>) {
  const x = await fetchXPost(job.post.url!);
  if (!x || (!x.photos.length && !x.videos.length)) return undefined;
  const quote = { by: `𝕏 ${x.name ? `${x.name} ` : ""}@${x.handle}`, text: x.text };
  const limit = (await uploadLimit(env.DB, job.guildId)) - UPLOAD_ENVELOPE;
  const record = async (
    posted: { result: SendResult; messageId?: string },
    extra: Record<string, unknown>,
  ) => {
    if (posted.result.outcome === "sent")
      await recordSend(env.DB, job.post.id, job.channelId, posted.messageId);
    console.log({
      ...log,
      source: "x",
      outcome: posted.result.outcome,
      status: posted.result.status,
      ...extra,
    });
    return posted.result;
  };
  for (const variant of x.videos[0] ?? []) {
    const head = await fetch(variant, { method: "HEAD", headers: { "user-agent": USER_AGENT } });
    const bytes = Number(head.headers.get("content-length"));
    if (!head.ok || !Number.isFinite(bytes) || bytes <= 0 || bytes > limit) continue;
    const card = renderPost(job.post, { blur: job.blur, media: ["attachment://video.mp4"], quote });
    return record(await uploadWithVideo(url, card, variant), { video: true, bytes });
  }
  if (!x.photos.length) return undefined;
  const pictures = (
    await fetchPictures(
      x.photos.slice(0, 4).map((u) => ({ url: u })),
      limit,
    )
  ).filter((p) => !("missing" in p));
  const files = pictures.flatMap((p) => ("bytes" in p ? [p] : []));
  if (!files.length) return undefined;
  const media = pictures.flatMap((p) =>
    "bytes" in p ? [`attachment://${p.name}`] : "url" in p ? [p.url] : [],
  );
  const card = renderPost(job.post, { blur: job.blur, media, quote });
  return record(await uploadFiles(url, card, files), { photos: files.length });
}

/** A long text post's body past the card, one message per chunk (each its own ledger entry), so nothing is cut off. */
async function sendTextRest(
  env: Env,
  url: string,
  job: PostJob,
  log: Record<string, unknown>,
): Promise<SendResult> {
  const chunks = bodyChunks(inlineImages(job.post.text ?? "").text);
  for (let i = 1; i < chunks.length; i++) {
    const card = textCard(job.post.subreddit, chunks[i]!, i + 1, chunks.length);
    const r = await sendOnce(env, url, job, `${job.post.id}:text${i}`, card as unknown as DiscordMessage, {
      ...log,
      part: `text${i}`,
    });
    if (r.outcome !== "sent") return r;
  }
  return { outcome: "sent", status: 200 };
}

/** The bare URL after a card, so Discord unfurls it into its player or preview. */
function sendLink(
  env: Env,
  url: string,
  job: PostJob,
  link: string,
  username: string,
  log: Record<string, unknown>,
): Promise<SendResult> {
  const bare = { content: link, username, allowed_mentions: { parse: [] } };
  return sendOnce(env, url, job, `${job.post.id}:link`, bare as unknown as DiscordMessage, {
    ...log,
    part: "link",
  });
}

async function sendOnce(
  env: Env,
  url: string,
  job: PostJob,
  key: string,
  body: DiscordMessage,
  log: Record<string, unknown>,
): Promise<SendResult> {
  if (await wasSent(env.DB, key, job.channelId)) {
    console.log({ ...log, outcome: "already-sent" });
    return { outcome: "sent", status: 0 };
  }
  const posted = await postWebhook(url, body);
  if (posted.result.outcome === "sent") await recordSend(env.DB, key, job.channelId, posted.messageId);
  if (posted.result.outcome === "drop" && posted.result.reason === "unknown-webhook")
    await pauseChannel(env.DB, job.channelId);
  console.log({ ...log, outcome: posted.result.outcome, status: posted.result.status });
  return posted.result;
}
