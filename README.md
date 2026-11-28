<p align="center">
  <img src=".github/media/logo/attune-icon-tile.png" width="96" alt="Attune icon: a raised hand in pixel art" />
</p>

<h1 align="center">Attune</h1>

<p align="center">
  <strong>Read the room without looking away.</strong><br />
  The audience reacts in Telegram. The speaker sees it on Even G2, while still talking.
</p>

<p align="center">
  <a href="https://youtu.be/038dZm8T92U"><strong>▶ Watch the demo video (2:41)</strong></a>
</p>

[![The speaker's G2 lens showing LOST · 6 of 23 and the sentence; attendee A's phone shows the sentence they flagged, attendee B's the buttons](.github/media/demo-stage.jpg)](https://youtu.be/038dZm8T92U)
<p align="center"><sub>The speaker's lens in the Even Hub simulator (left) and two attendees in Telegram (right).</sub></p>

## Why

*"Does that make sense?"* People nod, even when they're lost. Nobody wants to interrupt, and the speaker can't check a phone mid-sentence.

With Attune, the audience says it quietly in Telegram, and the speaker sees a small signal at the edge of the glasses.

## How it works

You're explaining pricing to 23 people. Six of them don't follow one sentence. Nobody raises a hand.

1. They tap **Didn't get that** in Telegram. Each tap is linked to the sentence just said.
2. `? 6` appears at the edge of the lens. You keep talking.
3. **Tap.** The lens shows `LOST · 6 of 23`, a short topic and the sentence.
4. You explain it again. **Tap.** Only those six get *Is that clearer now?*
5. **Tap.** The lens shows `Clearer now · 5 of 6 · Still lost 1`.

Three taps. No typing, no phone, no looking away.

| ![CHECKING · asked the 6 who were lost, answers coming in](.github/media/lens/checking.png) | ![Clearer now · 5 of 6 · Still lost 1, back at the edge of the lens](.github/media/lens/result.png) |
|:---:|:---:|
| Asking only those six | The result, back at the edge |

## Also in a talk

- **Good point.** People tap 👍 when something lands; the lens shows a quiet count.
- **Poll by voice.** Ask a question out loud and it becomes a poll on the lens. Tap to send, tap to close.
- **Anonymous questions.** Asked and upvoted without names; the top one shows on the lens.
- **Catch me up.** The last five minutes in three lines, just for the person who asks.
- **Notes and recap.** Each person gets their own notes; the speaker gets a recap in Telegram.

## On the lens

The middle of the lens stays empty until the speaker taps; everything waits at the edge. Tap to open, swipe for the next card, double tap to go back. Real frames at 576 × 288, enlarged:

| ![A poll heard in the speaker's voice](.github/media/lens/poll-suggestion.png) | ![The most upvoted question](.github/media/lens/question.png) |
|:---:|:---:|
| A poll from a question said out loud | The top question |
| ![The poll's votes, seen only by the speaker](.github/media/lens/poll-live.png) | ![The recap after the talk](.github/media/lens/recap.png) |
| Votes, seen only by the speaker | The recap after the talk |

## Telegram

- **Bot.** `/new` creates a talk and replies with a QR code for your slides, a link, and *Share to a group* (posted through inline mode, so the bot never joins the group). It also pairs the glasses and sends the recap and notes.
- **Mini App.** People join from the QR in Telegram with no extra app or separate Attune account. It uses Telegram's theme, main button and write-access prompt; the server checks the signed `initData`, and each person is an anonymous ID for that talk.

## Privacy

- Nothing is transcribed until the speaker taps *Start*. Audio is never stored.
- The speaker sees counts, never names.
- Attune clears the full transcript from the talk's storage when the talk ends. The recap and personal notes can contain selected excerpts.
- Diagnostic logs omit captions, quotes, and other talk text.
- Questions pass a word filter and an AI check before anyone sees them.

## How it's built

```mermaid
flowchart LR
  G2["Even G2"] <-->|"Even Hub SDK"| G["Glasses app"]
  M["Mini App in Telegram"]
  G <-->|"mic audio / lens updates"| DO["Cloudflare Durable Object<br/>(one per talk)"]
  M <-->|"taps, votes, questions / captions"| DO
  DO <--> STT["OpenAI Realtime<br/>transcription"]
  DO --> AI["OpenAI<br/>topics, polls, recap"]
  TG["Telegram bot"] <--> DO
```

- **Server** (`apps/server`): Cloudflare Workers, one Durable Object per talk. It transcribes the speaker and links each tap to the sentence just said.
- **Glasses** (`apps/glasses`): TypeScript and the Even Hub SDK.
- **Mini App** (`apps/miniapp`): TypeScript, no framework, served by the same Worker.
- **AI** (OpenAI): live transcription, topics, polls, moderation, Catch me up and the recap.

Tested with 80 unit tests and a 47-check end-to-end run in which the speaker, the glasses, the voice and the audience are all scripts.

## Run it

With Node.js 20+, you can try the local simulator and browser preview without API keys. Add an OpenAI API key for live captions and AI features. Follow the Telegram setup below to test pairing and bot messages.

```bash
npm install
npm run dev    # server :8787 · glasses app :5173 · Mini App :5174
npm run sim    # in a second terminal: the Even Hub simulator
```

`npm run sim` uses the simulator installed by `npm install`.

Join at <http://localhost:5174> and click the lens in the simulator to start a demo talk.

For live captions, copy `apps/server/.dev.vars.example` to `apps/server/.dev.vars`, set `OPENAI_API_KEY`, and restart `npm run dev`. Start the talk and speak into your laptop microphone.

**Deploy** to Cloudflare (free plan):

```bash
npm run deploy:dev && npm run secrets:dev
npm run telegram:dev -- https://attune-dev.<account>.workers.dev
```

**On G2:** install `attune.ehpk` from [Releases](https://github.com/harrietPark/Attune/releases), open Attune, and send the 6-digit code on the lens to the bot.

<details>
<summary><strong>Keys and accounts</strong></summary>

<br />

Every secret goes in `apps/server/.dev.vars` (git-ignored). A deployed server reads them from Cloudflare instead: `npm run secrets:dev` copies them there without printing them.

- **OpenAI API key.** Add a little credit, then create a key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys) and set `OPENAI_API_KEY=`. <http://localhost:8787/health> then shows `"openaiKey": "set"`.
- **Telegram bot token.** Send `/newbot` to [@BotFather](https://t.me/BotFather) and set `TELEGRAM_BOT_TOKEN=`. After the first deploy, in BotFather: turn on inline mode (`/setinline`, for *Share to a group*) and set the bot's Main Mini App to `https://attune-dev.<account>.workers.dev/app/`.
- **Two random secrets.** `TELEGRAM_WEBHOOK_SECRET=` and `PAIRING_SECRET=`, each from `openssl rand -hex 24`.
- **Cloudflare.** Sign up (free plan), run `npx wrangler login`, and open **Workers & Pages** once in the [dashboard](https://dash.cloudflare.com) so your `workers.dev` subdomain exists.
- **Even Hub developer access** (for G2). Register in the [Even Realities app](https://evenapp.evenrealities.com), sign in once at [hub.evenrealities.com](https://hub.evenrealities.com/login) with the same account (this turns on Developer Mode), then reopen the app.

</details>

<details>
<summary><strong>Developing and testing</strong></summary>

<br />

- **Simulator.** Click = tap, double-click = double tap, arrow keys = swipe. It listens to your laptop microphone; `VITE_MIC=off npm run dev` for screen-only tests.
- **G2 during development.** `npm run qr -w @attune/glasses`, then scan it in the Even app's developer section.
- **Against a deployed server.** `VITE_TALK_ID= VITE_SERVER_URL=https://attune-dev.<account>.workers.dev npm run dev`: the lens shows a 6-digit code to send to the bot.
- **The `.ehpk`.** `VITE_SERVER_URL=https://attune-dev.<account>.workers.dev npm run pack -w @attune/glasses` writes `apps/glasses/attune.ehpk`. No keys go into it; the server address must be in `app.json`'s network whitelist.
- **A fake room.** `npm run fake -- --people 23 --on "peak seat:6"`, then `npm run fake-speaker -- --demo --keep-live`: six fake attendees tap at "peak seat" and the lens shows `? 6`.
- **Checks.** `npm test` (80 unit tests), `npm run typecheck`, `npm run e2e` (47 checks; add `--url <server>` for a deployed one).

| On the lens | Tap | Double tap |
|---|---|---|
| Ready | Start the talk (recording starts here) | Exit |
| Live | Open the boxed item (swipe moves the box) | Menu: pause, end |
| Confusion card | Ask those people *Is that clearer now?* | Back |
| Checking | Done: one result line | Back, keep counting |
| Poll suggestion | Start the poll (swipe: say it again) | Ignore |
| Poll running | Close and show results | Cancel |
| Question (swipe: next) | Answering now | Back |
| Answering | Done | Back, not answered |

</details>
---

Built by [Seonjeong Park](https://github.com/harrietPark). Nothing in this repository existed before 23 November 2026; it uses open-source libraries and the Even Hub SDK, CLI and simulator.

<p align="center">
  <strong>Good communication isn't just about speaking. It's about understanding each other.</strong>
</p>
