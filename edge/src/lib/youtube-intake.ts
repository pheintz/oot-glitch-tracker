/**
 * YouTube jobs that run outside a webhook: enrich new videos with details, the hourly backup poll
 * of tracked channels' uploads, and WebSub lease renewal (docs/design.md, "Ingestion").
 */
import type { Env } from "../env.ts";
import { ingest, updatePayload } from "./items.ts";
import { nowIso } from "./util.ts";
import { type Fetch, requestSubscription, videoToItem, YouTubeApi } from "./youtube.ts";

/** Channels polled per cron run. Each costs 1–2 subrequests and 1–2 quota units. */
export const POLL_BATCH = 10;
/** Leases renewed per nightly run. */
export const RENEW_BATCH = 20;
/** Renew anything expiring within this window (docs/design.md: "within 48 h"). */
export const RENEW_WITHIN_MS = 48 * 3600 * 1000;

/** Fill in title, description, duration and captions for videos already in raw_items. */
export async function enrichVideos(
  env: Env,
  videoIds: string[],
  fetcher: Fetch = fetch,
): Promise<number> {
  if (!env.YOUTUBE_API_KEY || videoIds.length === 0) return 0;
  const api = new YouTubeApi(env.YOUTUBE_API_KEY, env.DB, fetcher);
  let updated = 0;
  for (const v of await api.videos(videoIds)) {
    const row = await env.DB.prepare("SELECT id, tracked FROM raw_items WHERE external_id = ?")
      .bind(`yt:${v.id}`)
      .first<{ id: string; tracked: number }>();
    if (!row) continue;
    await updatePayload(env.DB, row.id, videoToItem(v, row.tracked === 1));
    updated++;
  }
  return updated;
}

/**
 * Backup poll: the latest uploads of the least recently polled tracked channels. Catches pushes
 * the hub missed. Only videos not already in raw_items cost a details call.
 */
export async function pollUploads(
  env: Env,
  fetcher: Fetch = fetch,
  now = new Date(),
): Promise<{ channels: number; added: number }> {
  if (!env.YOUTUBE_API_KEY) return { channels: 0, added: 0 };
  const api = new YouTubeApi(env.YOUTUBE_API_KEY, env.DB, fetcher);
  const { results: channels } = await env.DB.prepare(
    `SELECT channel_id FROM sources WHERE kind = 'youtube' AND active = 1 AND channel_id IS NOT NULL
     ORDER BY last_polled_at IS NOT NULL, last_polled_at LIMIT ?`,
  )
    .bind(POLL_BATCH)
    .all<{ channel_id: string }>();

  let added = 0;
  for (const { channel_id } of channels) {
    try {
      const ids = await api.recentUploads(channel_id, 10);
      const fresh: string[] = [];
      for (const id of ids) {
        const seen = await env.DB.prepare("SELECT 1 AS x FROM raw_items WHERE external_id = ?")
          .bind(`yt:${id}`)
          .first();
        if (!seen) fresh.push(id);
      }
      for (const v of await api.videos(fresh)) {
        if ((await ingest(env.DB, videoToItem(v, true))).created) added++;
      }
    } catch (err) {
      console.error("youtube poll failed", channel_id, err);
    }
    await env.DB.prepare(
      "UPDATE sources SET last_polled_at = ? WHERE kind = 'youtube' AND channel_id = ?",
    )
      .bind(nowIso(now), channel_id)
      .run();
  }
  return { channels: channels.length, added };
}

/** Re-subscribe tracked channels whose lease is missing or expires within 48 h. */
export async function renewSubscriptions(
  env: Env,
  fetcher: Fetch = fetch,
  now = new Date(),
): Promise<number> {
  if (!env.WEBSUB_SECRET_SEED) return 0;
  const cutoff = nowIso(new Date(now.getTime() + RENEW_WITHIN_MS));
  const { results } = await env.DB.prepare(
    `SELECT channel_id FROM sources WHERE kind = 'youtube' AND active = 1 AND channel_id IS NOT NULL
       AND (websub_expires_at IS NULL OR websub_expires_at < ?) LIMIT ?`,
  )
    .bind(cutoff, RENEW_BATCH)
    .all<{ channel_id: string }>();
  let requested = 0;
  for (const { channel_id } of results) {
    const status = await requestSubscription(env, channel_id, "subscribe", fetcher);
    if (status === 202 || status === 204) requested++;
    else console.error("websub subscribe failed", channel_id, status);
  }
  return requested;
}
