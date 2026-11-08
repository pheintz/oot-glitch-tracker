/**
 * Generate Zod source from schema/*.schema.json for the site's content collections.
 *
 * Supports exactly the JSON Schema subset this repo uses and throws on anything else, so
 * adding a new keyword to a schema can't quietly produce a looser Zod type.
 *
 * Zod's job is types plus a shape check. Some rules are ajv-only (formats, if/then/else,
 * uniqueItems); the site's loader runs the full ajv validation (scripts/lib/content.ts)
 * before Zod sees anything.
 */

type Node = Record<string, unknown>;

/** Keywords handled here, or deliberately left to ajv. */
const HANDLED = new Set([
  "$schema",
  "$id",
  "$defs",
  "$ref",
  "title",
  "description",
  "type",
  "enum",
  "const",
  "pattern",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "items",
  "properties",
  "required",
  "additionalProperties",
]);
const AJV_ONLY = new Set(["format", "uniqueItems", "allOf", "if", "then", "else"]);

export type SchemaFile = { file: string; schema: Node };

const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const pascal = (s: string) => camel(s).replace(/^./, (c) => c.toUpperCase());
const baseName = (file: string) => file.replace(/\.schema\.json$/, "");

export type GenerateOptions = {
  /** Module to import `z` from: "astro/zod" for the site, "zod" for the Workers. */
  zodImport?: string;
};

export function generateZod(
  files: SchemaFile[],
  { zodImport = "astro/zod" }: GenerateOptions = {},
): string {
  const byFile = new Map(files.map((f) => [f.file, f.schema]));
  const out: string[] = [];
  const emitted = new Map<string, string>(); // ref key → identifier
  const inProgress = new Set<string>();

  const identFor = (key: string) => {
    const [file = "", fragment = ""] = key.split("#");
    const base = camel(baseName(file));
    if (!fragment) return `${base}Schema`;
    const def = fragment.replace(/^\/\$defs\//, "");
    if (def.includes("/")) throw new Error(`unsupported $ref fragment: ${key}`);
    return `${base}_${def}`;
  };

  const lookup = (key: string): Node => {
    const [file = "", fragment = ""] = key.split("#");
    const root = byFile.get(file);
    if (!root) throw new Error(`$ref to unknown file: ${key}`);
    if (!fragment) return root;
    const def = (root.$defs as Record<string, Node> | undefined)?.[
      fragment.replace(/^\/\$defs\//, "")
    ];
    if (!def) throw new Error(`$ref to unknown definition: ${key}`);
    return def;
  };

  /** Emit `const <ident> = ...` for a ref target (dependencies first) and return its name. */
  const ensure = (key: string): string => {
    const done = emitted.get(key);
    if (done) return done;
    if (inProgress.has(key)) throw new Error(`circular $ref: ${key}`);
    inProgress.add(key);
    const [file = ""] = key.split("#");
    const expr = convert(lookup(key), file, key);
    const ident = identFor(key);
    out.push(`export const ${ident} = ${expr};`);
    emitted.set(key, ident);
    inProgress.delete(key);
    return ident;
  };

  const convert = (node: Node, file: string, where: string): string => {
    for (const k of Object.keys(node)) {
      if (!HANDLED.has(k) && !AJV_ONLY.has(k)) {
        throw new Error(`${where}: unsupported JSON Schema keyword "${k}"`);
      }
    }

    if (typeof node.$ref === "string") {
      const ref = node.$ref.startsWith("#") ? `${file}${node.$ref}` : node.$ref;
      return ensure(ref);
    }

    if ("const" in node) return `z.literal(${JSON.stringify(node.const)})`;

    if (Array.isArray(node.enum)) {
      const values = node.enum as unknown[];
      const nullable = values.includes(null);
      const rest = values.filter((v) => v !== null);
      let expr: string;
      if (rest.every((v) => typeof v === "string")) {
        expr =
          rest.length === 1
            ? `z.literal(${JSON.stringify(rest[0])})`
            : `z.enum(${JSON.stringify(rest)})`;
      } else {
        expr = `z.union([${rest.map((v) => `z.literal(${JSON.stringify(v)})`).join(", ")}])`;
      }
      return nullable ? `${expr}.nullable()` : expr;
    }

    const types = Array.isArray(node.type)
      ? (node.type as string[])
      : node.type
        ? [node.type as string]
        : [];
    if (types.length === 0)
      throw new Error(`${where}: node needs "type", "enum", "const" or "$ref"`);
    const nonNull = types.filter((t) => t !== "null");
    const nullable = types.includes("null");
    if (nonNull.length > 1)
      throw new Error(`${where}: unions of several non-null types aren't supported`);
    const base = nonNull[0] ? single(nonNull[0], node, file, where) : "z.null()";
    return nullable && nonNull.length > 0 ? `${base}.nullable()` : base;
  };

  const single = (type: string, node: Node, file: string, where: string): string => {
    switch (type) {
      case "string": {
        let e = "z.string()";
        if (typeof node.minLength === "number") e += `.min(${node.minLength})`;
        if (typeof node.maxLength === "number") e += `.max(${node.maxLength})`;
        if (typeof node.pattern === "string")
          e += `.regex(new RegExp(${JSON.stringify(node.pattern)}, "u"))`;
        return e;
      }
      case "integer":
      case "number": {
        let e = type === "integer" ? "z.number().int()" : "z.number()";
        if (typeof node.minimum === "number") e += `.min(${node.minimum})`;
        if (typeof node.maximum === "number") e += `.max(${node.maximum})`;
        return e;
      }
      case "boolean":
        return "z.boolean()";
      case "array": {
        if (!node.items || typeof node.items !== "object")
          throw new Error(`${where}: array needs "items"`);
        let e = `z.array(${convert(node.items as Node, file, `${where}/items`)})`;
        if (typeof node.minItems === "number") e += `.min(${node.minItems})`;
        if (typeof node.maxItems === "number") e += `.max(${node.maxItems})`;
        return e;
      }
      case "object": {
        const props = (node.properties ?? {}) as Record<string, Node>;
        const required = new Set((node.required ?? []) as string[]);
        const fields = Object.entries(props).map(([key, child]) => {
          const value = convert(child, file, `${where}/${key}`);
          const name = /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
          return `${name}: ${value}${required.has(key) ? "" : ".optional()"}`;
        });
        const ctor = node.additionalProperties === false ? "z.strictObject" : "z.object";
        return `${ctor}({ ${fields.join(", ")} })`;
      }
      default:
        throw new Error(`${where}: unsupported type "${type}"`);
    }
  };

  const typeLines: string[] = [];
  for (const { file, schema } of files) {
    if (file === "common.schema.json") continue; // only reachable through $refs
    const ident = ensure(file);
    const typeName = pascal(baseName(file));
    typeLines.push(`export type ${typeName} = z.infer<typeof ${ident}>;`);
    if (schema.type === "array" && schema.items && typeof schema.items === "object") {
      out.push(`export const ${camel(baseName(file))}ItemSchema = ${ident}.element;`);
      typeLines.push(`export type ${typeName}Item = z.infer<typeof ${ident}>[number];`);
    }
  }

  return [
    "// GENERATED by scripts/gen-zod.ts from schema/*.schema.json. Do not edit.",
    "// Zod gives the site types and a shape check. Full validation (formats, if/then rules,",
    "// uniqueItems) is ajv in scripts/lib/content.ts, which the content loader runs first.",
    `import { z } from ${JSON.stringify(zodImport)};`,
    "",
    ...out,
    "",
    ...typeLines,
    "",
  ].join("\n");
}
