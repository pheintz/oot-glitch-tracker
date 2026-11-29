/**
 * Everything the pages need, resolved once per build: sorted collections, lookups, and the
 * derived views (works-on-latest, discoverers, recently patched, ...).
 */
import { getCollection } from "astro:content";
import { compareVersions } from "../../../scripts/lib/content.ts";
import type { Evidence, FeedItem, Glitch, VersionsItem } from "../generated/schemas.ts";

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
};

let cached: Promise<SiteData> | undefined;

/** Cached for the build; rebuilt on every call in dev so content edits show up. */
export function siteData(): Promise<SiteData> {
  if (import.meta.env.DEV) return build();
  cached ??= build();
  return cached;
}

async function build(): Promise<SiteData> {
  const [g, e, f, v] = await Promise.all([
    getCollection("glitches"),
    getCollection("evidence"),
    getCollection("feed"),
    getCollection("versions"),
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
  return { glitches, versions, latest: versions.at(-1), feed, evidence, glitchById };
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
