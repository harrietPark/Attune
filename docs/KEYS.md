# Keys and accounts

Every secret goes into **one file**: `apps/server/.dev.vars` (already created, git-ignored). Open it, paste each value after the `=`, save, and restart the server. Never paste keys into chat, issues or commits. If a key leaks, revoke it at the link below and make a new one.

| What | Needed for | Goes in | Status |
|---|---|---|---|
| OpenAI API key | Step 4 (transcription), later AI features | `OPENAI_API_KEY=` in `apps/server/.dev.vars` | **You** |
| Telegram dev bot token | Step 5 (Mini App) | `TELEGRAM_BOT_TOKEN=` in `apps/server/.dev.vars` | **You** |
| Telegram webhook secret | Step 6 | `TELEGRAM_WEBHOOK_SECRET=` | Already generated |
| Pairing secret | Step 13 | `PAIRING_SECRET=` | Already generated |
| Cloudflare account + `wrangler login` | Step 6 (deploy) | Your terminal (no file) | **You** |
| Even Hub developer access | Testing on G2 | Even Realities app (no file) | **You** |

Deployed servers read secrets from Cloudflare instead of this file: `npm run secrets:dev` copies them from `.dev.vars` without printing them. For production, put the prod bot's values in `apps/server/.prod.vars` (git-ignored) and run `npm run secrets:prod`.

## 1. OpenAI API key

1. Sign in at [platform.openai.com](https://platform.openai.com).
2. Add a little credit: **Settings → Billing** ([billing page](https://platform.openai.com/settings/organization/billing/overview)). API calls fail on an empty balance; a few dollars covers all rehearsals.
3. Open **API keys**: [platform.openai.com/api-keys](https://platform.openai.com/api-keys) → **Create new secret key**.
   - Name: `attune-dev` · Project: Default · Permissions: All
4. Copy the key right away (it starts with `sk-`; it is shown only once).
5. Paste it into `apps/server/.dev.vars`:
   ```
   OPENAI_API_KEY=sk-...
   ```
6. Restart the server (`npm run dev`), then check:
   - <http://localhost:8787/health> shows `"openaiKey": "set"`
   - `npm run fake-speaker -- --say "Which pricing do you prefer, per seat or per team?"` prints a `CAPTION` line

Transcription uses `gpt-live-transcribe` ([docs](https://developers.openai.com/api/docs/guides/realtime-transcription)). If the server log says the model is not available to your account, change `STT_MODEL` in `apps/server/wrangler.toml`.

## 2. Telegram bot token (dev bot)

1. In Telegram, open [@BotFather](https://t.me/BotFather) and send `/newbot`.
2. Name: `Attune Dev`. Username: anything ending in `bot`, for example `attune_dev_yourname_bot`.
3. BotFather replies with a token like `123456789:AAH...`. Copy it.
4. Paste it into `apps/server/.dev.vars`:
   ```
   TELEGRAM_BOT_TOKEN=123456789:AAH...
   ```
5. Later (step 12) make a second bot for production the same way; its token goes into Cloudflare, not this file.

Two settings only BotFather can change (needed after the first deploy, step 6):

- **Inline mode** (for *Share to a group*): send `/setinline`, pick the bot, send a placeholder such as `Share a talk…`.
- **Main Mini App** (so QR codes and links `t.me/<bot>?startapp=<talk>` open Attune directly): `/mybots` → the bot → **Bot Settings** → **Configure Mini App** → **Enable Mini App** → send `https://attune-dev.<account>.workers.dev/app/`.

Leaked token? In BotFather: `/mybots` → your bot → **API Token** → **Revoke current token**.

## 3. Cloudflare account and login

1. Sign up (free plan): [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up), then verify your email.
2. In a terminal, from the `Attune` folder:
   ```bash
   npx wrangler login
   ```
   A browser tab opens; click **Allow**.
3. Check it worked:
   ```bash
   npx wrangler whoami
   ```
   It prints your account name and ID. Nothing to paste anywhere.
4. Once per account, before the first deploy: open **Workers & Pages** in the [Cloudflare dashboard](https://dash.cloudflare.com). Opening it creates your free `workers.dev` subdomain (the deploy fails with code 10063 until then).
5. Deploy and copy the secrets into Cloudflare (no values are printed):
   ```bash
   npm run deploy:dev
   npm run secrets:dev
   ```

## 4. Even Hub developer access (to run on G2)

1. On your phone, install the Even Realities app from [evenapp.evenrealities.com](https://evenapp.evenrealities.com) and **register inside the app** (the website has no sign-up).
2. Pair the glasses: **Devices → Add device → Even G2**, then install the firmware update the app offers. New glasses are in shipping mode: put both arms in the plugged-in charging case first.
3. On your laptop, sign in once at [hub.evenrealities.com/login](https://hub.evenrealities.com/login) with the same account. This turns on Developer Mode (there is no switch).
4. Force-quit the Even app (swipe it away) and reopen it. The **Even Hub** tab now shows a developer section with **Scan QR** at the top right.
5. With `npm run dev` running, show the QR on your laptop:
   ```bash
   npm run qr -w @attune/glasses
   ```
   and scan it from the developer section. The QR scans but nothing loads? Allow `node` in **System Settings → Network → Firewall → Options**, or put the laptop on the phone's hotspot ([guide](https://hub.evenrealities.com/docs/get-started/quickstart/hardware)).
6. Only for packaging and uploading later: `npx evenhub login` with the same account (it asks for your password in the terminal).

## 5. The two random secrets

`TELEGRAM_WEBHOOK_SECRET` and `PAIRING_SECRET` are already filled in with random values. To make new ones:

```bash
openssl rand -hex 24
```
