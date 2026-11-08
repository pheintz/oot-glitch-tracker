/**
 * Bindings, vars and secrets for both Workers. Secrets are set with `wrangler secret put`
 * (never committed); names are listed in edge/.env.example and docs/phase2-setup.md.
 */
export interface Env {
  DB: D1Database;
  /** Thumbnails and transcripts (Phases 3 and 5). */
  BLOBS?: R2Bucket;
  /** Review app static files (review Worker only). */
  ASSETS?: Fetcher;

  // vars (wrangler.*.jsonc)
  SITE_URL: string;
  GITHUB_REPO: string; // owner/name
  /** Public URL of the hooks Worker, used as the WebSub callback base. */
  HOOKS_BASE_URL: string;
  /** Comma-separated Access emails whose decisions auto-merge (secret: the repo is public). */
  OWNER_EMAILS?: string;
  /** e.g. https://<team>.cloudflareaccess.com (review Worker). */
  ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access app (review Worker). */
  ACCESS_AUD?: string;
  /** "true" only in local .dev.vars: skips Access for requests to localhost. */
  DEV_BYPASS_ACCESS?: string;

  // secrets
  YOUTUBE_API_KEY?: string;
  WEBSUB_SECRET_SEED?: string;
  DISCORD_PUBLIC_KEY?: string;
  DISCORD_APP_ID?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
}
