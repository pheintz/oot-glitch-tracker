/**
 * Put a video in an area (content/areas.yml). Order of evidence:
 *   1. the ZSR page it's listed on (area/…, dungeon/…, boss/…; tech/ and general/ pages too)
 *   2. area aliases in its title, then in its description. In descriptions, aliases that are
 *      also Switch button names ("zr", for Zora River) are skipped: setups say "double tap ZR".
 * Within one text, a place (overworld or dungeon) beats a boss, which beats "general"; ties go to
 * the alias that appears first. So "Fire Temple … to Flare Dancer" is Fire Temple, and
 * "ZD | JSC past Jabu Jabu" is Zora Domain. Returns null when nothing matches; the video then
 * shows under "Not sorted yet".
 */
export type Area = {
  slug: string;
  name: string;
  group: "overworld" | "dungeon" | "boss" | "general";
  zsr?: string;
  aliases?: string[];
};

const RANK: Record<Area["group"], number> = { overworld: 0, dungeon: 0, boss: 1, general: 2 };
/** Controller buttons: in a description these name the button, not the area. */
const BUTTONS = new Set(["a", "b", "x", "y", "l", "r", "zl", "zr"]);
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function areaFromZsrPage(areas: Area[], page: string | null | undefined): string | null {
  if (!page) return null;
  const path = page.replace(/^\/?oot2026\//, "").replace(/[#?].*$/, "");
  const exact = areas.find((a) => a.zsr === path);
  if (exact) return exact.slug;
  if (/^(tech|player-state-glitches)\//.test(path))
    return areas.find((a) => a.slug === "techniques")?.slug ?? null;
  if (/^general\//.test(path)) return areas.find((a) => a.slug === "general")?.slug ?? null;
  return null; // route pages and anything else: fall back to the title
}

export function areaFromText(
  areas: Area[],
  text: string,
  skip: ReadonlySet<string> = new Set(),
): string | null {
  const t = text.toLowerCase().replace(/[’`]/g, "'");
  let best: { slug: string; rank: number; pos: number; len: number } | null = null;
  for (const area of areas) {
    for (const alias of area.aliases ?? []) {
      if (skip.has(alias)) continue;
      // Whole words only: "dc" must not match inside "dance", "kak" not inside "kakapo".
      const m = new RegExp(`(?<![a-z0-9])${escapeRegExp(alias)}(?![a-z0-9])`).exec(t);
      if (!m) continue;
      const cand = { slug: area.slug, rank: RANK[area.group], pos: m.index, len: alias.length };
      if (
        !best ||
        cand.rank < best.rank ||
        (cand.rank === best.rank &&
          (cand.pos < best.pos || (cand.pos === best.pos && cand.len > best.len)))
      ) {
        best = cand;
      }
    }
  }
  return best?.slug ?? null;
}

export function guessArea(
  areas: Area[],
  video: {
    title?: string | null | undefined;
    description?: string | null | undefined;
    zsrPage?: string | null | undefined;
  },
): { slug: string | null; how: "zsr" | "title" | "description" | null } {
  const zsr = areaFromZsrPage(areas, video.zsrPage);
  if (zsr) return { slug: zsr, how: "zsr" };
  const fromTitle = areaFromText(areas, video.title ?? "");
  if (fromTitle) return { slug: fromTitle, how: "title" };
  const fromDescription = areaFromText(areas, video.description ?? "", BUTTONS);
  if (fromDescription) return { slug: fromDescription, how: "description" };
  return { slug: null, how: null };
}
