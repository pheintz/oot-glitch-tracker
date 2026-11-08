/**
 * YouTube: WebSub push for tracked channels, the Data API backup poll, and video details.
 * docs/design.md, "Ingestion"; limits in config/limits.ts (youtube.*).
 */
import { XMLParser } from "fast-xml-parser";
import type { Env } from "../env.ts";
import type { RawItem } from "../generated/schemas.ts";
import { deriveSecret } from "./crypto.ts";
import { nowIso, pacificDay } from "./util.ts";

export const HUB_URL = "https://pubsubhubbub.appspot.com/subscribe";
/** Requested lease. The hub decides the real one and reports it on verification. */
export const LEASE_SECONDS = 864_000;
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
export const CHANNEL_ID = /^UC[0-9A-Za-z_-]{22}$/;
const API = "https://www.googleapis.com/youtube/v3";

export type Fetch = typeof fetch;

export const topicFor = (channelId: string) =>
  `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${channelId}`;
export const callbackFor = (env: Env, channelId: string) =>
  `${env.HOOKS_BASE_URL.replace(/\/+$/, "")}/hooks/websub?channel=${channelId}`;
export const uploadsPlaylist = (channelId: string) => `UU${channelId.slice(2)}`;
export const watchUrl = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;

export function websubSecret(env: Env, channelId: string): Promise<string> {
  if (!env.WEBSUB_SECRET_SEED) throw new Error("WEBSUB_SECRET_SEED is not set");
  return deriveSecret(env.WEBSUB_SECRET_SEED, `websub:${channelId}`);
}

/** Ask the hub to (un)subscribe; the hub then calls GET /hooks/websub to verify. Returns the HTTP status. */
export async function requestSubscription(
  env: Env,
  channelId: string,
  mode: "subscribe" | "unsubscribe" = "subscribe",
  fetcher: Fetch = fetch,
): Promise<number> {
  const body = new URLSearchParams({
    "hub.callback": callbackFor(env, channelId),
    "hub.topic": topicFor(channelId),
    "hub.verify": "async",
    "hub.mode": mode,
    "hub.secret": await websubSecret(env, channelId),
    "hub.lease_seconds": String(LEASE_SECONDS),
  });
  const res = await fetcher(HUB_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  return res.status;
}

export type FeedEntry = {
  videoId: string;
  channelId: string;
  title: string;
  authorName: string;
  published: string;
};

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });

/** Parse a WebSub notification (Atom). Deleted-entry notices and malformed entries are skipped. */
export function parseNotification(body: string): FeedEntry[] {
  let doc: { feed?: { entry?: unknown } };
  try {
    doc = xml.parse(body);
  } catch {
    return [];
  }
  const raw = doc.feed?.entry;
  const entries = (Array.isArray(raw) ? raw : raw ? [raw] : []) as Record<string, unknown>[];
  return entries.flatMap((e) => {
    const videoId = String(e["yt:videoId"] ?? "");
    const channelId = String(e["yt:channelId"] ?? "");
    const author = (e.author ?? {}) as Record<string, unknown>;
    const published = String(e.published ?? "");
    if (
      !VIDEO_ID.test(videoId) ||
      !CHANNEL_ID.test(channelId) ||
      Number.isNaN(Date.parse(published))
    ) {
      return [];
    }
    return [
      {
        videoId,
        channelId,
        title: String(e.title ?? ""),
        authorName: String(author.name ?? ""),
        published: nowIso(new Date(published)),
      },
    ];
  });
}

/** "PT1H2M3S" → 3723. */
export function parseDuration(iso: string | undefined): number | null {
  const m = iso ? /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso) : null;
  if (!m) return null;
  return (
    Number(m[1] ?? 0) * 86400 +
    Number(m[2] ?? 0) * 3600 +
    Number(m[3] ?? 0) * 60 +
    Number(m[4] ?? 0)
  );
}

export type Video = {
  id: string;
  channelId: string;
  channelTitle: string;
  title: string;
  description: string;
  publishedAt: string;
  durationS: number | null;
  hasCaptions: boolean | null;
  thumbnail: string | null;
};

type Thumbs = Record<string, { url?: string } | undefined> | undefined;
const bestThumb = (t: Thumbs) =>
  t?.maxres?.url ?? t?.high?.url ?? t?.medium?.url ?? t?.default?.url ?? null;

/** Count Data API units per Pacific-time day (docs/design.md, "Quota guard"). */
export async function addQuota(
  db: D1Database,
  units: number,
  searches = 0,
  now = new Date(),
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO quota (day, youtube_units, youtube_search) VALUES (?, ?, ?)
       ON CONFLICT (day) DO UPDATE SET youtube_units = youtube_units + excluded.youtube_units,
         youtube_search = youtube_search + excluded.youtube_search`,
    )
    .bind(pacificDay(now), units, searches)
    .run();
}

export class YouTubeApi {
  constructor(
    private readonly key: string,
    private readonly db: D1Database,
    private readonly fetcher: Fetch = fetch,
  ) {}

  private async get(
    path: string,
    params: Record<string, string>,
    units: number,
  ): Promise<Record<string, unknown>> {
    const url = new URL(`${API}/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set("key", this.key);
    const res = await this.fetcher(url.toString());
    await addQuota(this.db, units);
    if (!res.ok) throw new Error(`YouTube ${path} failed: ${res.status} ${await res.text()}`);
    return res.json();
  }

  /** Latest uploads of a channel (1 unit). Returns video IDs, newest first. */
  async recentUploads(channelId: string, max = 10): Promise<string[]> {
    const data = await this.get(
      "playlistItems",
      { part: "contentDetails", playlistId: uploadsPlaylist(channelId), maxResults: String(max) },
      1,
    );
    const items = (data.items ?? []) as { contentDetails?: { videoId?: string } }[];
    return items.flatMap((i) =>
      i.contentDetails?.videoId && VIDEO_ID.test(i.contentDetails.videoId)
        ? [i.contentDetails.videoId]
        : [],
    );
  }

  /** Details for up to 50 videos per call (1 unit per call). */
  async videos(ids: string[]): Promise<Video[]> {
    const out: Video[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      const batch = ids.slice(i, i + 50);
      const data = await this.get(
        "videos",
        { part: "snippet,contentDetails", id: batch.join(",") },
        1,
      );
      for (const v of (data.items ?? []) as Record<string, any>[]) {
        const s = v.snippet ?? {};
        out.push({
          id: String(v.id),
          channelId: String(s.channelId ?? ""),
          channelTitle: String(s.channelTitle ?? ""),
          title: String(s.title ?? ""),
          description: String(s.description ?? ""),
          publishedAt: nowIso(new Date(String(s.publishedAt ?? Date.now()))),
          durationS: parseDuration(v.contentDetails?.duration),
          hasCaptions:
            v.contentDetails?.caption === undefined ? null : v.contentDetails.caption === "true",
          thumbnail: bestThumb(s.thumbnails),
        });
      }
    }
    return out;
  }
}

/** A raw item from a WebSub entry (before details are fetched). */
export function entryToItem(e: FeedEntry, tracked: boolean): RawItem {
  return {
    source: "youtube",
    external_id: `yt:${e.videoId}`,
    url: watchUrl(e.videoId),
    title: e.title,
    author: {
      name: e.authorName || "YouTube channel",
      url: `https://www.youtube.com/channel/${e.channelId}`,
      source_handle: e.channelId,
    },
    published_at: e.published,
    media: { kind: "video", duration_s: null, thumbnail: null, has_captions: null },
    tracked_source: tracked,
  };
}

/** A raw item from full video details. */
export function videoToItem(v: Video, tracked: boolean): RawItem {
  return {
    source: "youtube",
    external_id: `yt:${v.id}`,
    url: watchUrl(v.id),
    title: v.title.slice(0, 500),
    text: v.description.slice(0, 20_000),
    author: {
      name: v.channelTitle || "YouTube channel",
      url: `https://www.youtube.com/channel/${v.channelId}`,
      source_handle: v.channelId,
    },
    published_at: v.publishedAt,
    media: {
      kind: "video",
      duration_s: v.durationS,
      thumbnail: v.thumbnail,
      has_captions: v.hasCaptions,
    },
    tracked_source: tracked,
  };
}

/** YouTube video ID from any common URL form, or null. */
export function videoIdFromUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  const parts = url.pathname.split("/").filter(Boolean);
  let id: string | undefined;
  if (host === "youtu.be") id = parts[0];
  else if (host === "youtube.com") {
    if (parts[0] === "watch") id = url.searchParams.get("v") ?? undefined;
    else if (["shorts", "live", "embed"].includes(parts[0] ?? "")) id = parts[1];
  }
  return id && VIDEO_ID.test(id) ? id : null;
}
