# Development

Everything beyond the quick start in the [README](../README.md): local URLs, running on G2, testing without people, deploying, and recording the demo video.

## Local URLs

`npm run dev` starts all three apps:

| URL | What |
|---|---|
| <http://localhost:8787/health> | Server status (`openaiKey: set / missing`) |
| <http://localhost:5173> | Glasses app (open it in the simulator or on G2) |
| <http://localhost:5174> | Mini App in a plain browser (joins the `demo` talk as a guest) |

Simulator: `npm run sim`. Click = tap, double-click = double tap, arrow keys = swipe. It records from your laptop microphone (macOS asks for permission the first time). Screen-only tests: `VITE_MIC=off npm run dev`.

Local development skips pairing and uses the open `demo` talk. To pair against a deployed server instead:

```bash
VITE_TALK_ID= VITE_SERVER_URL=https://attune-dev.<account>.workers.dev npm run dev
```

## Packaging (.ehpk)

```bash
VITE_SERVER_URL=https://attune-dev.<account>.workers.dev npm run pack -w @attune/glasses   # → apps/glasses/attune.ehpk
```

The Even Hub icon is `apps/glasses/icon.png` (24 × 24, only #F4F4F4 in 2 × 2 blocks, as the store requires): a raised hand, the room's way to say "wait, I didn't get that". To list the app: `evenhub create apps/glasses/attune.ehpk --name "Attune" --tagline "Know when your audience is lost" --icon apps/glasses/icon.png` (needs `evenhub login`).

The build has the server address baked in, opens the pairing screen on first run, and records from the G2 microphone. No keys are in it (they stay in Cloudflare secrets). The server address must also be in `app.json`'s network whitelist (`https://` and `wss://`). To try the exact build in the simulator: `npx vite preview --port 4173` in `apps/glasses`, then `npx evenhub-simulator http://localhost:4173`.

## On G2

Enable developer access ([KEYS.md](KEYS.md#4-even-hub-developer-access-to-run-on-g2)), then `npm run qr -w @attune/glasses` and scan the QR in the Even Realities app.

## Speaker flow

1. In the bot chat, send `/new` and the talk title. The bot replies with a QR for the slides, *Copy link* and *Share to a group* (a *Join* button posted through inline mode; the bot never joins the group).
2. Open Attune on the glasses. The first time, the lens shows a 6-digit code: send it to the bot, or tap *Connect Telegram* on the phone. After that the lens opens your newest talk.
3. Tap to start. Recording starts only then.

## Glasses controls

| Screen | Tap | Double tap |
|---|---|---|
| Ready | Start the talk (recording starts here) | Exit |
| Live, empty tray | — | Menu: pause, end, back |
| Live, tray has items | Open the boxed item (swipe moves the box) | Menu |
| Confusion card | Ask the people who got lost *Is that clearer now?* | Back |
| Checking | Done: one result line, the item leaves the tray | Back, keep counting |
| Poll suggestion | Start the poll (swipe: say it again) | Ignore |
| Poll running | Close and show results | Cancel the poll |
| Question (swipe: next question) | Answering now | Back |
| Answering | Done | Back, not answered |
| Paused | Resume | Menu |
| Ended (recap) | — | Exit |

## Testing without people

Transcription without glasses (macOS voice → server → OpenAI):

```bash
npm run fake-speaker -- --say "Which pricing do you prefer, per seat or per team?"
```

The Understanding Loop with a fake room (keep it running), then the demo talk:

```bash
npm run fake -- --people 23 --on "peak seat:6"
npm run fake-speaker -- --demo --keep-live
```

Six fake attendees tap *Didn't get that* at "peak seat"; a few seconds later the tray shows `? 6`. In the `fake` terminal: `l` = 3 more taps, `L` = 8, `u` = undo one, `q` = quit. Fake attendees sign in with Telegram `initData` signed by your bot token, like real phones.

Checks: `npm test` (60 unit tests) · `npm run typecheck` · `npm run ws-check`.

End-to-end test (about 75 s, macOS). Every role is a script: the speaker in Telegram (updates posted to the bot webhook), the paired glasses, the voice, six attendees. 43 checks, from `/new` and pairing to everyone's notes and the deleted transcript.

```bash
npm run e2e                                                  # local server
npm run e2e -- --url https://attune-dev.<account>.workers.dev
```

## Deploy (Cloudflare, free plan)

```bash
npm run deploy:dev                                           # builds the Mini App, deploys attune-dev
npm run secrets:dev                                          # copies the 4 secrets from apps/server/.dev.vars, prints none
npm run telegram:dev -- https://attune-dev.<account>.workers.dev   # webhook and commands
```

In [@BotFather](https://t.me/BotFather): turn on inline mode (`/setinline`) and set the Main Mini App to `https://attune-dev.<account>.workers.dev/app/` ([KEYS.md](KEYS.md#2-telegram-bot-token-dev-bot)). On a new Cloudflare account, open **Workers & Pages** once in the [dashboard](https://dash.cloudflare.com) so it creates your `workers.dev` subdomain.

## Recording the demo video

One command plays a whole talk against a real server and films it at 1920×1080: the lens from the simulator on the left, two attendee phones running the real Mini App on the right, every tap automated, with step captions and the speaker's voice.

```bash
VITE_TALK_ID= VITE_MIC=off VITE_SERVER_URL=https://attune-dev.<account>.workers.dev npm run dev   # terminal 1
npm run sim                                                         # terminal 2, on the pairing screen
npm run demo:record -- --url https://attune-dev.<account>.workers.dev   # terminal 3
```

Output: `recordings/attune-demo-<time>.mp4`, a `.chapters.txt` with the time of each step, and stills. Needs macOS (`say`, `afconvert`, `swift`) and Google Chrome.

- **Voice:** with `ELEVENLABS_API_KEY` in `apps/server/.dev.vars` (or `.env`), the lines are spoken by [ElevenLabs](https://elevenlabs.io); pick a voice with `--voice-id <id>`. Clips are cached in `scripts/audio/`, so re-takes are free. `--voice-only` makes the clips and stops so you can listen first. Your own voice: record the 11 lines in `scripts/demo/record.mjs` as `01.m4a` … `11.m4a` and add `--voice-dir <folder>`.
- **Phone frame:** it stands in for the Telegram client. Like Telegram Web, it passes signed `initData` in the URL and draws the main button.
- **The full cut:** `npm run demo:edit` turns the latest take into the submission video: the opening and closing in the speaker's view (two Pexels clips in `recordings/stock/` with the real lens frames on top), the take in between with waits sped up, a title and an end card. Output: `recordings/attune-video-<time>.mp4` and a `.cues.txt` with the time of each voice-over line. Add `--vo <folder>` with `vo1.m4a` … `vo9b.m4a` to lay the voice-over on top; the talk is turned down under each line.
- Storyboard and script: [DEMO_VIDEO.md](DEMO_VIDEO.md).
