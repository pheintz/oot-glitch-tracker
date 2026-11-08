/**
 * Validate content/ against schema/ plus the cross-file rules (IDs, versions, filenames).
 *   npm run validate
 * Exits 1 on any error. Warnings are printed but don't fail the run.
 * In GitHub Actions, issues are also emitted as file annotations on the PR.
 */
import { join } from "node:path";
import { type Issue, validateContent } from "./lib/content.ts";
import { loadSchemas, REPO_ROOT } from "./lib/schemas.ts";

const inActions = process.env.GITHUB_ACTIONS === "true";
const escapeAnnotation = (s: string) =>
  s.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

function print(level: "error" | "warning", issue: Issue) {
  const loc = issue.line === undefined ? issue.file : `${issue.file}:${issue.line}`;
  console.log(`${level === "error" ? "✗" : "!"} ${loc}  ${issue.message}`);
  if (inActions) {
    const line = issue.line === undefined ? "" : `,line=${issue.line}`;
    console.log(`::${level} file=${issue.file}${line}::${escapeAnnotation(issue.message)}`);
  }
}

const report = validateContent(join(REPO_ROOT, "content"), loadSchemas());
for (const e of report.errors) print("error", e);
for (const w of report.warnings) print("warning", w);

const c = report.counts;
const summary = `${c.glitches} glitches, ${c.evidence} evidence, ${c.feedItems} feed items, ${c.versions} versions, ${c.sources} sources`;
if (report.errors.length > 0) {
  console.log(
    `\ncontent invalid: ${report.errors.length} error(s), ${report.warnings.length} warning(s) (${summary})`,
  );
  process.exit(1);
}
console.log(
  `content OK (${summary})${report.warnings.length ? `, ${report.warnings.length} warning(s)` : ""}`,
);
