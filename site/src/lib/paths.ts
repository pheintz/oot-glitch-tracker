import { join, relative, resolve } from "node:path";

/** Monorepo root, injected by astro.config.mjs. */
export const REPO_ROOT: string = __REPO_ROOT__;
export const SCHEMA_DIR = join(REPO_ROOT, "schema");

/**
 * Where content is read from: normally <repo>/content. The Playwright smoke tests build the
 * site from tests/fixtures/content instead by setting OGT_CONTENT_DIR (relative to the repo root).
 */
export const CONTENT_DIR = process.env.OGT_CONTENT_DIR
  ? resolve(REPO_ROOT, process.env.OGT_CONTENT_DIR)
  : join(REPO_ROOT, "content");

/** Path relative to the repo root with forward slashes, as git expects. */
export const repoRelative = (abs: string) => relative(REPO_ROOT, abs).split("\\").join("/");
