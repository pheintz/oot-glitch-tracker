/** Find and retitle evidence files by the video they link to. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";

/** The review database's external_id for a YouTube or X URL ("yt:<id>", "x:<id>"), or null. */
export function externalIdFromUrl(url: string): string | null {
  const yt = /[?&]v=([\w-]{11})/.exec(url)?.[1];
  if (yt) return `yt:${yt}`;
  const post = /\/\/(?:www\.)?(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/.exec(url)?.[1];
  return post ? `x:${post}` : null;
}

/** Set the title of every evidence file listed in `titles` (external_id → title). */
export function retitleEvidence(contentDir: string, titles: Map<string, string>): string[] {
  const dir = join(contentDir, "evidence");
  const changed: string[] = [];
  if (titles.size === 0 || !existsSync(dir)) return changed;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".yml")) continue;
    const doc = parseDocument(readFileSync(join(dir, f), "utf8"));
    const id = externalIdFromUrl(String(doc.get("url") ?? ""));
    const title = id ? titles.get(id) : undefined;
    if (!title || doc.get("title") === title) continue;
    changed.push(`${f}: ${String(doc.get("title"))} → ${title}`);
    doc.set("title", title);
    writeFileSync(join(dir, f), doc.toString({ lineWidth: 0 }));
  }
  return changed;
}
