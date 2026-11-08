/**
 * Print new content IDs.
 *   npm run id -- gl       → one glitch ID
 *   npm run id -- ev 3     → three evidence IDs
 */
import { ID_PREFIXES, type IdPrefix, newId } from "./lib/ulid.ts";

const [prefix = "", countArg = "1"] = process.argv.slice(2);
const count = Number(countArg);

if (!(ID_PREFIXES as readonly string[]).includes(prefix) || !Number.isInteger(count) || count < 1) {
  console.error(`usage: npm run id -- <${ID_PREFIXES.join("|")}> [count]`);
  process.exit(2);
}

for (let i = 0; i < count; i++) console.log(newId(prefix as IdPrefix));
