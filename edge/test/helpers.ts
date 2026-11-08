/** Shared test helpers: fake fetch, signing keys, seed data. Nothing here touches a live API. */
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { parse } from "yaml";
import type { Env } from "../src/env.ts";
import type { RawItem } from "../src/generated/schemas.ts";
import { toHex } from "../src/lib/crypto.ts";

export type Route = (
  req: Request,
  url: URL,
) => Response | undefined | Promise<Response | undefined>;

/** A fetch that answers from `routes` and records every call. Unmatched requests fail the test. */
export function fakeFetch(...routes: Route[]) {
  const calls: { method: string; url: string; body: string }[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init);
    const body = req.method === "GET" ? "" : await req.clone().text();
    calls.push({ method: req.method, url: req.url, body });
    for (const route of routes) {
      const res = await route(req, new URL(req.url));
      if (res) return res;
    }
    throw new Error(`unexpected fetch: ${req.method} ${req.url}`);
  };
  return Object.assign(fn as typeof fetch, { calls });
}

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

/** Call a Hono app's fetch with a real ExecutionContext and wait for waitUntil work. */
export async function call(
  app: { fetch: (req: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response> },
  req: Request,
  overrides: Partial<Env> = {},
) {
  const ctx = createExecutionContext();
  const res = await app.fetch(req, { ...env, ...overrides } as Env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

export async function resetDb() {
  for (const t of [
    "feed_decisions",
    "drafts",
    "jobs",
    "raw_items",
    "authors",
    "sources",
    "audit_log",
    "quota",
    "kv",
  ]) {
    await env.DB.prepare(`DELETE FROM ${t}`).run();
  }
}

export async function addSource(
  kind: string,
  handle: string,
  channelId: string | null = null,
  inRepo = 1,
) {
  await env.DB.prepare(
    "INSERT INTO sources (kind, handle, channel_id, name, active, in_repo, added_at) VALUES (?, ?, ?, ?, 1, ?, '2026-11-07T00:00:00Z')",
  )
    .bind(kind, handle, channelId, handle, inRepo)
    .run();
}

export const CHANNEL = "UCAAAAAAAAAAAAAAAAAAAAAA";

export function video(id = "AAAAAAAAAAA", over: Partial<RawItem> = {}): RawItem {
  return {
    source: "youtube",
    external_id: `yt:${id}`,
    url: `https://www.youtube.com/watch?v=${id}`,
    title: "OoT remake: new clip",
    text: "Found on the Switch 2 version.",
    author: {
      name: "ExampleRunner",
      url: `https://www.youtube.com/channel/${CHANNEL}`,
      source_handle: CHANNEL,
    },
    published_at: "2026-11-07T01:00:00Z",
    media: { kind: "video", duration_s: 60, thumbnail: null, has_captions: true },
    tracked_source: false,
    ...over,
  };
}

export async function ed25519Keys() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
  return {
    publicHex: toHex(raw),
    sign: async (msg: string) =>
      toHex(
        await crypto.subtle.sign(
          { name: "Ed25519" },
          pair.privateKey,
          new TextEncoder().encode(msg),
        ),
      ),
  };
}

export async function rsaKeys() {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
  );
  return { pair, pkcs8, pem: pem("PRIVATE KEY", pkcs8) };
}

export function pem(label: string, der: Uint8Array): string {
  let bin = "";
  for (const b of der) bin += String.fromCharCode(b);
  const lines = btoa(bin).match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
}

/**
 * In-memory fake of the parts of the GitHub REST API the publisher uses: refs, raw file reads,
 * trees with inline content, commits, pulls and the auto-merge mutation.
 */
export function fakeGitHub(initialFiles: Record<string, string> = {}) {
  type Commit = { sha: string; tree: string; files: Record<string, string>; message: string };
  let n = 0;
  const sha = (p: string) => `${p}${String(++n).padStart(39, "0")}`;
  const root: Commit = {
    sha: sha("c"),
    tree: sha("t"),
    files: { ...initialFiles },
    message: "init",
  };
  const commits = new Map<string, Commit>([[root.sha, root]]);
  const trees = new Map<string, Record<string, string>>([[root.tree, root.files]]);
  const refs = new Map<string, string>([["main", root.sha]]);
  const pulls: {
    number: number;
    head: string;
    title: string;
    state: string;
    merged: boolean;
    node_id: string;
    html_url: string;
  }[] = [];
  const autoMerged: string[] = [];
  const base = "/repos/pheintz/oot-glitch-tracker";

  const route: Route = async (req, url) => {
    if (url.hostname !== "api.github.com") return undefined;
    const p = url.pathname;
    const body =
      req.method === "GET" ? {} : ((await req.json().catch(() => ({}))) as Record<string, any>);
    if (p === `${base}/installation`) return json({ id: 77 });
    if (p === "/app/installations/77/access_tokens")
      return json({ token: "ghs_test", expires_at: new Date(Date.now() + 3600e3).toISOString() });
    const ref = p.match(new RegExp(`^${base}/git/refs?/heads/(.+)$`));
    if (ref?.[1]) {
      const name = decodeURIComponent(ref[1]);
      if (req.method === "GET")
        return refs.has(name)
          ? json({ object: { sha: refs.get(name) } })
          : json({ message: "Not Found" }, 404);
      refs.set(name, body.sha);
      return json({ ref: `refs/heads/${name}`, object: { sha: body.sha } });
    }
    if (p === `${base}/git/refs` && req.method === "POST") {
      refs.set(String(body.ref).replace("refs/heads/", ""), body.sha);
      return json({ ref: body.ref }, 201);
    }
    const content = p.match(new RegExp(`^${base}/contents/(.+)$`));
    if (content?.[1]) {
      const at = commits.get(
        refs.get(url.searchParams.get("ref") ?? "") ?? url.searchParams.get("ref") ?? "",
      );
      const file = at?.files[decodeURIComponent(content[1])];
      return file === undefined ? json({ message: "Not Found" }, 404) : new Response(file);
    }
    const commit = p.match(new RegExp(`^${base}/git/commits/(\\w+)$`));
    if (commit?.[1]) {
      const c = commits.get(commit[1]);
      return c ? json({ sha: c.sha, tree: { sha: c.tree } }) : json({}, 404);
    }
    if (p === `${base}/git/trees`) {
      const files = { ...(trees.get(body.base_tree) ?? {}) };
      for (const f of body.tree as { path: string; content: string }[]) files[f.path] = f.content;
      const t = sha("t");
      trees.set(t, files);
      return json({ sha: t }, 201);
    }
    if (p === `${base}/git/commits`) {
      const c: Commit = {
        sha: sha("c"),
        tree: body.tree,
        files: trees.get(body.tree) ?? {},
        message: body.message,
      };
      commits.set(c.sha, c);
      return json({ sha: c.sha }, 201);
    }
    if (p === `${base}/pulls` && req.method === "POST") {
      const pr = {
        number: pulls.length + 1,
        head: body.head,
        title: body.title,
        state: "open",
        merged: false,
        node_id: `PR_${pulls.length + 1}`,
        html_url: `https://github.com/pheintz/oot-glitch-tracker/pull/${pulls.length + 1}`,
      };
      pulls.push(pr);
      return json(pr, 201);
    }
    const pull = p.match(new RegExp(`^${base}/pulls/(\\d+)$`));
    if (pull?.[1])
      return json(pulls[Number(pull[1]) - 1] ?? {}, pulls[Number(pull[1]) - 1] ? 200 : 404);
    if (p === "/graphql") {
      autoMerged.push(body.variables.id);
      return json({ data: { enablePullRequestAutoMerge: { clientMutationId: null } } });
    }
    return undefined;
  };

  return {
    route,
    refs,
    pulls,
    autoMerged,
    /** Files at the tip of a branch. */
    files: (branch = "main") => commits.get(refs.get(branch) ?? "")?.files ?? {},
    message: (branch = "main") => commits.get(refs.get(branch) ?? "")?.message ?? "",
    yaml: (path: string, branch = "main") =>
      parse(commits.get(refs.get(branch) ?? "")?.files[path] ?? "null"),
    /** Simulate GitHub merging a PR into main. */
    merge(number: number) {
      const pr = pulls[number - 1];
      if (!pr) throw new Error("no such PR");
      refs.set("main", refs.get(pr.head) ?? "");
      pr.state = "closed";
      pr.merged = true;
    },
  };
}
