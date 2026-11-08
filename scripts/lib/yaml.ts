import { isNode, LineCounter, parseDocument } from "yaml";

export type LoadedYaml = {
  data: unknown;
  /** Parse errors (bad syntax, duplicate keys). If non-empty, `data` is unreliable. */
  errors: { message: string; line?: number }[];
  /** 1-based line of the node at a JSON pointer, or its nearest existing ancestor. */
  lineOf(pointer: string): number | undefined;
};

/**
 * Parse YAML 1.2 (core schema). Dates and timestamps stay strings, which is what the
 * JSON Schemas expect. Also used for .json fixtures, since JSON is valid YAML.
 */
export function loadYaml(text: string): LoadedYaml {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, uniqueKeys: true });
  const errors = [...doc.errors, ...doc.warnings].map((e) => {
    const line = e.linePos?.[0]?.line;
    return line === undefined ? { message: e.message } : { message: e.message, line };
  });

  return {
    data: doc.toJS(),
    errors,
    lineOf(pointer) {
      const path = pointer
        .split("/")
        .slice(1)
        .map((seg) => seg.replaceAll("~1", "/").replaceAll("~0", "~"))
        .map((seg) => (/^\d+$/.test(seg) ? Number(seg) : seg));
      for (let n = path.length; n >= 0; n--) {
        const node = n === 0 ? doc.contents : doc.getIn(path.slice(0, n), true);
        if (isNode(node) && node.range) return lineCounter.linePos(node.range[0]).line;
      }
      return undefined;
    },
  };
}
