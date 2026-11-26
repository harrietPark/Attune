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
| Mini App for attendees (Phase 0: a caption viewer) | `apps/miniapp` | Telegram |
| Shared message types | `packages/protocol` | all of the above |

Speech-to-text: G2 mic (16 kHz) → glasses app (500 ms frames) → Durable Object → resampled to 24 kHz → OpenAI Realtime transcription → captions.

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
| <http://localhost:5174> | Caption viewer, joins the `demo` talk as an attendee |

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

**Checks:** `npm test` (unit tests) · `npm run typecheck` · `npm run ws-check` (server WebSocket).

## Speaker controls on the glasses

| Screen | Tap | Double tap |
|---|---|---|
| Ready | Start the talk (recording starts here) | Exit |
| Live | — | Menu: pause, end, back |
| Paused | Resume | Menu |

## What existed before Nov 23, 2026

Nothing in this repository. It uses open-source libraries (see each `package.json`) and the Even Hub SDK, CLI and simulator. Lens design captures in `docs/design/` were rendered in the Even Hub simulator during the hackathon week.
