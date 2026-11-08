/**
 * Parse a glitch's `setup` text into blocks that the page renders with Astro's normal
 * (escaped) expressions. No raw HTML from content ever reaches the page, which is how the
 * site keeps "Markdown from sources is escaped" (docs/design.md, "Security rules").
 *
 * Supported: numbered lists ("1." / "1)"), bullet lists ("-" / "*"), paragraphs, and `code`.
 */
export type Inline = { code: boolean; text: string };
export type Block =
  | { type: "ol"; items: Inline[][] }
  | { type: "ul"; items: Inline[][] }
  | { type: "p"; text: Inline[] };

export function inline(text: string): Inline[] {
  return text
    .split(/(`[^`]+`)/)
    .filter(Boolean)
    .map((part) =>
      part.length > 2 && part.startsWith("`") && part.endsWith("`")
        ? { code: true, text: part.slice(1, -1) }
        : { code: false, text: part },
    );
}

export function parseSetup(text: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "p", text: inline(para.join(" ")) });
    para = [];
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const ol = /^\d+[.)]\s+(.*)$/.exec(line);
    const ul = /^[-*]\s+(.*)$/.exec(line);
    const item = ol?.[1] ?? ul?.[1];
    if (item !== undefined) {
      flush();
      const type = ol ? "ol" : "ul";
      const last = blocks.at(-1);
      if (last && last.type === type) last.items.push(inline(item));
      else blocks.push({ type, items: [inline(item)] });
    } else if (line === "") {
      flush();
    } else {
      const last = blocks.at(-1);
      // An indented line right after a list item continues that item.
      if (para.length === 0 && raw.startsWith("  ") && last && last.type !== "p") {
        const items = last.items;
        const prev = items[items.length - 1];
        if (prev) prev.push({ code: false, text: " " }, ...inline(line));
      } else para.push(line);
    }
  }
  flush();
  return blocks;
}
