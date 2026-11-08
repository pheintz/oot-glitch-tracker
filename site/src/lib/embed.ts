/**
 * Work out an official embed for an evidence URL. Nothing is loaded from the provider until the
 * visitor clicks (docs/design.md: embeds load on click, no third-party cookies before that).
 */
export type Embed =
  | { kind: "youtube"; videoId: string; start: number }
  | { kind: "twitch"; clip: string };

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const YT_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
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

  return null;
}
