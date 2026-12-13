/**
 * Publish owner-approved videos from a channel dump (worker/media/channel_dump.py) to the Latest
 * feed: one evidence file per video plus a feed entry. It uses the same serializers as the edge
 * publisher, skips videos already in content/evidence, and validates content/ afterwards.
 * It writes files only; review the diff and commit separately.
 *
 *   npm run publish-dump -- --dump dumps/2026-11-28/dump.json --pick 1,3,5-7
 *   npm run publish-dump -- --dump ... --pick 2 --blurb "2=First sighting of the ledge clip."
 *
 * --pick takes shortlist numbers (as in shortlist.md) or video IDs (YouTube video or X post).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { RawItem } from "../edge/src/generated/schemas.ts";
import { appendFeed, evidenceFor, evidenceYaml } from "../edge/src/lib/content-files.ts";
import { type Area, guessArea } from "./lib/areas.ts";
import { validateContent } from "./lib/content.ts";
import { externalIdFromUrl } from "./lib/retitle.ts";
import { loadSchemas, REPO_ROOT } from "./lib/schemas.ts";
import { newId } from "./lib/ulid.ts";
import { loadYaml } from "./lib/yaml.ts";

type DumpVideo = {
  id: string;
  /** Where the video is hosted; YouTube when missing. */
  platform?: "youtube" | "x";
  url: string;
  title: string;
  tab: string;
  channel: string;
  channel_id: string | null;
  channel_url: string | null;
  published_at: string | null;
  approx_date: string | null;
  duration_s: number | null;
  description: string;
  /** Where the trick starts, when a source (e.g. a ZSR page) links to a timestamp. */
  start_s?: number | null;
  /** The ZSR page that links this video, if any. */
  zsr_page?: string | null;
};

const { values } = parseArgs({
  options: {
    dump: { type: "string" },
    pick: { type: "string" },
    blurb: { type: "string", multiple: true },
    content: { type: "string" },
  },
});
if (!values.dump || !values.pick) {
  console.error(
    "usage: npm run publish-dump -- --dump <dump.json> --pick 1,3,5-7 [--blurb N=text]",
  );
  process.exit(2);
}
const contentDir = values.content ?? join(REPO_ROOT, "content");

// Shortlist numbering = dump.json order (channels in order, videos newest first).
const dump = JSON.parse(readFileSync(values.dump, "utf8")) as Record<string, DumpVideo[]>;
const all = Object.values(dump).flat();

function picks(spec: string): DumpVideo[] {
  const out: DumpVideo[] = [];
  for (const part of spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    // IDs first: an X post ID is all digits and would otherwise look like a shortlist number.
    const byId = all.find((x) => x.id === part);
    if (byId) {
      out.push(byId);
      continue;
    }
    const range = /^(\d+)-(\d+)$/.exec(part);
    const nums = range
      ? Array.from(
          { length: Number(range[2]) - Number(range[1]) + 1 },
          (_, i) => Number(range[1]) + i,
        )
      : /^\d+$/.test(part)
        ? [Number(part)]
        : null;
    if (nums) {
      for (const n of nums) {
        const v = all[n - 1];
        if (!v) throw new Error(`no video #${n} in the dump (it has ${all.length})`);
        out.push(v);
      }
    } else throw new Error(`video ${part} isn't in the dump`);
  }
  return [...new Map(out.map((v) => [v.id, v])).values()];
}

/** Blurbs keyed by shortlist number or video ID: --blurb "3=text". */
const blurbs = new Map<string, string>();
for (const b of values.blurb ?? []) {
  const i = b.indexOf("=");
  if (i > 0) blurbs.set(b.slice(0, i).trim(), b.slice(i + 1).trim());
}

const existingUrls = new Set<string>();
const evidenceDir = join(contentDir, "evidence");
for (const f of existsSync(evidenceDir) ? readdirSync(evidenceDir) : []) {
  if (!f.endsWith(".yml")) continue;
  const data = loadYaml(readFileSync(join(evidenceDir, f), "utf8")).data as { url?: string } | null;
  const id = data?.url ? externalIdFromUrl(data.url) : null;
  if (id) existingUrls.add(id);
}

const areasFile = join(contentDir, "areas.yml");
const areas = existsSync(areasFile)
  ? (loadYaml(readFileSync(areasFile, "utf8")).data as Area[])
  : [];

const approvedAt = `${new Date().toISOString().slice(0, 19)}Z`;
const month = approvedAt.slice(0, 7);
const feedItems: { evidence: string; approved_at: string; blurb?: string }[] = [];
mkdirSync(evidenceDir, { recursive: true });

for (const v of picks(values.pick)) {
  const externalId = `${v.platform === "x" ? "x" : "yt"}:${v.id}`;
  if (existingUrls.has(externalId)) {
    console.log(`skip  ${v.id}  already published: ${v.title}`);
    continue;
  }
  const item: RawItem = {
    source: v.platform ?? "youtube",
    external_id: externalId,
    url: v.url,
    title: v.title,
    text: v.description,
    author: {
      name: v.channel,
      ...(v.channel_url ? { url: v.channel_url } : {}),
      ...(v.channel_id ? { source_handle: v.channel_id } : {}),
    },
    published_at: v.published_at ?? `${v.approx_date}T00:00:00Z`,
    media: { kind: "video", duration_s: v.duration_s, thumbnail: null, has_captions: null },
    tracked_source: true,
  };
  const evidence = evidenceFor(item, newId("ev"));
  if (v.start_s) evidence.timestamp_s = v.start_s;
  const area = guessArea(areas, {
    title: v.title,
    description: v.description,
    zsrPage: v.zsr_page,
  }).slug;
  if (area) evidence.area = area;
  writeFileSync(join(evidenceDir, `${evidence.id}.yml`), evidenceYaml(evidence));
  const number = String(all.indexOf(v) + 1);
  const blurb = blurbs.get(number) ?? blurbs.get(v.id);
  feedItems.push({ evidence: evidence.id, approved_at: approvedAt, ...(blurb ? { blurb } : {}) });
  console.log(`add   ${evidence.id}  #${number} ${v.channel}: ${v.title}`);
}

if (feedItems.length > 0) {
  mkdirSync(join(contentDir, "feed"), { recursive: true });
  const feedFile = join(contentDir, "feed", `${month}.yml`);
  const { text, added } = appendFeed(
    existsSync(feedFile) ? readFileSync(feedFile, "utf8") : null,
    feedItems,
  );
  writeFileSync(feedFile, text);
  console.log(`\n${added} feed entr${added === 1 ? "y" : "ies"} added to ${feedFile}`);
}

const report = validateContent(contentDir, loadSchemas());
for (const e of report.errors)
  console.error(`error  ${e.file}${e.line ? `:${e.line}` : ""}  ${e.message}`);
console.log(
  report.errors.length ? `content INVALID (${report.errors.length} errors)` : "content OK",
);
process.exit(report.errors.length ? 1 : 0);
