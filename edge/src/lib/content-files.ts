/**
 * Build and serialize the YAML files the publisher writes into content/. Everything is validated
 * with the generated Zod schemas, plus the ajv-only rules that matter here (evidence needs a title,
 * or an excerpt for posts), before it leaves the Worker. CI re-validates everything with ajv.
 */
import { Document, isSeq, parse, parseDocument, YAMLSeq } from "yaml";
import {
  type Evidence,
  evidenceSchema,
  type FeedItem,
  feedItemSchema,
  type Glitch,
  glitchSchema,
  type RawItem,
  type SourcesItem,
  sourcesItemSchema,
} from "../generated/schemas.ts";
import { excerpt } from "./util.ts";

const KIND: Record<RawItem["source"], Evidence["kind"]> = {
  youtube: "youtube",
  twitch: "twitch_clip",
  discord: "discord",
  bluesky: "bluesky",
  reddit: "reddit",
  src: "src",
  x: "x",
  submit: "other",
};

const POSTS = new Set<Evidence["kind"]>(["discord", "bluesky"]);
const STRINGIFY = { lineWidth: 0 } as const;

export const evidencePath = (id: string) => `content/evidence/${id}.yml`;
export const glitchPath = (slug: string) => `content/glitches/${slug}.yml`;
export const feedPath = (month: string) => `content/feed/${month}.yml`;
export const SOURCES_PATH = "content/sources.yml";

/** Evidence for an approved raw item, in schema key order. */
export function evidenceFor(item: RawItem, id: string): Evidence {
  const kind = KIND[item.source];
  const e: Record<string, unknown> = { id, kind, url: item.url };
  if (POSTS.has(kind)) e.excerpt = excerpt(item.text || item.title || "(no text)", 280);
  else e.title = (item.title || item.url).slice(0, 300);
  e.author = item.author.url
    ? { name: item.author.name, url: item.author.url }
    : { name: item.author.name };
  e.published_at = item.published_at;
  e.game_version = null;
  return checkEvidence(e);
}

export function checkEvidence(e: unknown): Evidence {
  const ev = evidenceSchema.parse(e);
  if (POSTS.has(ev.kind) ? !ev.excerpt : !ev.title) {
    throw new Error(`evidence ${ev.id}: ${POSTS.has(ev.kind) ? "excerpt" : "title"} is required`);
  }
  return ev;
}

export const evidenceYaml = (e: Evidence) => new Document(e).toString(STRINGIFY);

/**
 * Append feed items to a month file (keeping its comments), skipping evidence already listed, so
 * re-running a batch after a partial failure never duplicates entries.
 */
export function appendFeed(
  existing: string | null,
  items: FeedItem[],
): { text: string; added: number } {
  const doc = existing?.trim() ? parseDocument(existing) : new Document(new YAMLSeq());
  if (doc.errors.length) throw new Error(`feed file doesn't parse: ${doc.errors[0]?.message}`);
  if (!isSeq(doc.contents)) doc.contents = new YAMLSeq();
  const seq = doc.contents as YAMLSeq;
  seq.flow = false;
  const have = new Set((doc.toJS() as FeedItem[] | null)?.map((f) => f.evidence) ?? []);
  let added = 0;
  for (const item of items) {
    const valid = feedItemSchema.parse(item);
    if (have.has(valid.evidence)) continue;
    seq.add(doc.createNode(valid));
    have.add(valid.evidence);
    added++;
  }
  return { text: doc.toString(STRINGIFY), added };
}

/** Append sources to content/sources.yml (keeping comments), skipping ones already there. */
export function appendSources(
  existing: string | null,
  sources: SourcesItem[],
): { text: string; added: number } {
  const doc = existing?.trim() ? parseDocument(existing) : new Document(new YAMLSeq());
  if (!isSeq(doc.contents)) doc.contents = new YAMLSeq();
  const seq = doc.contents as YAMLSeq;
  seq.flow = false;
  const key = (s: { kind: string; handle: string }) => `${s.kind}:${s.handle.toLowerCase()}`;
  const have = new Set(((doc.toJS() as SourcesItem[] | null) ?? []).map(key));
  let added = 0;
  for (const s of sources) {
    const valid = sourcesItemSchema.parse(s);
    if (have.has(key(valid))) continue;
    seq.add(doc.createNode(valid));
    have.add(key(valid));
    added++;
  }
  return { text: doc.toString(STRINGIFY), added };
}

/** Glitch keys in the order docs/design.md shows them. */
const GLITCH_ORDER: (keyof Glitch)[] = [
  "id",
  "slug",
  "name",
  "aliases",
  "summary",
  "category",
  "status",
  "rta_viable",
  "age",
  "requirements",
  "setup",
  "versions",
  "patched_in",
  "discovered_by",
  "first_seen",
  "evidence",
  "related",
  "updated",
];

export function checkGlitch(g: unknown): Glitch {
  const glitch = glitchSchema.parse(g);
  if (glitch.status === "patched" && !glitch.patched_in)
    throw new Error("a patched glitch needs patched_in");
  return glitch;
}

export function glitchYaml(g: Glitch): string {
  const ordered: Record<string, unknown> = {};
  for (const k of GLITCH_ORDER) {
    const v = g[k];
    if (v === undefined) continue;
    if (
      Array.isArray(v) &&
      v.length === 0 &&
      (k === "aliases" || k === "requirements" || k === "related")
    )
      continue;
    ordered[k] = v;
  }
  return new Document(ordered).toString(STRINGIFY);
}

/** Add evidence IDs to an existing glitch file, keeping its comments and formatting. */
export function attachEvidence(
  existing: string,
  evidence: { id: string; published_at: string }[],
  today: string,
): { text: string; glitch: Glitch } {
  const doc = parseDocument(existing);
  if (doc.errors.length) throw new Error(`glitch file doesn't parse: ${doc.errors[0]?.message}`);
  const current = checkGlitch(doc.toJS());
  const list = doc.get("evidence");
  for (const e of evidence) {
    if (current.evidence.includes(e.id)) continue;
    if (isSeq(list)) list.add(e.id);
    if (e.published_at < current.first_seen) doc.set("first_seen", e.published_at);
  }
  doc.set("updated", today);
  const glitch = checkGlitch(doc.toJS());
  return { text: doc.toString(STRINGIFY), glitch };
}

export const parseYaml = (text: string) => parse(text) as unknown;
