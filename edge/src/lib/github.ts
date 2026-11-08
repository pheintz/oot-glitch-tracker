/**
 * GitHub App client (docs/design.md, "Security rules": an App installed on this repo only, with
 * Contents and Pull requests read/write). Writes go through the git data API so a whole batch is
 * one commit: read ref → base tree → new tree (inline contents) → commit → move ref.
 */
import { importPKCS8, SignJWT } from "jose";
import type { Env } from "../env.ts";
import { nowIso } from "./util.ts";
import type { Fetch } from "./youtube.ts";

const API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---- PKCS#1 → PKCS#8. GitHub hands out "BEGIN RSA PRIVATE KEY" (PKCS#1); Web Crypto wants PKCS#8.

function derLength(n: number): number[] {
  if (n < 0x80) return [n];
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return [0x80 | bytes.length, ...bytes];
}
const tlv = (tag: number, body: Uint8Array) =>
  new Uint8Array([tag, ...derLength(body.length), ...body]);

export function toPkcs8Pem(pem: string): string {
  const text = pem.replace(/\\n/g, "\n").trim(); // secrets pasted on one line keep literal \n
  if (text.includes("BEGIN PRIVATE KEY")) return text;
  const b64 = text.replace(/-----(BEGIN|END) RSA PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const pkcs1 = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  // AlgorithmIdentifier { rsaEncryption (1.2.840.113549.1.1.1), NULL }
  const alg = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  const body = new Uint8Array([...version, ...alg, ...tlv(0x04, pkcs1)]);
  const der = tlv(0x30, body);
  let bin = "";
  for (const b of der) bin += String.fromCharCode(b);
  const lines = btoa(bin).match(/.{1,64}/g) ?? [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----`;
}

export type FileChange = { path: string; content: string };
export type PullRequest = {
  number: number;
  html_url: string;
  node_id: string;
  state: string;
  merged: boolean;
};

export class GitHub {
  private token: { value: string; expires: number } | undefined;
  readonly owner: string;
  readonly repo: string;

  constructor(
    private readonly env: Env,
    private readonly fetcher: Fetch = fetch,
  ) {
    const [owner = "", repo = ""] = env.GITHUB_REPO.split("/");
    this.owner = owner;
    this.repo = repo;
  }

  static configured(env: Env): boolean {
    return Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY);
  }

  private async appJwt(): Promise<string> {
    if (!this.env.GITHUB_APP_ID || !this.env.GITHUB_APP_PRIVATE_KEY)
      throw new Error("GitHub App secrets are not set");
    const key = await importPKCS8(toPkcs8Pem(this.env.GITHUB_APP_PRIVATE_KEY), "RS256");
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: "RS256" })
      .setIssuedAt(now - 60)
      .setExpirationTime(now + 540)
      .setIssuer(this.env.GITHUB_APP_ID)
      .sign(key);
  }

  private headers(auth: string): Record<string, string> {
    return {
      Authorization: `Bearer ${auth}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "oot-glitch-tracker",
    };
  }

  private async installationToken(): Promise<string> {
    if (this.token && this.token.expires > Date.now() + 60_000) return this.token.value;
    const jwt = await this.appJwt();
    let installationId = (
      await this.env.DB.prepare("SELECT value FROM kv WHERE key = 'github:installation'").first<{
        value: string;
      }>()
    )?.value;
    if (!installationId) {
      const res = await this.fetcher(`${API}/repos/${this.owner}/${this.repo}/installation`, {
        headers: this.headers(jwt),
      });
      if (!res.ok)
        throw new GitHubError(
          res.status,
          `GitHub App isn't installed on ${this.env.GITHUB_REPO} (${res.status})`,
        );
      installationId = String(((await res.json()) as { id: number }).id);
      await this.env.DB.prepare(
        "INSERT INTO kv (key, value, updated_at) VALUES ('github:installation', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      )
        .bind(installationId, nowIso())
        .run();
    }
    const res = await this.fetcher(`${API}/app/installations/${installationId}/access_tokens`, {
      method: "POST",
      headers: this.headers(jwt),
    });
    if (!res.ok) {
      await this.env.DB.prepare("DELETE FROM kv WHERE key = 'github:installation'").run();
      throw new GitHubError(res.status, `installation token failed (${res.status})`);
    }
    const t = (await res.json()) as { token: string; expires_at: string };
    this.token = { value: t.token, expires: Date.parse(t.expires_at) };
    return t.token;
  }

  async api<T>(method: string, path: string, body?: unknown, accept?: string): Promise<T> {
    const headers = this.headers(await this.installationToken());
    if (accept) headers.Accept = accept;
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const res = await this.fetcher(`${API}${path}`, init);
    if (!res.ok)
      throw new GitHubError(
        res.status,
        `GitHub ${method} ${path}: ${res.status} ${await res.text()}`,
      );
    if (res.status === 204) return undefined as T;
    return (accept?.includes("raw") ? await res.text() : await res.json()) as T;
  }

  private repoPath = (p: string) => `/repos/${this.owner}/${this.repo}${p}`;

  async headSha(branch: string): Promise<string | null> {
    try {
      const ref = await this.api<{ object: { sha: string } }>(
        "GET",
        this.repoPath(`/git/ref/heads/${branch}`),
      );
      return ref.object.sha;
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) return null;
      throw err;
    }
  }

  /** File text at a ref, or null if it doesn't exist. */
  async readFile(path: string, ref: string): Promise<string | null> {
    try {
      return await this.api<string>(
        "GET",
        this.repoPath(`/contents/${path}?ref=${encodeURIComponent(ref)}`),
        undefined,
        "application/vnd.github.raw+json",
      );
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) return null;
      throw err;
    }
  }

  /**
   * One commit with all `files` on top of `parentSha`, then point `branch` at it (creating the
   * branch if asked). Moving main fails if it moved meanwhile; the caller retries next tick.
   */
  async commit(opts: {
    branch: string;
    parentSha: string;
    files: FileChange[];
    message: string;
    createBranch?: boolean;
  }): Promise<string> {
    const parent = await this.api<{ tree: { sha: string } }>(
      "GET",
      this.repoPath(`/git/commits/${opts.parentSha}`),
    );
    const tree = await this.api<{ sha: string }>("POST", this.repoPath("/git/trees"), {
      base_tree: parent.tree.sha,
      tree: opts.files.map((f) => ({
        path: f.path,
        mode: "100644",
        type: "blob",
        content: f.content,
      })),
    });
    const commit = await this.api<{ sha: string }>("POST", this.repoPath("/git/commits"), {
      message: opts.message,
      tree: tree.sha,
      parents: [opts.parentSha],
    });
    if (opts.createBranch) {
      await this.api("POST", this.repoPath("/git/refs"), {
        ref: `refs/heads/${opts.branch}`,
        sha: commit.sha,
      });
    } else {
      await this.api("PATCH", this.repoPath(`/git/refs/heads/${opts.branch}`), {
        sha: commit.sha,
        force: false,
      });
    }
    return commit.sha;
  }

  openPull(opts: {
    head: string;
    base: string;
    title: string;
    body: string;
  }): Promise<PullRequest> {
    return this.api<PullRequest>("POST", this.repoPath("/pulls"), opts);
  }

  getPull(number: number): Promise<PullRequest> {
    return this.api<PullRequest>("GET", this.repoPath(`/pulls/${number}`));
  }

  /** Squash-merge automatically once required checks pass (needs "Allow auto-merge" + a ruleset). */
  async enableAutoMerge(nodeId: string): Promise<void> {
    const res = await this.api<{ errors?: { message: string }[] }>("POST", "/graphql", {
      query:
        "mutation($id: ID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: SQUASH }) { clientMutationId } }",
      variables: { id: nodeId },
    });
    if (res.errors?.length) throw new GitHubError(422, res.errors.map((e) => e.message).join("; "));
  }
}
