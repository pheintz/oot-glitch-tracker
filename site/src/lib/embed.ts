/**
 * Work out an official embed for an evidence URL. Nothing is loaded from the provider until the
 * visitor clicks (docs/design.md: embeds load on click, no third-party cookies before that).
 */
export type Embed =
  | { kind: "youtube"; videoId: string; start: number }
  | { kind: "twitch"; clip: string }
  | { kind: "x"; postId: string };

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const YT_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
const X_HOSTS = new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com"]);
const TWITCH_HOSTS = new Set(["twitch.tv", "www.twitch.tv", "m.twitch.tv"]);

/** "83", "83s", "1m23s", "1h2m3s" → seconds. */
export function parseYouTubeTime(t: string | null): number {
  if (!t) return 0;
  if (/^\d+$/.test(t)) return Number(t);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  if (!m || !t) return 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

export function embedFor(rawUrl: string, timestampS?: number | null): Embed | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);

  let videoId: string | undefined;
  if (host === "youtu.be") videoId = parts[0];
  else if (YT_HOSTS.has(host)) {
    if (parts[0] === "watch") videoId = url.searchParams.get("v") ?? undefined;
    else if (parts[0] === "shorts" || parts[0] === "live" || parts[0] === "embed")
      videoId = parts[1];
  }
  if (videoId && YT_ID.test(videoId)) {
    const start =
      timestampS ?? parseYouTubeTime(url.searchParams.get("t") ?? url.searchParams.get("start"));
    return { kind: "youtube", videoId, start };
  }

  let clip: string | undefined;
  if (host === "clips.twitch.tv") clip = parts[0];
  else if (TWITCH_HOSTS.has(host) && parts[1] === "clip") clip = parts[2];
  if (clip && /^[A-Za-z0-9_-]+$/.test(clip)) return { kind: "twitch", clip };

  // X's video-only player. It fills the frame, so it plays the top quality; the normal post embed
  // is capped at 550 px wide and picks 360p.
  const postId = X_HOSTS.has(host) && parts[1] === "status" ? parts[2] : undefined;
  if (postId && /^\d{1,20}$/.test(postId)) return { kind: "x", postId };

  return null;
}

/**
 * Still image for link previews and search engines (og:image, VideoObject thumbnailUrl). Only
 * crawlers fetch it: visitors' browsers never load it, so it doesn't break click-to-load.
 * YouTube only; X and Twitch don't publish a thumbnail URL we can build from the ID.
 */
export function thumbnailFor(embed: Embed | null): string | null {
  return embed?.kind === "youtube"
    ? `https://i.ytimg.com/vi/${encodeURIComponent(embed.videoId)}/hqdefault.jpg`
    : null;
}

/** The provider's own player URL, for VideoObject embedUrl. YouTube only, like thumbnailFor. */
export function playerUrlFor(embed: Embed | null): string | null {
  return embed?.kind === "youtube"
    ? `https://www.youtube.com/embed/${encodeURIComponent(embed.videoId)}`
    : null;
}
