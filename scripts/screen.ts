/**
 * Local video screening with the real review app (edge/review-app) and a local D1. No Cloudflare
 * account needed. Three steps:
 *
 *   npm run screen:build -- dumps/2026-11-28 [--refs refs.enriched.json]
 *       Merge a channel dump (worker/media/channel_dump.py) and optional enriched references
 *       (worker/media/enrich_videos.py, e.g. videos linked from zsr.gg) into candidates.json and
 *       review.md: Recommended, Optional, Excluded, each with a reason. Add
 *       --exclude <video id>=<reason> (repeatable) for uploads the checks can't catch, such as
 *       another game posted by a listed channel; they go to the Filtered tab with that reason.
 *       --titles <file> is a JSON object of video ID → English title for videos in other
 *       languages; the original title moves to the description.
 *   npm run screen:load -- dumps/2026-11-28
 *       Load the candidates into the local review database (recommended first; excluded ones go
 *       to the Filtered tab). Safe to re-run: existing decisions are kept.
 *   npm run screen            (http://localhost:8788/review/; keys: j/k, a, d, l, u, ?)
 *   npm run screen:publish -- dumps/2026-11-28 [--content <dir> to write somewhere else]
 *       Write every approved, not yet exported video to content/ (evidence + Latest entry, with
 *       the blurb you gave), validate, and mark it exported. Review the diff, then commit.
 *       Titles changed in the review app are used, and also updated on videos exported earlier.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RawItem } from "../edge/src/generated/schemas.ts";
import { retitleEvidence } from "./lib/retitle.ts";
import { REPO_ROOT } from "./lib/schemas.ts";
import { newId } from "./lib/ulid.ts";
import { useYoutubeVersions } from "./lib/youtube-versions.ts";

type Video = {
  id: string;
  /** Where the video is hosted; YouTube when missing (worker/media/x_dump.py sets "x"). */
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
  flags?: string[];
  start_s?: number | null;
  why?: string;
  /** The ZSR page that links this video, if any (used to pick its area on export). */
  zsr_page?: string | null;
  /** The X post this YouTube video stands in for (scripts/lib/youtube-versions.ts). */
  x_post?: string;
};
type Ref = {
  kind: string;
  id: string;
  source: string;
  page: string | null;
  section: string | null;
  trick: string | null;
  start_s?: number | null;
  youtube: {
    title: string | null;
    channel: string | null;
    channel_id: string | null;
    channel_url: string | null;
    published_at: string | null;
    duration_s: number | null;
    description: string;
    availability: string | null;
  } | null;
};

const LONG = 20 * 60;
const EDGE = join(REPO_ROOT, "edge");
const [command, dirArg, ...rest] = process.argv.slice(2);
if (!command || !dirArg) {
  console.error("usage: tsx scripts/screen.ts <build|load|publish> <dump dir> [--refs file]");
  process.exit(2);
}
const dir = resolve(dirArg);

// ---------------------------------------------------------------- build

function classify(
  dump: Record<string, Video[]>,
  refs: Ref[],
  /** Video ID → reason, for uploads the checks can't catch (another game, not the remake). */
  exclude: Map<string, string>,
) {
  const groups: Record<"recommended" | "optional" | "excluded", Video[]> = {
    recommended: [],
    optional: [],
    excluded: [],
  };
  const zsr = new Map<string, Ref>();
  for (const r of refs) if (r.source === "zsr" && !zsr.has(r.id)) zsr.set(r.id, r);
  const owner = new Set(refs.filter((r) => r.source === "owner pick").map((r) => r.id));
  const zsrNote = (id: string) => {
    const r = zsr.get(id);
    if (!r) return null;
    const trick = r.section && r.section !== r.trick ? `${r.section}: ${r.trick}` : r.trick;
    return `ZSR ${r.page?.replace("/oot2026/", "")}: ${trick}`;
  };
  const seen = new Set<string>();
  const put = (g: keyof typeof groups, v: Video, why: string) => {
    seen.add(v.id);
    groups[g].push({ ...v, why, zsr_page: zsr.get(v.id)?.page ?? null });
  };

  for (const [channel, videos] of Object.entries(dump)) {
    for (const v of videos) {
      const ids = [v.id, v.x_post ?? ""];
      const z = zsrNote(v.id);
      const long = (v.duration_s ?? 0) >= LONG;
      const excluded = exclude.get(v.id) ?? exclude.get(v.x_post ?? "");
      if (excluded) put("excluded", v, excluded);
      else if (/playthrough/i.test(v.title)) put("excluded", v, "playthrough VOD");
      else if (v.tab === "streams") put("excluded", v, "stream VOD");
      else if (long && !/oot|ocarina/i.test(`${v.title} ${v.description}`))
        put("excluded", v, "not OoT");
      // Only long uploads are VODs: a 20-second clip titled "... for 100%" is a trick for that category.
      else if (long) put("excluded", v, v.flags?.includes("run") ? "speedrun VOD" : "long video");
      else if (ids.some((id) => owner.has(id)))
        put("recommended", v, `owner pick${z ? `; ${z}` : ""}`);
      else if (/\(outdated\)/i.test(v.title))
        put("optional", v, `outdated setup${z ? `; ${z}` : ""}`);
      else if (/\b(potential|idea)\b/i.test(v.title)) put("optional", v, "untested idea");
      else if ((v.duration_s ?? 99) <= 5 && !z)
        put("optional", v, "very short clip (a curiosity, maybe not a trick)");
      else put("recommended", v, z ?? `${channel}: remake confirmed`);
    }
  }
  for (const r of refs) {
    if (seen.has(r.id) || r.kind !== "youtube") continue;
    const y = r.youtube;
    const start = refs.find((x) => x.id === r.id && x.start_s)?.start_s ?? null;
    const v: Video = {
      id: r.id,
      url: `https://www.youtube.com/watch?v=${r.id}`,
      title: y?.title ?? "(unavailable)",
      tab: "videos",
      channel: y?.channel ?? "?",
      channel_id: y?.channel_id ?? null,
      channel_url: y?.channel_url ?? null,
      published_at: y?.published_at ?? null,
      approx_date: null,
      duration_s: y?.duration_s ?? null,
      description: y?.description ?? "",
      start_s: start,
    };
    const z = zsrNote(r.id);
    const excluded = exclude.get(r.id);
    if (excluded) put("excluded", v, excluded);
    else if (!y || (y.availability && !["public", "unlisted"].includes(y.availability)))
      put("excluded", v, "unavailable");
    else if (owner.has(r.id)) put("recommended", v, `owner pick${z ? `; ${z}` : ""}`);
    else if ((v.duration_s ?? 0) >= LONG)
      put("optional", v, `long video${start ? `, starts at ${start}s` : ""}; ${z}`);
    else put("recommended", v, z ?? "linked source");
  }
  const newest = (a: Video, b: Video) =>
    (b.published_at ?? b.approx_date ?? "").localeCompare(a.published_at ?? a.approx_date ?? "");
  for (const g of [groups.recommended, groups.optional])
    g.sort((a, b) => a.channel.localeCompare(b.channel) || newest(a, b));
  return groups;
}

function build() {
  const versionsFile = join(dir, "youtube_versions.json");
  const dump = useYoutubeVersions(
    JSON.parse(readFileSync(join(dir, "dump.json"), "utf8")) as Record<string, Video[]>,
    existsSync(versionsFile)
      ? (JSON.parse(readFileSync(versionsFile, "utf8")) as Record<string, Video>)
      : {},
  );
  const refsPath = rest[rest.indexOf("--refs") + 1];
  const refs =
    rest.includes("--refs") && refsPath
      ? (JSON.parse(readFileSync(resolve(refsPath), "utf8")) as Ref[])
      : [];
  // --exclude <video id>=<reason>, repeatable.
  const exclude = new Map<string, string>();
  rest.forEach((a, i) => {
    if (a !== "--exclude") return;
    const [id = "", ...why] = (rest[i + 1] ?? "").split("=");
    if (!/^([\w-]{11}|\d{15,20})$/.test(id) || !why.join("=").trim())
      throw new Error(`--exclude ${rest[i + 1] ?? ""}: expected <video id>=<reason>`);
    exclude.set(id, why.join("=").trim());
  });
  const g = classify(dump, refs, exclude);
  if (rest.includes("--titles")) {
    const file = rest[rest.indexOf("--titles") + 1];
    if (!file) throw new Error("--titles needs a JSON file");
    const titles = JSON.parse(readFileSync(resolve(file), "utf8")) as Record<string, string>;
    for (const v of [...g.recommended, ...g.optional, ...g.excluded]) {
      const title = titles[v.id] ?? titles[v.x_post ?? ""];
      if (!title) continue;
      // An X post's title is just the start of its text, so it's already in the description.
      if (v.platform !== "x") v.description = `${v.title}\n\n${v.description}`;
      v.title = title;
    }
  }
  writeFileSync(
    join(dir, "candidates.json"),
    JSON.stringify({ Recommended: g.recommended, Optional: g.optional }, null, 2),
  );
  writeFileSync(join(dir, "excluded.json"), JSON.stringify(g.excluded, null, 2));

  const len = (s: number | null) =>
    s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "";
  const cell = (s: string) => s.replace(/\|/g, "\\|");
  let n = 0;
  const row = (v: Video) =>
    `| ${++n} | ${(v.published_at ?? `~${v.approx_date}`).slice(0, 10)} | ${cell(v.channel)} | [${cell(v.title)}](${v.url}${v.start_s ? `&t=${v.start_s}s` : ""}) | ${len(v.duration_s)} | ${cell(v.why ?? "")} |`;
  const table = ["| # | Date | Channel | Video | Length | Why |", "|---|---|---|---|---|---|"];
  const excludedByWhy = new Map<string, string[]>();
  for (const v of g.excluded)
    excludedByWhy.set(v.why ?? "", [
      ...(excludedByWhy.get(v.why ?? "") ?? []),
      `${v.channel}: ${v.title}`,
    ]);
  const md = [
    `# Screening list (${new Date().toISOString().slice(0, 10)})`,
    "",
    "Screen these in the local review app (`npm run screen`), or reply with numbers.",
    "",
    `## Recommended (${g.recommended.length})`,
    "",
    ...table,
    ...g.recommended.map(row),
    "",
    `## Optional (${g.optional.length})`,
    "",
    ...table,
    ...g.optional.map(row),
    "",
    `## Excluded (${g.excluded.length})`,
    "",
    ...[...excludedByWhy].map(
      ([why, list]) =>
        `- **${why}** (${list.length}): ${list.slice(0, 5).join("; ")}${list.length > 5 ? "; …" : ""}`,
    ),
    "",
  ];
  writeFileSync(join(dir, "review.md"), md.join("\n"));
  console.log(
    `recommended ${g.recommended.length}, optional ${g.optional.length}, excluded ${g.excluded.length} → ${join(dir, "review.md")}`,
  );
}

// ---------------------------------------------------------------- local D1 helpers

function d1(args: string[]): string {
  return execFileSync(
    "npx",
    ["wrangler", "d1", ...args, "--local", "-c", "wrangler.review.jsonc"],
    {
      cwd: EDGE,
      encoding: "utf8",
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}
/** cmd.exe needs a quoted argument when it has spaces; other shells get the argument as-is. */
const arg = (s: string) => (process.platform === "win32" ? `"${s}"` : s);
const sql = (v: unknown) =>
  v === null || v === undefined
    ? "NULL"
    : typeof v === "number"
      ? String(v)
      : `'${String(v).replace(/'/g, "''")}'`;

function load() {
  const cands = JSON.parse(readFileSync(join(dir, "candidates.json"), "utf8")) as Record<
    string,
    Video[]
  >;
  const excluded = existsSync(join(dir, "excluded.json"))
    ? (JSON.parse(readFileSync(join(dir, "excluded.json"), "utf8")) as Video[])
    : [];
  const now = `${new Date().toISOString().slice(0, 19)}Z`;
  const rows: string[] = [];
  const add = (v: Video, state: "inbox" | "filtered", score: number) => {
    const url = v.start_s ? `${v.url}&t=${v.start_s}s` : v.url;
    const source = v.platform ?? "youtube";
    const item: RawItem = {
      source,
      external_id: `${source === "x" ? "x" : "yt"}:${v.id}`,
      url,
      title: v.title.slice(0, 500),
      text: v.description.slice(0, 20000),
      author: {
        name: v.channel || "YouTube channel",
        ...(v.channel_url ? { url: v.channel_url } : {}),
        ...(v.channel_id ? { source_handle: v.channel_id } : {}),
      },
      published_at: v.published_at ?? `${v.approx_date ?? now.slice(0, 10)}T00:00:00Z`,
      media: { kind: "video", duration_s: v.duration_s, thumbnail: null, has_captions: null },
      tracked_source: true,
    };
    rows.push(
      `INSERT OR IGNORE INTO raw_items (id, source, external_id, url, title, author_name, author_handle, published_at, payload_json, tracked, submitted_by, submit_note, review_state, filter_reason, score, created_at, updated_at) VALUES (${[
        newId("ri"),
        source,
        item.external_id,
        url,
        item.title,
        item.author.name,
        v.channel_id,
        item.published_at,
        JSON.stringify(item),
        1,
        "screening",
        v.why ?? null,
        state,
        state === "filtered" ? (v.why ?? "excluded") : null,
        score,
        now,
        now,
      ]
        .map(sql)
        .join(", ")});`,
    );
  };
  // The owner's own picks sort first, then recommended, then optional.
  for (const v of cands.Recommended ?? [])
    add(v, "inbox", v.why?.startsWith("owner pick") ? 0.95 : 0.9);
  for (const v of cands.Optional ?? []) add(v, "inbox", 0.4);
  for (const v of excluded) add(v, "filtered", 0.1);

  d1(["migrations", "apply", "ogt"]);
  const file = join(dir, "screen-load.sql");
  writeFileSync(file, rows.join("\n"));
  d1(["execute", "ogt", "--file", arg(file)]);
  console.log(
    `loaded ${rows.length} videos (existing ones and their decisions are kept). Next: npm run screen`,
  );
}

// ---------------------------------------------------------------- publish

/** Titles changed in the review app after their video was exported: update those evidence files. */
function syncTitles() {
  const changedSince =
    "r.title_edited_at IS NOT NULL AND (r.title_exported_at IS NULL OR r.title_exported_at < r.title_edited_at) AND r.id IN (SELECT raw_item_id FROM feed_decisions WHERE published_commit = 'local-export')";
  const out = d1([
    "execute",
    "ogt",
    "--json",
    "--command",
    arg(`SELECT r.id, r.external_id, r.title FROM raw_items r WHERE ${changedSince}`),
  ]);
  const rows =
    (JSON.parse(out) as { results: { id: string; external_id: string; title: string }[] }[])[0]
      ?.results ?? [];
  if (rows.length === 0) return;
  const at = rest.indexOf("--content");
  const contentDir = resolve((at >= 0 && rest[at + 1]) || join(REPO_ROOT, "content"));
  for (const line of retitleEvidence(
    contentDir,
    new Map(rows.map((r) => [r.external_id, r.title])),
  ))
    console.log(`title ${line}`);
  d1([
    "execute",
    "ogt",
    "--command",
    arg(
      `UPDATE raw_items SET title_exported_at = title_edited_at WHERE id IN (${rows.map((r) => sql(r.id)).join(", ")})`,
    ),
  ]);
}

function publish() {
  d1(["migrations", "apply", "ogt"]);
  syncTitles();
  const out = d1([
    "execute",
    "ogt",
    "--json",
    "--command",
    arg(
      "SELECT d.id AS decision, r.external_id, r.title, r.title_edited_at, d.blurb FROM feed_decisions d JOIN raw_items r ON r.id = d.raw_item_id WHERE d.action = 'approve' AND d.published_commit IS NULL AND r.submitted_by = 'screening' ORDER BY d.decided_at",
    ),
  ]);
  const waiting =
    (
      JSON.parse(out) as {
        results: {
          decision: string;
          external_id: string;
          title: string | null;
          title_edited_at: string | null;
          blurb: string | null;
        }[];
      }[]
    )[0]?.results ?? [];
  const videoId = (r: { external_id: string }) => r.external_id.replace(/^(yt|x):/, "");
  // Include excluded videos too, in case one was approved from the Filtered tab.
  const cands = JSON.parse(readFileSync(join(dir, "candidates.json"), "utf8")) as Record<
    string,
    Video[]
  >;
  const excludedFile = join(dir, "excluded.json");
  const Excluded = existsSync(excludedFile)
    ? (JSON.parse(readFileSync(excludedFile, "utf8")) as Video[])
    : [];
  // The review inbox is shared by every loaded dump; this run only exports this folder's videos.
  const here = new Set([...Object.values(cands).flat(), ...Excluded].map((v) => v.id));
  const rows = waiting.filter((r) => here.has(videoId(r)));
  if (rows.length < waiting.length)
    console.log(
      `${waiting.length - rows.length} approved video(s) come from another dump folder; publish that one too.`,
    );
  if (rows.length === 0) {
    console.log("No approved videos waiting to be exported.");
    return;
  }
  const ids = rows.map(videoId);
  const blurbs = rows.flatMap((r) => (r.blurb ? ["--blurb", `${videoId(r)}=${r.blurb}`] : []));
  const edited = new Map(rows.flatMap((r) => (r.title_edited_at ? [[videoId(r), r.title]] : [])));
  for (const v of [...Object.values(cands).flat(), ...Excluded])
    v.title = edited.get(v.id) ?? v.title;
  const all = join(dir, "screen-export.json");
  writeFileSync(all, JSON.stringify({ ...cands, Excluded }, null, 2));
  execFileSync(
    "npx",
    [
      "tsx",
      "scripts/publish-dump.ts",
      "--dump",
      arg(all),
      "--pick",
      ids.join(","),
      ...blurbs.map(arg),
      ...rest.map(arg),
    ],
    {
      cwd: REPO_ROOT,
      stdio: "inherit",
      shell: process.platform === "win32",
    },
  );
  const mark = rows.map((r) => sql(r.decision)).join(", ");
  d1([
    "execute",
    "ogt",
    "--command",
    arg(
      `UPDATE feed_decisions SET published_commit = 'local-export' WHERE id IN (${mark}); UPDATE raw_items SET title_exported_at = title_edited_at WHERE id IN (SELECT raw_item_id FROM feed_decisions WHERE id IN (${mark}))`,
    ),
  ]);
  console.log(
    `\nExported ${rows.length} approved videos to content/. Check \`git diff\`, then commit.`,
  );
}

if (command === "build") build();
else if (command === "load") load();
else if (command === "publish") publish();
else {
  console.error(`unknown command ${command}`);
  process.exit(2);
}
