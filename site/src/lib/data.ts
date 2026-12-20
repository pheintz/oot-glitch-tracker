/**
 * Everything the pages need, resolved once per build: sorted collections, lookups, and the
 * derived views (works-on-latest, discoverers, recently patched, ...).
 */
import { getCollection } from "astro:content";
import { compareVersions } from "../../../scripts/lib/content.ts";
import type { AreasItem, Evidence, FeedItem, Glitch, VersionsItem } from "../generated/schemas.ts";

export type Works = "works" | "fails" | "untested";
export type FeedEntry = FeedItem & { item: Evidence; glitchEntry?: Glitch | undefined };
export type Discoverer = { name: string; url?: string | undefined; glitches: Glitch[] };

export type SiteData = {
  glitches: Glitch[]; // newest first_seen first
  versions: VersionsItem[]; // oldest first
  latest: VersionsItem | undefined;
  feed: FeedEntry[]; // newest approval first
  evidence: Map<string, Evidence>;
  glitchById: Map<string, Glitch>;
  areas: AreasItem[]; // in content/areas.yml order
};

let cached: Promise<SiteData> | undefined;

/** Cached for the build; rebuilt on every call in dev so content edits show up. */
export function siteData(): Promise<SiteData> {
  if (import.meta.env.DEV) return build();
  cached ??= build();
  return cached;
}

async function build(): Promise<SiteData> {
  const [g, e, f, v, a] = await Promise.all([
    getCollection("glitches"),
    getCollection("evidence"),
    getCollection("feed"),
    getCollection("versions"),
    getCollection("areas"),
  ]);
  const glitches = g.map((x) => x.data).sort((a, b) => b.first_seen.localeCompare(a.first_seen));
  const evidence = new Map(e.map((x) => [x.data.id, x.data]));
  const versions = v.map((x) => x.data).sort((a, b) => compareVersions(a.version, b.version));
  const glitchById = new Map(glitches.map((x) => [x.id, x]));
  // Newest approval first; within one batch (same approval time), newest video first.
  const published = (id: string) => evidence.get(id)?.published_at ?? "";
  const feed = f
    .map((x) => x.data)
    .sort(
      (a, b) =>
        b.approved_at.localeCompare(a.approved_at) ||
        published(b.evidence).localeCompare(published(a.evidence)),
    )
    .flatMap((item): FeedEntry[] => {
      const ev = evidence.get(item.evidence);
      // The validator guarantees the reference; this only satisfies the type checker.
      return ev
        ? [
            {
              ...item,
              item: ev,
              glitchEntry: item.glitch ? glitchById.get(item.glitch) : undefined,
            },
          ]
        : [];
    });
  const areaOrder = new Map(a.map((x, i) => [x.id, i]));
  const areas = a.map((x) => x.data);
  areas.sort((x, y) => (areaOrder.get(x.slug) ?? 0) - (areaOrder.get(y.slug) ?? 0));
  return { glitches, versions, latest: versions.at(-1), feed, evidence, glitchById, areas };
}

export function worksOn(g: Glitch, version: string | undefined): Works {
  const t = version ? g.versions.find((x) => x.version === version) : undefined;
  return t ? (t.works ? "works" : "fails") : "untested";
}

export function evidenceFor(data: SiteData, g: Glitch): Evidence[] {
  return g.evidence
    .flatMap((id) => data.evidence.get(id) ?? [])
    .sort((a, b) => a.published_at.localeCompare(b.published_at));
}

/** Released date of the version a glitch was patched in, for "recently patched". */
export function patchedDate(data: SiteData, g: Glitch): string | undefined {
  return g.patched_in ? data.versions.find((v) => v.version === g.patched_in)?.released : undefined;
}

export function recentlyDiscovered(data: SiteData, n: number): Glitch[] {
  return data.glitches.filter((g) => g.status !== "debunked").slice(0, n);
}

export function recentlyPatched(data: SiteData, n: number): Glitch[] {
  return data.glitches
    .filter((g) => g.patched_in !== null)
    .sort((a, b) => (patchedDate(data, b) ?? "").localeCompare(patchedDate(data, a) ?? ""))
    .slice(0, n);
}

/** Glitches that failed on an earlier tested version and work on this one. */
export function startedWorkingIn(data: SiteData, version: string): Glitch[] {
  return data.glitches.filter((g) => {
    const here = g.versions.find((t) => t.version === version);
    return (
      here?.works === true &&
      g.versions.some((t) => !t.works && compareVersions(t.version, version) < 0)
    );
  });
}

/** Everyone credited with a discovery (debunked glitches excluded), most discoveries first. */
export function discoverers(data: SiteData): Discoverer[] {
  const people = new Map<string, Discoverer>();
  for (const g of [...data.glitches].reverse()) {
    if (g.status === "debunked") continue;
    for (const p of g.discovered_by) {
      const key = p.name.toLowerCase();
      const d = people.get(key) ?? { name: p.name, url: p.url, glitches: [] };
      d.url ??= p.url;
      d.glitches.push(g);
      people.set(key, d);
    }
  }
  return [...people.values()].sort(
    (a, b) => b.glitches.length - a.glitches.length || a.name.localeCompare(b.name),
  );
}

export type AreaGroup = {
  group: AreasItem["group"] | "unsorted";
  label: string;
  areas: { area: AreasItem | null; videos: Evidence[] }[];
};

const GROUP_LABEL: Record<AreaGroup["group"], string> = {
  overworld: "Overworld",
  dungeon: "Dungeons",
  boss: "Bosses",
  general: "Techniques & general",
  unsorted: "Not sorted yet",
};

/** An area's own page (src/pages/areas/[slug].astro). */
export const areaPath = (area: Pick<AreasItem, "slug">) => `/areas/${area.slug}/`;

/** A video's own page (src/pages/videos/[id].astro). */
export const videoPath = (ev: Pick<Evidence, "id">) => `/videos/${ev.id}/`;

/** When each video first appeared on the site (its Latest entry), by evidence ID. */
export function addedAt(data: SiteData): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of data.feed) {
    const prev = out.get(e.item.id);
    if (!prev || e.approved_at < prev) out.set(e.item.id, e.approved_at);
  }
  return out;
}

/** Every published video grouped by area (content/areas.yml), A–Z within an area. Empty areas are left out. */
export function videosByArea(data: SiteData): AreaGroup[] {
  const byArea = new Map<string, Evidence[]>();
  const unsorted: Evidence[] = [];
  for (const ev of data.evidence.values()) {
    if (ev.area) byArea.set(ev.area, [...(byArea.get(ev.area) ?? []), ev]);
    else unsorted.push(ev);
  }
  const byTitle = (x: Evidence, y: Evidence) =>
    (x.title ?? x.excerpt ?? "").localeCompare(y.title ?? y.excerpt ?? "");
  const groups: AreaGroup[] = (["overworld", "dungeon", "boss", "general"] as const).map(
    (group) => ({
      group,
      label: GROUP_LABEL[group],
      areas: data.areas
        .filter((x) => x.group === group && byArea.has(x.slug))
        .sort((x, y) => x.name.localeCompare(y.name))
        .map((area) => ({ area, videos: (byArea.get(area.slug) ?? []).sort(byTitle) })),
    }),
  );
  if (unsorted.length)
    groups.push({
      group: "unsorted",
      label: GROUP_LABEL.unsorted,
      areas: [{ area: null, videos: unsorted.sort(byTitle) }],
    });
  return groups.filter((g) => g.areas.length > 0);
}
