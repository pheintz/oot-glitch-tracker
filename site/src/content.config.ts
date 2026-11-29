/**
 * Content collections, loaded from the repo-root content/ directory.
 *
 * Every load runs the same ajv validation as CI (scripts/lib/content.ts) and throws on any
 * error, so the site can't build from invalid content. The generated Zod schemas then give
 * the pages their types.
 */

import { defineCollection } from "astro:content";
import { resolve } from "node:path";
import type { Loader } from "astro/loaders";
import { type Report, validateContent } from "../../scripts/lib/content.ts";
import { loadSchemas } from "../../scripts/lib/schemas.ts";
import {
  areasItemSchema,
  evidenceSchema,
  feedItemSchema,
  glitchSchema,
  versionsItemSchema,
} from "./generated/schemas.ts";
import { CONTENT_DIR, SCHEMA_DIR } from "./lib/paths.ts";

type Kind = keyof Report["data"];

/** Entry IDs: glitches by slug (their URL), the rest by their natural key. */
const entryId: Record<Kind, (data: Record<string, unknown>) => string> = {
  glitches: (d) => String(d.slug),
  evidence: (d) => String(d.id),
  feed: (d) => String(d.evidence),
  versions: (d) => String(d.version),
  areas: (d) => String(d.slug),
};

function contentLoader(kind: Kind): Loader {
  return {
    name: `oot-glitch-tracker:${kind}`,
    async load({ store, parseData, logger, watcher }) {
      const sync = async () => {
        const report = validateContent(CONTENT_DIR, loadSchemas(SCHEMA_DIR));
        if (report.errors.length > 0) {
          const list = report.errors
            .map((e) => `  ${e.file}${e.line ? `:${e.line}` : ""}  ${e.message}`)
            .join("\n");
          throw new Error(
            `content/ has ${report.errors.length} error(s) (run \`npm run validate\`):\n${list}`,
          );
        }
        if (kind === "glitches") {
          for (const w of report.warnings) logger.warn(`${w.file}: ${w.message}`);
        }
        store.clear();
        for (const data of report.data[kind]) {
          const id = entryId[kind](data);
          store.set({ id, data: await parseData({ id, data }) });
        }
      };

      await sync();

      // Dev server: reload when anything under content/ changes.
      if (watcher) {
        const root = resolve(CONTENT_DIR).toLowerCase();
        watcher.add(CONTENT_DIR);
        watcher.on("all", (_event, path) => {
          if (resolve(path).toLowerCase().startsWith(root)) {
            sync().catch((err: unknown) => logger.error(String(err)));
          }
        });
      }
    },
  };
}

export const collections = {
  glitches: defineCollection({ loader: contentLoader("glitches"), schema: glitchSchema }),
  evidence: defineCollection({ loader: contentLoader("evidence"), schema: evidenceSchema }),
  feed: defineCollection({ loader: contentLoader("feed"), schema: feedItemSchema }),
  versions: defineCollection({ loader: contentLoader("versions"), schema: versionsItemSchema }),
  areas: defineCollection({ loader: contentLoader("areas"), schema: areasItemSchema }),
};
