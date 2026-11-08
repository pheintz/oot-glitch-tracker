import { join } from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside workerd with a local D1 (Miniflare). No test calls a live API: every external
// client takes a fetch function, and tests pass fakes that return recorded-shape fixtures.
export default defineConfig(async () => {
  const migrations = await readD1Migrations(join(import.meta.dirname, "migrations"));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.hooks.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            HOOKS_BASE_URL: "https://hooks.test",
            OWNER_EMAILS: "owner@example.com",
            WEBSUB_SECRET_SEED: "test-websub-seed",
            YOUTUBE_API_KEY: "test-youtube-key",
            DISCORD_APP_ID: "100000000000000001",
            GITHUB_APP_ID: "123456",
            ACCESS_TEAM_DOMAIN: "https://test-team.cloudflareaccess.com",
            ACCESS_AUD: "test-aud",
          },
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      setupFiles: ["./test/setup.ts"],
    },
  };
});
