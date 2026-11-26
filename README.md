# Attune

**Read the room without looking away.** Attendees tap *Didn't get that* in a Telegram Mini App; the speaker sees, on Even G2 glasses, how many people got lost and at which sentence, re-explains, and asks only those people *Is that clearer now?*

Built for [Heads Up: Even Realities](https://dorahacks.io/hackathon/even-realities/detail) · Track 01 Messaging & News + Best Telegram integration.

- Technical plan: [docs/TECH_PLAN.md](docs/TECH_PLAN.md)
- Build order and checklist: [docs/BUILD_ORDER.md](docs/BUILD_ORDER.md)
- Keys and accounts: [docs/KEYS.md](docs/KEYS.md)

## How it fits together

| Part | Folder | Runs on |
|---|---|---|
| Server: one Durable Object per talk (WebSockets, state, transcription) | `apps/server` | Cloudflare Workers |
| Glasses app for the speaker | `apps/glasses` | Even Realities app WebView → G2 |
| Mini App for attendees: captions, *Didn't get that*, *Is that clearer now?* | `apps/miniapp` | Telegram (served by the Worker at `/app/`) |
| Shared message types | `packages/protocol` | all of the above |

Speech-to-text: G2 mic (16 kHz) → glasses app (500 ms frames) → Durable Object → resampled to 24 kHz → OpenAI Realtime transcription → captions.

Understanding Loop: a *Didn't get that* tap links to the sentences of the last 20 s ([engine](apps/server/src/engine/understanding.ts)); when 3 people (or 15% of the room) mark the same moment, the lens tray shows `? 3`; the card shows `LOST · 3 of N`, a short topic (OpenAI) and the sentence; a tap asks only those people *Is that clearer now?* and the lens counts the answers live.

## Setup

Requirements: Node.js 20 or newer, npm.

```bash
npm install
cp apps/server/.dev.vars.example apps/server/.dev.vars   # skip if it already exists
```

Fill in `apps/server/.dev.vars` (how to get each key: [docs/KEYS.md](docs/KEYS.md)). The server runs without keys; transcription stays off until `OPENAI_API_KEY` is set.

## Run locally

```bash
npm run dev
```

| URL | What |
|---|---|
| <http://localhost:8787/health> | Server status (`openaiKey: set / missing`) |
| <http://localhost:5173> | Glasses app (open it in the simulator or on G2) |
| <http://localhost:5174> | Mini App in a plain browser (joins the `demo` talk as a guest) |

**Simulator** (no glasses needed), in a second terminal:

```bash
npm run sim
```

Click = tap, double-click = double tap, arrow keys = swipe. The simulator records from your laptop microphone; macOS asks for microphone permission the first time. For screen-only tests: `VITE_MIC=off npm run dev`.

**On G2:** enable Developer Mode ([docs/KEYS.md](docs/KEYS.md#4-even-hub-developer-access-to-run-on-g2)), then `npm run qr -w @attune/glasses` and scan the QR in the Even app.

**Test transcription without glasses** (macOS voice → server → OpenAI):

```bash
npm run fake-speaker -- --say "Which pricing do you prefer, per seat or per team?"
```

**Rehearse the Understanding Loop without people** (second terminal, keep it running):

```bash
npm run fake -- --people 23 --on "peak seat:6"
```

Then start the talk on the lens and play the demo talk:

```bash
npm run fake-speaker -- --demo --keep-live
```

Six fake attendees tap *Didn't get that* when the speaker says "peak seat"; a few seconds later the tray shows `? 6`. Tap to open the card, tap again to ask if it is clearer; the fake attendees answer. In the `fake` terminal: `l` = 3 more taps, `L` = 8, `u` = undo one, `q` = quit. Fake attendees join with Telegram `initData` signed by your bot token, exactly like real phones.

**Checks:** `npm test` (unit tests) · `npm run typecheck` · `npm run ws-check` (server WebSocket).

**End-to-end test** (about 75 s, macOS): every role is a script: the speaker in Telegram (updates posted to the bot webhook), the paired glasses, the speech, six attendees with signed Telegram `initData`. 36 checks: `/new` and pairing, the Understanding Loop, Voice-to-Poll, anonymous questions, the end of the talk.

```bash
npm run e2e                                              # local server
npm run e2e -- --url https://attune-dev.<account>.workers.dev
```

## Deploy (Cloudflare, free plan)

```bash
npm run deploy:dev                                       # builds the Mini App, deploys attune-dev
npm run secrets:dev                                      # copies the secrets from apps/server/.dev.vars, prints none
npm run telegram:dev -- https://attune-dev.<account>.workers.dev   # webhook, commands
```

Then in @BotFather turn on inline mode (`/setinline`) and set the Main Mini App to `https://attune-dev.<account>.workers.dev/app/` (see [KEYS.md](docs/KEYS.md#2-telegram-bot-token-dev-bot)). Open the dev bot and send `/new`. The Mini App opens at `https://attune-dev.<account>.workers.dev/app/?talk=demo` (ours: <https://attune-dev.harrietsjpark.workers.dev/app/>). First deploy on a new Cloudflare account: open **Workers & Pages** once in the [dashboard](https://dash.cloudflare.com) so it creates your `workers.dev` subdomain.

## Speaker flow (Telegram + glasses)

1. In the bot chat, send `/new` and the talk title. The bot replies with a QR for the slides, *Copy link* and *Share to a group* (posts a *Join* button via inline mode; the bot never joins the group).
2. On the glasses, open Attune. The first time, the lens shows a 6-digit code: send it to the bot (or tap *Connect Telegram* on the phone). From then on the lens opens your newest talk.
3. Tap to start. Recording starts only then.

Local development skips pairing and uses the open `demo` talk. To try pairing against the deployed server:

```bash
VITE_TALK_ID= VITE_SERVER_URL=https://attune-dev.<account>.workers.dev npm run dev
```

## Speaker controls on the glasses

| Screen | Tap | Double tap |
|---|---|---|
| Ready | Start the talk (recording starts here) | Exit |
| Live, empty tray | — | Menu: pause, end, back |
| Live, tray has items | Open the boxed item (swipe moves the box) | Menu |
| Confusion card | Ask the people who got lost *Is that clearer now?* | Back |
| Checking | Done: one result line, the item leaves the tray | Back, keep counting |
| Poll suggestion (heard in your voice) | Start the poll (swipe: say it again) | Ignore |
| Poll running | Close and show results | Cancel the poll |
| Question (swipe: next question) | Answering now | Back |
| Answering | Done | Back, not answered |
| Paused | Resume | Menu |

## What existed before Nov 23, 2026

Nothing in this repository. It uses open-source libraries (see each `package.json`) and the Even Hub SDK, CLI and simulator. Lens design captures in `docs/design/` were rendered in the Even Hub simulator during the hackathon week.
