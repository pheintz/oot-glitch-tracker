/** Absolute path of the monorepo root, injected by astro.config.mjs. */
declare const __REPO_ROOT__: string;

interface ImportMetaEnv {
  /** Worker /submit endpoint. The form stays closed until this is set (Phase 4). */
  readonly PUBLIC_SUBMIT_URL?: string;
  readonly PUBLIC_TURNSTILE_SITEKEY?: string;
}
