# Phase 2 setup (owner steps)

The edge code (both Workers, review app, publisher) is in `edge/` and fully tested locally. To run it
live you need accounts and secrets that only you can create. Do the sections in order; each says
what to send back.

**Never paste a secret into chat, an issue, or a file in this repo.** Secrets go straight into
Cloudflare through `npx wrangler secret put`, which prompts for the value without echoing it.

Commands run in a terminal from the repo folder (`C:\Users\lloyd\source\repos\oot-glitch-tracker`).

**Order:** 0 → 1 (send me the values; I commit them) → 5 (first deploy; the review app refuses
everyone until Access is set up, which is the safe default) → 2 (send me the values; I commit,
which redeploys) → 3 → 4 → 6 → 7.

---

## 0. Rotate the YouTube API key you pasted in chat

That key is in a chat transcript now, so treat it as exposed.

1. Google Cloud Console → **APIs & Services → Credentials**.
2. Delete the old key, then **Create credentials → API key**.
3. Edit the new key: **API restrictions → Restrict key → YouTube Data API v3**. Save.
4. Keep it for step 4 below. Don't paste it anywhere else.

## 1. Cloudflare account and Workers subdomain

1. Sign up at <https://dash.cloudflare.com> (Free plan).
2. **Workers & Pages** → open it once. Cloudflare asks you to pick a **workers.dev subdomain**
   (for example `pheintz`). The Workers will live at:
   - `https://ogt-hooks.<subdomain>.workers.dev` (public webhooks)
   - `https://ogt-review.<subdomain>.workers.dev` (your private review app)
3. In a terminal, log wrangler in (opens a browser):
   ```
   cd edge
   npx wrangler login
   ```
4. Create the database:
   ```
   npx wrangler d1 create ogt
   ```

**Send back:** the workers.dev subdomain and the `database_id` that `d1 create` prints (neither is secret).

## 2. Cloudflare Access for the review app

1. Dashboard → **Zero Trust**. The first time, pick a **team name** (free plan, up to 50 users).
   Your team domain becomes `https://<team>.cloudflareaccess.com`.
2. **Settings → Authentication → Login methods**: **One-time PIN** works right away (a code is
   emailed to you). To sign in with GitHub as the design suggests, add **GitHub** here too and
   follow its OAuth-app instructions.
3. After the first deploy (step 5), go to **Workers & Pages → ogt-review → Settings → Domains & Routes → workers.dev → Enable
   Cloudflare Access**, and click **Manage Cloudflare Access**. In the application's policy,
   allow only **Emails: your email**.
4. In the Access application's **Overview**, copy the **Application Audience (AUD) Tag**.

**Send back:** the team domain and the AUD tag (both identifiers, not secrets).

## 3. GitHub App (the publisher bot)

1. GitHub → **Settings → Developer settings → GitHub Apps → New GitHub App**.
   - Name: e.g. `ogt-publisher` (must be unique on GitHub).
   - Homepage URL: `https://remake.soh.tools`.
   - **Webhook: uncheck "Active".**
   - Repository permissions: **Contents: Read and write**, **Pull requests: Read and write**
     (Metadata: read is added automatically). Nothing else.
   - Where can this app be installed: **Only on this account**.
2. Create it, note the **App ID**, then **Generate a private key** (a `.pem` file downloads).
3. **Install App** → your account → **Only select repositories → oot-glitch-tracker**.
4. Repo **Settings → General → Pull Requests**: tick **Allow auto-merge**.
5. Repo **Settings → Rules → Rulesets → New branch ruleset**:
   - Target: default branch (`main`). Enforcement: Active.
   - **Bypass list:** Repository admin, and the `ogt-publisher` app.
   - Rules: **Require status checks to pass** with `content + TypeScript`, `edge (Workers)`,
     `site (Astro)`, `always-on worker (Python)`. Also **Block force pushes**.
   - The bypass lets you and the bot push to `main` directly; draft PRs wait for the checks
     and then auto-merge.
6. Repo **Settings → Secrets and variables → Actions → Variables → New repository variable**:
   `PUBLISHER_BOT_LOGIN` = `<app-name>[bot]` (e.g. `ogt-publisher[bot]`). CI uses it to check that
   the bot only touches `content/feed`, `content/evidence` and `content/sources.yml`.

**Send back:** nothing (the App ID goes into a secret in step 4). If you'd like, I can do 4–6 with
`gh`. Just say so.

## 4. Worker secrets

From `edge/`, after the first deploy. Each command prompts for the value:

```
npx wrangler secret put OWNER_EMAILS -c wrangler.hooks.jsonc
npx wrangler secret put OWNER_EMAILS -c wrangler.review.jsonc
npx wrangler secret put GITHUB_APP_ID -c wrangler.hooks.jsonc
npx wrangler secret put GITHUB_APP_ID -c wrangler.review.jsonc
npx wrangler secret put YOUTUBE_API_KEY -c wrangler.hooks.jsonc
npx wrangler secret put WEBSUB_SECRET_SEED -c wrangler.hooks.jsonc
```

- `OWNER_EMAILS`: the email you sign in to Access with.
- `WEBSUB_SECRET_SEED`: any long random string. To make one:
  `node -e "console.log(crypto.randomBytes(32).toString('hex'))"`.

The private key goes in from the file, so it never touches the clipboard (adjust the path):

```
npx wrangler secret put GITHUB_APP_PRIVATE_KEY -c wrangler.hooks.jsonc < "C:\path\to\ogt-publisher.private-key.pem"
npx wrangler secret put GITHUB_APP_PRIVATE_KEY -c wrangler.review.jsonc < "C:\path\to\ogt-publisher.private-key.pem"
```

Then move the `.pem` somewhere safe outside the repo, or delete it (you can generate a new one).

## 5. Deploys from GitHub Actions

1. Cloudflare dashboard → **My Profile → API Tokens → Create Token → Edit Cloudflare Workers**
   template. Add the permission **Account → D1 → Edit**. Limit it to your account.
2. Repo **Settings → Secrets and variables → Actions → New repository secret**:
   - `CLOUDFLARE_API_TOKEN`: the token.
   - `CLOUDFLARE_ACCOUNT_ID`: from the dashboard's Workers & Pages overview (right sidebar).
3. Start the first deploy: repo **Actions → deploy-edge → Run workflow** (or ask me to). From then
   on, every push to `main` that touches `edge/`, `schema/`, `config/` or `scripts/` deploys both
   Workers, applying D1 migrations first.

## 6. Discord application

1. <https://discord.com/developers/applications> → **New Application** (e.g. "OoT Remake Glitch Tracker").
2. **General Information:** copy the **Application ID** and **Public Key** into secrets:
   ```
   npx wrangler secret put DISCORD_APP_ID -c wrangler.hooks.jsonc
   npx wrangler secret put DISCORD_PUBLIC_KEY -c wrangler.hooks.jsonc
   ```
3. Same page, **Interactions Endpoint URL:**
   `https://ogt-hooks.<subdomain>.workers.dev/hooks/discord`. Discord sends a signed test request
   when you save; it only saves if the Worker answers correctly.
4. **Bot** tab → **Reset Token** (needed once, to register the commands). In the same terminal:
   ```
   set DISCORD_APP_ID=<application id>
   set DISCORD_BOT_TOKEN=<the token>
   npx tsx edge/scripts/register-discord-commands.ts
   ```
   (PowerShell: `$env:DISCORD_APP_ID="..."; $env:DISCORD_BOT_TOKEN="..."`.) Close that terminal afterwards.
5. **Installation** tab: Guild Install with the `applications.commands` scope. Open the install
   link and add the app to a test server. `/submit` and the "Send to tracker" message action appear
   within a few minutes.

## 7. Acceptance test (Phase 2 "Done when")

1. Pick a YouTube channel you control as the tracked test channel and send me its channel ID
   (`UC…`, under YouTube Studio → Settings → Channel → Advanced settings). I'll add it to
   `content/sources.yml`. Within the hour the Worker subscribes to its uploads.
2. Upload a **public** test video. It should appear in the review inbox at
   `https://ogt-review.<subdomain>.workers.dev/review/` within about 5 minutes.
3. Approve it (`a`). Within about 30 minutes it's in the Latest section on <https://remake.soh.tools>.
4. In your Discord test server, run `/submit url:<any link>`. It should appear in the inbox.

Afterwards, delete the test video's entry from `content/` (I can do this) so it doesn't stay on the site.
