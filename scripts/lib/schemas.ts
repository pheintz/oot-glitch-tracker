import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Ajv2020,
  type AnySchemaObject,
  type ErrorObject,
  type ValidateFunction,
} from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

// import.meta.dirname isn't defined inside Vite's module runner (the site build), so fall back to the URL.
const here = import.meta.dirname ?? fileURLToPath(new URL(".", import.meta.url));
export const REPO_ROOT = resolve(here, "..", "..");
export const SCHEMA_DIR = join(REPO_ROOT, "schema");
/** Schemas get published at this path on the public site (Phase 1). */
export const SCHEMA_BASE = "https://remake.soh.tools/schema/";

export type Schemas = {
  ajv: Ajv2020;
  names: string[];
  validator(name: string): ValidateFunction;
};

/** Load every schema/*.schema.json into one strict Ajv instance so cross-file $refs resolve. */
export function loadSchemas(dir: string = SCHEMA_DIR): Schemas {
  // strictRequired is off because it rejects the standard if/then "required" pattern;
  // every other strict check stays on.
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictRequired: false,
    allowUnionTypes: true,
  });
  addFormats.default(ajv);

  const names: string[] = [];
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".schema.json"))
    .sort()) {
    const schema = JSON.parse(readFileSync(join(dir, file), "utf8")) as AnySchemaObject;
    const expectedId = SCHEMA_BASE + file;
    if (schema.$id !== expectedId) {
      throw new Error(
        `schema/${file}: $id must be "${expectedId}", got ${JSON.stringify(schema.$id)}`,
      );
    }
    ajv.addSchema(schema);
    names.push(file.slice(0, -".schema.json".length));
  }

  return {
    ajv,
    names,
    validator(name) {
      const fn = ajv.getSchema(`${SCHEMA_BASE}${name}.schema.json`);
      if (!fn) throw new Error(`unknown schema "${name}" (have: ${names.join(", ")})`);
      return fn;
    },
  };
}

/**
 * Errors worth showing a human. Drops the generic `if` wrapper errors
 * ("must match then schema"): the error from inside `then` says what's actually wrong.
 */
export function usefulErrors(errors: ErrorObject[] | null | undefined): ErrorObject[] {
  return (errors ?? []).filter((e) => e.keyword !== "if");
}

export function formatError(e: ErrorObject): string {
  const where = e.instancePath || "(root)";
  const params = e.params as Record<string, unknown>;
  let detail = "";
  if (e.keyword === "additionalProperties") detail = `: "${String(params.additionalProperty)}"`;
  else if (e.keyword === "enum") detail = `: ${JSON.stringify(params.allowedValues)}`;
  return `${where} ${e.message ?? e.keyword}${detail}`;
}
