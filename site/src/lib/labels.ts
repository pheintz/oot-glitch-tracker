import type { Evidence, Glitch } from "../generated/schemas.ts";

export const SITE_NAME = "OoT Remake Glitch Tracker";
export const REPO_URL = "https://github.com/pheintz/oot-glitch-tracker";

export const STATUS: Record<Glitch["status"], { label: string; meaning: string }> = {
  rumored: {
    label: "Rumored",
    meaning: "Claimed in a post or video, not yet reproduced by a second person.",
  },
  reproduced: { label: "Reproduced", meaning: "At least two independent evidence items show it." },
  setup_known: { label: "Setup known", meaning: "A reliable written setup exists." },
  rta_viable: { label: "RTA viable", meaning: "Used or proposed in a real-time speedrun route." },
  patched: { label: "Patched", meaning: "No longer works on the latest version." },
  debunked: {
    label: "Debunked",
    meaning: "Shown to be fake, misattributed or an emulator artifact.",
  },
};

export const CATEGORY: Record<Glitch["category"], string> = {
  clip: "Clip",
  skip: "Skip",
  dupe: "Dupe",
  warp: "Warp",
  softlock: "Softlock",
  visual: "Visual",
  crash: "Crash",
  other: "Other",
};

export const AGE: Record<Glitch["age"], string> = {
  child: "Child",
  adult: "Adult",
  both: "Child or adult",
};

export const KIND: Record<Evidence["kind"], string> = {
  youtube: "YouTube",
  twitch_clip: "Twitch clip",
  discord: "Discord",
  bluesky: "Bluesky",
  reddit: "Reddit",
  src: "speedrun.com",
  x: "X",
  other: "Link",
};

const dateFmt = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** "6 Nov 2026" for a YYYY-MM-DD date or an ISO timestamp (shown in UTC). */
export function formatDate(value: string): string {
  const d = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  return Number.isNaN(d.getTime()) ? value : dateFmt.format(d);
}

/** 83 → "1:23", 3723 → "1:02:03". */
export function formatTimestamp(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Title for evidence that may only have an excerpt (Discord, Bluesky). */
export function evidenceTitle(e: Evidence): string {
  return e.title ?? (e.excerpt ? `“${e.excerpt}”` : e.url);
}
