import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { formatError, type Schemas, usefulErrors } from "./schemas.ts";
import { type LoadedYaml, loadYaml } from "./yaml.ts";

export type Issue = { file: string; line?: number; message: string };
export type Report = {
  errors: Issue[];
  warnings: Issue[];
  counts: {
    glitches: number;
    evidence: number;
    feedItems: number;
    versions: number;
    sources: number;
  };
  /**
   * The schema-valid objects, for consumers like the site's content loader. Only trust this
   * when `errors` is empty: invalid files are left out.
   */
  data: {
    glitches: Record<string, unknown>[];
    evidence: Record<string, unknown>[];
    feed: Record<string, unknown>[];
    versions: Record<string, unknown>[];
    areas: Record<string, unknown>[];
  };
};

// Shapes after schema validation. Only the fields the cross-file checks read.
type Glitch = {
  id: string;
  slug: string;
  name: string;
  aliases?: string[];
  status: string;
  versions: { version: string; works: boolean }[];
  patched_in: string | null;
  first_seen: string;
  evidence: string[];
  related?: string[];
};
type Evidence = { id: string; published_at: string; area?: string };
type Area = { slug: string; name: string; group: string; aliases?: string[] };
type FeedItem = { evidence: string; approved_at: string; glitch?: string };
type Version = { version: string; released: string };
type Source = { kind: string; handle: string; channel_id?: string };

type Loaded<T> = { file: string; yaml: LoadedYaml; data: T };

const IGNORED = new Set([".gitkeep"]);

/**
 * Validate everything under a content/ directory: each file against its schema, then the
 * links between files (IDs, versions, filenames). `contentDir` is a parameter so tests can
 * point it at a temp copy.
 */
export function validateContent(contentDir: string, schemas: Schemas): Report {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const rel = (abs: string) => join("content", relative(contentDir, abs)).split(sep).join("/");

  function load<T>(abs: string, schema: string): Loaded<T> | undefined {
    const file = rel(abs);
    const yaml = loadYaml(readFileSync(abs, "utf8"));
    if (yaml.errors.length > 0) {
      for (const e of yaml.errors) errors.push({ file, ...lineProp(e.line), message: e.message });
      return undefined;
    }
    const validate = schemas.validator(schema);
    if (!validate(yaml.data)) {
      for (const e of usefulErrors(validate.errors)) {
        errors.push({ file, ...lineProp(yaml.lineOf(e.instancePath)), message: formatError(e) });
      }
      return undefined;
    }
    return { file, yaml, data: yaml.data as T };
  }

  const at = (l: Loaded<unknown>, pointer: string, message: string): Issue => ({
    file: l.file,
    ...lineProp(l.yaml.lineOf(pointer)),
    message,
  });

  // ---- 1. Classify files; anything unexpected is an error (catches .yaml typos, stray files).
  const glitchFiles: string[] = [];
  const evidenceFiles: string[] = [];
  const feedFiles: string[] = [];
  for (const abs of walk(contentDir)) {
    const r = rel(abs);
    const name = basename(abs);
    if (IGNORED.has(name)) continue;
    if (/^content\/glitches\/[^/]+\.yml$/.test(r)) glitchFiles.push(abs);
    else if (/^content\/evidence\/[^/]+\.yml$/.test(r)) evidenceFiles.push(abs);
    else if (/^content\/feed\/[^/]+\.yml$/.test(r)) feedFiles.push(abs);
    else if (!["content/versions.yml", "content/sources.yml", "content/areas.yml"].includes(r)) {
      errors.push({
        file: r,
        message:
          "unexpected file in content/ (expected glitches/<slug>.yml, evidence/<id>.yml, feed/<YYYY-MM>.yml, versions.yml, sources.yml or areas.yml)",
      });
    }
  }

  // ---- 2. versions.yml and sources.yml
  const versions = new Map<string, Version>();
  let versionList: Version[] = [];
  const versionsPath = join(contentDir, "versions.yml");
  if (!exists(versionsPath)) {
    errors.push({
      file: "content/versions.yml",
      message: "missing; at least the launch version is required",
    });
  } else {
    const v = load<Version[]>(versionsPath, "versions");
    versionList = v?.data ?? [];
    v?.data.forEach((ver, i) => {
      if (versions.has(ver.version)) {
        errors.push(at(v, `/${i}/version`, `duplicate version "${ver.version}"`));
      }
      const prev = v.data[i - 1];
      if (
        prev &&
        (ver.released < prev.released || compareVersions(ver.version, prev.version) <= 0)
      ) {
        errors.push(
          at(
            v,
            `/${i}`,
            `versions must be listed oldest first ("${ver.version}" after "${prev.version}")`,
          ),
        );
      }
      versions.set(ver.version, ver);
    });
  }

  let sourceCount = 0;
  const sourcesPath = join(contentDir, "sources.yml");
  if (!exists(sourcesPath)) {
    errors.push({ file: "content/sources.yml", message: "missing; use [] for an empty list" });
  } else {
    const s = load<Source[]>(sourcesPath, "sources");
    const seen = new Set<string>();
    s?.data.forEach((src, i) => {
      for (const key of [
        `${src.kind}:${src.handle.toLowerCase()}`,
        src.channel_id && `channel:${src.channel_id}`,
      ]) {
        if (!key) continue;
        if (seen.has(key)) errors.push(at(s, `/${i}`, `duplicate source ${key}`));
        seen.add(key);
      }
    });
    sourceCount = s?.data.length ?? 0;
  }

  // ---- 2b. areas.yml (optional): slugs and aliases must be unique.
  let areaList: Area[] = [];
  const areaSlugs = new Set<string>();
  const areasPath = join(contentDir, "areas.yml");
  if (exists(areasPath)) {
    const a = load<Area[]>(areasPath, "areas");
    areaList = a?.data ?? [];
    const aliasOwner = new Map<string, string>();
    a?.data.forEach((area, i) => {
      if (areaSlugs.has(area.slug))
        errors.push(at(a, `/${i}/slug`, `duplicate area "${area.slug}"`));
      areaSlugs.add(area.slug);
      for (const alias of area.aliases ?? []) {
        const other = aliasOwner.get(alias);
        if (other) errors.push(at(a, `/${i}/aliases`, `alias "${alias}" is also used by ${other}`));
        aliasOwner.set(alias, area.slug);
      }
    });
  }

  // ---- 3. Evidence. Register every filename as an ID, even if invalid, so one bad evidence
  // file doesn't also show up as "missing evidence" in every glitch that cites it.
  const evidenceIds = new Set<string>();
  const evidence = new Map<string, Loaded<Evidence>>();
  for (const abs of evidenceFiles) {
    const stem = basename(abs, ".yml");
    evidenceIds.add(stem);
    const e = load<Evidence>(abs, "evidence");
    if (!e) continue;
    if (e.data.id !== stem)
      errors.push(at(e, "/id", `id "${e.data.id}" must match the filename (${stem}.yml)`));
    if (e.data.area && !areaSlugs.has(e.data.area)) {
      errors.push(at(e, "/area", `area "${e.data.area}" is not in content/areas.yml`));
    }
    evidence.set(e.data.id, e);
  }

  // ---- 4. Glitches
  const glitches: Loaded<Glitch>[] = [];
  const glitchIds = new Map<string, string>(); // id → file
  for (const abs of glitchFiles) {
    const stem = basename(abs, ".yml");
    const g = load<Glitch>(abs, "glitch");
    if (!g) continue;
    if (g.data.slug !== stem)
      errors.push(at(g, "/slug", `slug "${g.data.slug}" must match the filename (${stem}.yml)`));
    const clash = glitchIds.get(g.data.id);
    if (clash) errors.push(at(g, "/id", `id ${g.data.id} is already used by ${clash}`));
    glitchIds.set(g.data.id, g.file);
    glitches.push(g);
  }

  const referenced = new Set<string>();
  const names = new Map<string, string>(); // lowercased name/alias/slug → file
  for (const g of glitches) {
    const d = g.data;

    d.evidence.forEach((id, i) => {
      referenced.add(id);
      if (!evidenceIds.has(id))
        errors.push(at(g, `/evidence/${i}`, `evidence ${id} not found in content/evidence/`));
    });
    d.related?.forEach((id, i) => {
      if (id === d.id) errors.push(at(g, `/related/${i}`, "a glitch can't be related to itself"));
      else if (!glitchIds.has(id))
        errors.push(at(g, `/related/${i}`, `related glitch ${id} not found`));
    });

    const tested = new Set<string>();
    d.versions.forEach((v, i) => {
      if (!versions.has(v.version)) {
        errors.push(
          at(g, `/versions/${i}/version`, `version "${v.version}" is not in content/versions.yml`),
        );
      }
      if (tested.has(v.version))
        errors.push(at(g, `/versions/${i}/version`, `version "${v.version}" listed twice`));
      tested.add(v.version);
    });
    if (d.patched_in !== null) {
      if (!versions.has(d.patched_in)) {
        errors.push(
          at(g, "/patched_in", `patched_in "${d.patched_in}" is not in content/versions.yml`),
        );
      }
      const i = d.versions.findIndex((v) => v.version === d.patched_in && v.works);
      if (i >= 0)
        errors.push(
          at(g, `/versions/${i}/works`, `marked working on ${d.patched_in}, which is patched_in`),
        );
    }

    const dates = d.evidence.flatMap((id) => evidence.get(id)?.data.published_at ?? []).sort();
    if (dates[0] && dates[0] !== d.first_seen) {
      warnings.push(
        at(
          g,
          "/first_seen",
          `first_seen ${d.first_seen} differs from the earliest evidence (${dates[0]})`,
        ),
      );
    }

    for (const n of [d.slug, d.name, ...(d.aliases ?? [])]) {
      const key = n.toLowerCase();
      const other = names.get(key);
      if (other && other !== g.file)
        warnings.push(at(g, "", `name or alias "${n}" is also used by ${other}`));
      names.set(key, g.file);
    }
  }

  // ---- 5. Feed months
  let feedItems = 0;
  const feedList: FeedItem[] = [];
  const inFeed = new Map<string, string>(); // evidence id → file
  for (const abs of feedFiles) {
    const month = basename(abs, ".yml");
    const f = load<FeedItem[]>(abs, "feed-month");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      errors.push({ file: rel(abs), message: "feed files must be named <YYYY-MM>.yml" });
    }
    if (!f) continue;
    feedItems += f.data.length;
    feedList.push(...f.data);
    f.data.forEach((item, i) => {
      referenced.add(item.evidence);
      if (!item.approved_at.startsWith(month)) {
        errors.push(
          at(f, `/${i}/approved_at`, `approved_at ${item.approved_at} is not in ${month}`),
        );
      }
      if (!evidenceIds.has(item.evidence))
        errors.push(at(f, `/${i}/evidence`, `evidence ${item.evidence} not found`));
      const dup = inFeed.get(item.evidence);
      if (dup)
        errors.push(
          at(f, `/${i}/evidence`, `evidence ${item.evidence} is already in the feed (${dup})`),
        );
      inFeed.set(item.evidence, f.file);
      if (item.glitch) {
        const g = glitches.find((x) => x.data.id === item.glitch);
        if (!glitchIds.has(item.glitch))
          errors.push(at(f, `/${i}/glitch`, `glitch ${item.glitch} not found`));
        else if (g && !g.data.evidence.includes(item.evidence)) {
          // Normal for a few minutes: the feed batch can land before the glitch PR merges.
          warnings.push(at(f, `/${i}`, `${item.evidence} is not (yet) listed in ${g.file}`));
        }
      }
    });
  }

  for (const [id, e] of evidence) {
    if (!referenced.has(id))
      warnings.push(at(e, "", "evidence is not referenced by any glitch or feed item"));
  }

  return {
    errors,
    warnings,
    counts: {
      glitches: glitches.length,
      evidence: evidenceFiles.length,
      feedItems,
      versions: versions.size,
      sources: sourceCount,
    },
    data: {
      glitches: glitches.map((g) => g.data),
      evidence: [...evidence.values()].map((e) => e.data),
      feed: feedList,
      versions: versionList,
      areas: areaList,
    },
  };
}

/** Compare MAJOR.MINOR.PATCH strings numerically. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function lineProp(line: number | undefined): { line?: number } {
  return line === undefined ? {} : { line };
}

function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(abs);
    else yield abs;
  }
}
