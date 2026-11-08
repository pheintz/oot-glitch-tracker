/**
 * Register the Discord commands (/submit and "Send to tracker"). The owner runs this once, and again
 * whenever COMMANDS changes:
 *
 *   DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... npx tsx edge/scripts/register-discord-commands.ts
 *
 * The token is read from the environment and never printed.
 */
import { COMMANDS } from "../src/lib/discord.ts";

const appId = process.env.DISCORD_APP_ID;
const token = process.env.DISCORD_BOT_TOKEN;
if (!appId || !token) {
  console.error("Set DISCORD_APP_ID and DISCORD_BOT_TOKEN in the environment first.");
  process.exit(2);
}

const res = await fetch(`https://discord.com/api/v10/applications/${appId}/commands`, {
  method: "PUT",
  headers: {
    Authorization: `Bot ${token}`,
    "Content-Type": "application/json",
    "User-Agent": "oot-glitch-tracker",
  },
  body: JSON.stringify(COMMANDS),
});
if (!res.ok) {
  console.error(`Discord returned ${res.status}: ${await res.text()}`);
  process.exit(1);
}
const registered = (await res.json()) as { name: string; type: number }[];
console.log(
  `Registered ${registered.length} commands: ${registered.map((c) => c.name).join(", ")}`,
);
console.log("Global commands can take a few minutes to appear in Discord.");
