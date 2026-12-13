/**
 * A video posted on both X and YouTube plays from YouTube, which usually has the sharper copy.
 * youtube_versions.json (worker/media/youtube_match.py --use) maps X post IDs to those uploads.
 */
type Entry = {
  id: string;
  platform?: "youtube" | "x";
  /** Set on a YouTube video that stands in for an X post: that post's ID. */
  x_post?: string;
};

/** Swap each X post that has a YouTube version, and drop any second listing of that video. */
export function useYoutubeVersions<T extends Entry>(
  dump: Record<string, T[]>,
  versions: Record<string, T>,
): Record<string, T[]> {
  const standIns = new Set(Object.values(versions).map((v) => v.id));
  const used = new Set<string>();
  const out: Record<string, T[]> = {};
  for (const [channel, videos] of Object.entries(dump)) {
    out[channel] = videos.flatMap((v) => {
      const yt = v.platform === "x" ? versions[v.id] : undefined;
      if (!yt) return standIns.has(v.id) ? [] : [v];
      if (used.has(yt.id)) return [];
      used.add(yt.id);
      return [{ ...yt, x_post: v.id }];
    });
  }
  // A version whose X post isn't in this dump: keep the video's own listing.
  for (const [channel, videos] of Object.entries(dump))
    for (const v of videos)
      if (standIns.has(v.id) && !used.has(v.id)) {
        used.add(v.id);
        out[channel]?.push(v);
      }
  return out;
}
