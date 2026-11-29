/**
 * Add `area:` to evidence files that don't have one (content/areas.yml; see scripts/lib/areas.ts).
 *
 *   npm run tag-areas -- [--dumps dumps/2026-11-28] [--set <evidence-or-video-id>=<area-slug> ...] [--dry-run]
 *
 * --dumps supplies ZSR pages (refs.enriched.json) and full video descriptions (dump.json) for
 * better matches. --set assigns an area by hand. Prints anything it couldn't place.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseDocument } from "yaml";
import { type Area, guessArea } from "./lib/areas.ts";
import { REPO_ROOT } from "./lib/schemas.ts";
import { loadYaml } from "./lib/yaml.ts";

const { values } = parseArgs({
  options: {
    dumps: { type: "string", multiple: true },
    set: { type: "string", multiple: true },
    "dry-run": { type: "boolean" },
    content: { type: "string" },
  },
});
const contentDir = values.content ? resolve(values.content) : join(REPO_ROOT, "content");
const areas = loadYaml(readFileSync(join(contentDir, "areas.yml"), "utf8")).data as Area[];
const slugs = new Set(areas.map((a) => a.slug));

// Context from screening dumps: ZSR page and full description per YouTube video ID.
const zsrPage = new Map<string, string>();
const description = new Map<string, string>();
for (const d of values.dumps ?? []) {
  const dir = resolve(d);
  const refsFile = join(dir, "refs.enriched.json");
  if (existsSync(refsFile)) {
    for (const r of JSON.parse(readFileSync(refsFile, "utf8")) as {
      id: string;
      source: string;
      page: string | null;
      youtube?: { description?: string } | null;
    }[]) {
      if (r.source === "zsr" && r.page && !zsrPage.has(r.id)) zsrPage.set(r.id, r.page);
      if (r.youtube?.description && !description.has(r.id))
        description.set(r.id, r.youtube.description);
    }
  }
  const dumpFile = join(dir, "dump.json");
  if (existsSync(dumpFile)) {
    for (const vs of Object.values(
      JSON.parse(readFileSync(dumpFile, "utf8")) as Record<
        string,
        { id: string; description: string }[]
      >,
    )) {
      for (const v of vs)
        if (v.description && !description.has(v.id)) description.set(v.id, v.description);
    }
  }
}

const manual = new Map<string, string>();
for (const s of values.set ?? []) {
  const [key = "", slug = ""] = s.split("=");
  if (!slugs.has(slug)) throw new Error(`--set ${s}: "${slug}" isn't an area in areas.yml`);
  manual.set(key.trim(), slug.trim());
}

const dir = join(contentDir, "evidence");
const counts: Record<string, number> = {};
const unplaced: string[] = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith(".yml"))) {
  const path = join(dir, file);
  const doc = parseDocument(readFileSync(path, "utf8"));
  const e = doc.toJS() as { id: string; url: string; title?: string; area?: string };
  const videoId = /[?&]v=([\w-]{11})/.exec(e.url)?.[1] ?? "";
  const forced = manual.get(e.id) ?? manual.get(videoId);
  if (e.area && !forced) {
    counts.kept = (counts.kept ?? 0) + 1;
    continue;
  }
  const guess = forced
    ? { slug: forced, how: "manual" as const }
    : guessArea(areas, {
        title: e.title,
        description: description.get(videoId),
        zsrPage: zsrPage.get(videoId),
      });
  if (!guess.slug) {
    unplaced.push(`${e.id}  ${videoId}  ${e.title ?? e.url}`);
    continue;
  }
  counts[guess.how ?? "?"] = (counts[guess.how ?? "?"] ?? 0) + 1;
  doc.set("area", guess.slug);
  if (!values["dry-run"]) writeFileSync(path, doc.toString({ lineWidth: 0 }));
}

console.log("placed by:", JSON.stringify(counts));
if (unplaced.length) {
  console.log(`\nnot placed (${unplaced.length}); assign with --set <id>=<area>:`);
  for (const u of unplaced) console.log(`  ${u}`);
}
