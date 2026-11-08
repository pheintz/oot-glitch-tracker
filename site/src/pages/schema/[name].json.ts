import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRoute, GetStaticPaths } from "astro";
import { SCHEMA_DIR } from "../../lib/paths.ts";

/** Publishes schema/*.schema.json at /schema/, so each schema's $id resolves. */
const dir = () => SCHEMA_DIR;

export const getStaticPaths = (() =>
  readdirSync(dir())
    .filter((f) => f.endsWith(".schema.json"))
    .map((f) => ({ params: { name: f.replace(/\.json$/, "") } }))) satisfies GetStaticPaths;

export const GET: APIRoute = ({ params }) =>
  new Response(readFileSync(join(dir(), `${params.name}.json`), "utf8"), {
    headers: { "Content-Type": "application/schema+json; charset=utf-8" },
  });
