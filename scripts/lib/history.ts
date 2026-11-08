/**
 * A glitch's history from git: one event per commit that touched its file, following renames.
 * Every change to a glitch is a commit, so the git log is the glitch's history page
 * (docs/design.md, "Status lifecycle").
 *
 * Each commit's file is parsed as YAML and compared with the previous commit's, instead of
 * parsing diff lines, so reformatting or reordering keys doesn't produce false events.
 * The CI checkout needs full history (fetch-depth: 0); a shallow clone just gives fewer events.
 */
import { execFileSync } from "node:child_process";
import { parse } from "yaml";

export type Change =
  | { kind: "added"; status: string }
  | { kind: "status"; from: string; to: string }
  | { kind: "tested"; version: string; works: boolean; previously?: boolean }
  | { kind: "patched"; version: string | null; previously: string | null }
  | { kind: "renamed"; from: string; to: string }
  | { kind: "edited"; fields: string[] };

export type HistoryEvent = { sha: string; date: string; subject: string; changes: Change[] };

type Snapshot = Record<string, unknown> & {
  slug?: string;
  status?: string;
  patched_in?: string | null;
  versions?: { version: string; works: boolean }[];
};

/** Fields shown as their own change kinds; everything else is reported as "edited". */
const SPECIAL = new Set(["slug", "status", "patched_in", "versions", "updated"]);

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

export function glitchHistory(repoRoot: string, relPath: string): HistoryEvent[] {
  let log: string;
  try {
    log = git(repoRoot, [
      "log",
      "--follow",
      "--format=%x1e%H%x1f%aI%x1f%s",
      "--name-only",
      "--",
      relPath,
    ]);
  } catch {
    return []; // not a git checkout (e.g. a tarball build): no timeline
  }

  const commits = log
    .split("\x1e")
    .filter((block) => block.trim())
    .map((block) => {
      const [header = "", ...rest] = block.split("\n");
      const [sha = "", date = "", subject = ""] = header.split("\x1f");
      const path = rest.map((l) => l.trim()).find(Boolean) ?? relPath;
      return { sha, date, subject, path };
    })
    .reverse(); // oldest first

  const events: HistoryEvent[] = [];
  let prev: Snapshot | undefined;
  for (const c of commits) {
    let next: Snapshot | undefined;
    try {
      next = parse(git(repoRoot, ["show", `${c.sha}:${c.path}`])) as Snapshot;
    } catch {
      continue; // file deleted or unreadable in this commit
    }
    if (!next || typeof next !== "object") continue;
    const changes = diff(prev, next);
    if (changes.length > 0) events.push({ sha: c.sha, date: c.date, subject: c.subject, changes });
    prev = next;
  }
  return events;
}

export function diff(prev: Snapshot | undefined, next: Snapshot): Change[] {
  if (!prev) return [{ kind: "added", status: String(next.status) }];
  const changes: Change[] = [];

  if (prev.slug && next.slug && prev.slug !== next.slug) {
    changes.push({ kind: "renamed", from: prev.slug, to: next.slug });
  }
  if (prev.status !== next.status) {
    changes.push({ kind: "status", from: String(prev.status), to: String(next.status) });
  }

  const before = new Map((prev.versions ?? []).map((v) => [v.version, v.works]));
  for (const v of next.versions ?? []) {
    const old = before.get(v.version);
    if (old === undefined) changes.push({ kind: "tested", version: v.version, works: v.works });
    else if (old !== v.works) {
      changes.push({ kind: "tested", version: v.version, works: v.works, previously: old });
    }
  }

  const oldPatch = prev.patched_in ?? null;
  const newPatch = next.patched_in ?? null;
  if (oldPatch !== newPatch)
    changes.push({ kind: "patched", version: newPatch, previously: oldPatch });

  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  const edited = [...keys]
    .filter((k) => !SPECIAL.has(k) && JSON.stringify(prev[k]) !== JSON.stringify(next[k]))
    .sort();
  if (edited.length > 0) changes.push({ kind: "edited", fields: edited });

  return changes;
}
