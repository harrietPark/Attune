# Attune — technical plan

> **Read the room without looking away.** Attendees tap *Didn't get that* in a Telegram Mini App; the speaker sees, on Even G2 glasses, how many people got lost and at which sentence, re-explains, and asks only those people *Is that clearer now?*

Build order and checklist: [BUILD_ORDER.md](BUILD_ORDER.md) · Hackathon: [Heads Up: Even Realities](https://dorahacks.io/hackathon/even-realities/detail) (Track 01 Messaging & News + Best Telegram integration, deadline **Nov 29, 19:59 UTC**)

## 1. What judges score, and where Attune earns it

| Criterion | Weight | How Attune meets it |
|---|---|---|
| Usefulness on G2 | 30% | The speaker learns who is lost without looking down or stopping. Only possible with a display in the speaker's eyeline. |
| Read and write | 25% | Read: one tray signal, one two-line card. Write: one tap sends the clarity check; the speaker's own voice creates a poll; tap marks a question as answering. |
| Technical execution | 20% | Real speech-to-text on G2 mic audio, live loop between Telegram and G2, works end to end on device and simulator. |
| UX for display and voice | 15% | Center of the lens stays empty; one selection box shows what a tap opens; voice-to-poll and "say it again". |
| Business potential and safety | 10% | Talks, classes, meetups; anonymous by design, recording only on tap, audio never stored. |

## 2. System

```mermaid
flowchart LR
  subgraph Phone["Speaker phone"]
    G["Glasses app<br/>Even app WebView"]
  end
  G2["Even G2 + R1 ring"] <-->|"BLE, Even Hub SDK"| G
  subgraph Attendee["Attendee phone"]
    M["Mini App<br/>inside Telegram"]
  end
  subgraph CF["Cloudflare Workers (free plan)"]
    W["Worker<br/>routes, Mini App files, bot webhook"]
    DO["Durable Object per talk<br/>WebSockets, state, engine, SQLite"]
  end
  G <-->|"wss: audio up, screens down"| DO
  M <-->|"wss: taps, questions, votes / captions, checks"| DO
  W --> DO
  DO <-->|"wss: 24 kHz audio / transcripts"| STT[("OpenAI Realtime<br/>transcription")]
  DO --> AI[("OpenAI API<br/>labels, polls, filter, notes")]
  TG[("Telegram Bot API")] -->|"webhook"| W
  W --> TG
```

Each talk lives in **one Durable Object**: it holds the WebSockets of the glasses and every attendee, the talk's live state, the understanding engine, and a small SQLite store. The Worker in front serves the Mini App's static files, sends `/ws?talk=…` to that talk's Durable Object, and receives the Telegram bot's webhook. One origin, one URL to whitelist: `https://attune.<account>.workers.dev`.

## 3. Stack and repo layout

| Part | Choice | Why |
|---|---|---|
| Language | TypeScript everywhere | One protocol type file shared by all three apps |
| Workspaces | npm workspaces | No extra tooling |
| Server | [Cloudflare Workers](https://developers.cloudflare.com/workers/) + [Durable Objects](https://developers.cloudflare.com/durable-objects/), [Hono](https://hono.dev) for routes, [grammY](https://grammy.dev) in webhook mode | Free plan, always on, fixed HTTPS URL; a Durable Object is a natural "room" for WebSockets |
| Glasses app | Vite + TS + `@evenrealities/even_hub_sdk` 0.0.16 | Official template; packs to `.ehpk` with `evenhub pack` |
| Mini App | Vite + TS + `telegram-web-app.js`, no framework | Few screens; Telegram theme variables do the styling |
| Speech-to-text | [OpenAI Realtime transcription](https://developers.openai.com/api/reference/resources/realtime/subresources/transcription_sessions/methods/create) over a WebSocket opened by the Durable Object | One provider and one key with the AI calls; behind an adapter so another provider can swap in if the spike is too slow |
| AI | OpenAI API via the official `openai` npm SDK, small fast model, JSON-schema structured outputs | Topic labels, poll detection, question filter, catch-up, notes |
| Storage | Durable Object SQLite (talks, glasses pairing) + memory for live state | Nothing else needs to survive |
| Tests | Vitest (engine and protocol are plain TS), Even Hub simulator automation (lens screenshots), fake-audience script | The loop can be exercised without 20 people |

```
Attune/
├─ apps/
│  ├─ server/      Worker + TalkRoom Durable Object, wrangler.toml; modules: hub, stt, engine, polls, questions, notes, bot
│  ├─ glasses/     Even Hub app: state machine, renderer, input, mic capture, app.json
│  └─ miniapp/     Telegram Mini App: join, live, questions, sheets, notes (built into the Worker's static assets)
├─ packages/
│  └─ protocol/    WebSocket message types, constants, thresholds
├─ scripts/        fake-audience.ts, capture-lens.py
├─ docs/           TECH_PLAN.md, BUILD_ORDER.md, design captures
├─ .env.example    local secrets for `wrangler dev` (.dev.vars) and scripts
└─ README.md       setup, architecture, what existed before Nov 23
```

## 4. Hosting, dev loop, configuration and cost

| Concern | Dev | Production / demo |
|---|---|---|
| Server | `wrangler dev` on the laptop (local Durable Objects) | `wrangler deploy` → `https://attune.<account>.workers.dev` |
| Two environments | `dev` Worker with the dev bot | `prod` Worker with the prod bot (wrangler environments) |
| Glasses app | Vite on LAN; `evenhub qr --url http://<LAN-IP>:5173` → scan in the Even app; simulator for screenshots | `.ehpk` from `evenhub pack`, `app.json` whitelists the Worker URL |
| Mini App | Browser at `localhost` with a dev-only mocked `initData` | Served by the Worker at `/app`; set as the bot's Main Mini App in @BotFather |
| Bot | Webhook to the deployed `dev` Worker | Webhook to the `prod` Worker, verified with Telegram's `secret_token` header |

Telegram only opens Mini Apps over HTTPS, so phone tests use the deployed `dev` Worker from Phase 1 on; deploys take seconds. Even Hub runs the app in a real WebView: the Worker sends CORS headers and is listed in `app.json`:

```json
"permissions": [
  { "name": "network", "desc": "Connect to the Attune server", "whitelist": ["https://attune.<account>.workers.dev"] },
  { "name": "g2-microphone", "desc": "Transcribe the talk while recording" }
]
```

Secrets (`.dev.vars` locally, `wrangler secret put` in Cloudflare, never in git or the `.ehpk`): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `OPENAI_API_KEY`, `PAIRING_SECRET`. `.env`, `.dev.vars` and `*.ehpk` are gitignored in the first commit.

**Staying inside the free plan** ([limits](https://developers.cloudflare.com/durable-objects/platform/limits/)): over the limit, calls fail instead of billing.

| Free quota per day | Attune per talk-hour (30 people) | How |
|---|---|---|
| 100,000 Durable Object requests | Audio 7,200 (500 ms frames) + batch alarms ≈ 600 + attendee actions ≈ 300 + keep-alive pings ≈ 4,300 if they count ≈ **12,400** worst case → about 8 talk-hours a day | 500 ms audio frames; pings every 25 s and answered by `setWebSocketAutoResponse` (no wake-up, no duration); Cloudflare bills incoming WebSocket messages at 20:1, but its docs do not say whether that ratio applies to the free daily limit, so the worst case assumes it does not |
| 13,000 GB-s duration | ≈ 450 GB-s | WebSocket Hibernation API; auto-responses add no duration |
| 100,000 SQLite rows written | ≈ 1,300 (engine saved at each batch tick, alarms count as a write) | Live state in memory, saved at ticks |

Source: [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) (free limits reset at 00:00 UTC; over a limit, further operations fail instead of billing).

Only OpenAI is paid (per minute of audio and per token); expect a few dollars across all rehearsals. See [OpenAI pricing](https://openai.com/api/pricing).

## 5. Identity, privacy and safety

- **Attendees:** every Mini App connection sends Telegram `initData`; the Worker verifies the HMAC (secret = HMAC-SHA256 of the bot token with key `"WebAppData"`) and rejects `auth_date` older than 24 h. The Telegram user ID is mapped to a random per-talk key; names and keys never leave the server.
- **Speaker:** owns talks by Telegram user ID (a `Directory` Durable Object keeps talks, pairing codes and hashed device tokens). Glasses pair once: the lens shows a 6-digit code (or the phone opens `t.me/<bot>?start=pair_<id>`), the speaker sends it to the bot, the glasses receive a device token and from then on open the speaker's newest talk. Codes are single use and expire after 10 minutes; 6 wrong codes per 10 minutes per Telegram account. Talks made with `/new` accept only the owner's paired glasses as speaker.
- **Recording:** mic opens only on *Start the talk*; audio is streamed to transcription and never stored; captions live in memory and are deleted after notes are generated.
- **Anonymity on the lens:** counts are sent in batches every 5 s + 0–3 s jitter; a confusion signal needs ≥ 3 people.
- **Abuse:** questions pass a word list and an AI check before anyone sees them; 3 questions per person; one *Didn't get that* per person per span.
- **Bot:** never joins attendee groups (sharing uses inline mode), never an admin.

## 6. Real-time protocol (`packages/protocol`)

One WebSocket per client at `/ws?talk=<id>`. JSON text frames, plus binary frames for audio.

Types live in [`packages/protocol/src/index.ts`](../packages/protocol/src/index.ts). Built so far (Phase 1):

| Direction | Message | Payload |
|---|---|---|
| glasses → server | `hello` | `{ role: "speaker" }` (pairing token from step 13) |
| glasses → server | binary | PCM 16 kHz s16le mono, 500 ms per frame (16,000 bytes), only while recording |
| glasses → server | `action` | `start_talk`, `pause`, `resume`, `end_talk` (`reset_talk` on a local server) |
| glasses → server | `open_item`, `send_check`, `close_check` | `{ id }`, `{ spanId }`, `{}` |
| server → glasses | `talk`, `stt` | talk state for the strip; transcription status |
| server → glasses | `tray` | `{ items: [{ id, kind: "lost", count, people, topic, quote, checking }] }`, newest first, batched |
| server → glasses | `check` | `{ id, spanId, topic, asked, clearer, stillLost, open }` live; `open: false` once done → result line |
| miniapp → server | `hello` | `{ role: "attendee", initData }` (or `guestId` where guests are allowed) |
| miniapp → server | `lost` / `undo_lost` | `{ sentenceId? }` when a caption line is tapped |
| miniapp → server | `clarity` | `{ checkId, answer: "clearer" \| "still_lost" }` |
| server → miniapp | `welcome`, `talk`, `caption`, `caption_partial` | anonymous join; talk state; captions |
| server → miniapp | `me` | the person's own marks `{ id, pending, focusId, others }` (only to them) |
| server → miniapp | `ask_clarity` / `clarity_closed` | only to the people who marked that span |

Planned: `ask`, `upvote`, `vote`, `catchup`, `questions`, `poll`, `notes` (Phases 3–4).

Clients reconnect with backoff and receive a full state snapshot on `hello`.

**Speech-to-text path inside the Durable Object:** receive 16 kHz frames → resample to 24 kHz (OpenAI's Realtime transcription only accepts 24 kHz PCM) → base64 → `input_audio_buffer.append` on one upstream WebSocket per live talk → completed transcripts become sentences `{ id, t0, t1, text }`.

## 7. Understanding engine

Inputs: finalized sentences `{ id, t0, t1, text }` and lost marks `{ key, t }`. Timers use Durable Object alarms.

1. **Link.** A tap at time `t` links to sentences overlapping `[t − 20 s, t]`; a tapped caption line links to that sentence.
2. **Span.** Adjacent sentences with marks merge into one span: `{ id, sentenceIds, markers: Set<key>, firstMark, lastMark, state }`.
3. **Signal.** When `markers.size ≥ max(3, ceil(0.15 × people))`, the span becomes `signaled`, a tray item appears, and the AI names the topic once (`{ topic: string ≤ 24 chars }`; fallback: first 4 words of the most-marked sentence).
4. **Card.** `LOST · {n} of {N}` / topic / most-marked sentence (truncated with `pxTruncate`).
5. **Check.** Speaker tap → `check` to that span's markers only → answers `clearer | still_lost` → live counts → tap closes → result line for 5 s. The sentences between card open and check are stored as the re-explanation for notes.
6. **Lifecycle.** `active → signaled → handled` (checked or dismissed), or `→ stale` when no new marks arrive for 120 s. Handled and stale spans leave the tray and go to the recap.

| Parameter | Start value | Tune in rehearsal |
|---|---|---|
| Link window | 20 s | 15–30 s |
| Reaction lag (which caption line is "lost here") | 2.5 s | 1.5–4 s |
| Threshold | 1 tap (the corner count grows from there) | |
| Stale after | 120 s without new marks | |
| Lens batch | 5 s + 0–3 s jitter | longer if counts feel traceable |
| Wait for the AI topic | up to 4 s | |

## 8. Glasses app

**Screen rules (Even Hub):** 576 × 288, ≤ 8 text/list + ≤ 4 image containers per page; hierarchy by brightness 1–4; icons and the tray are images, sent one at a time; the status strip updates with `textContainerUpgrade` (no flicker); opening or closing a card rebuilds the page.

**Layout:** tray (top right, image with a selection box) · card (middle, only after a tap) · status strip (bottom, read only: `● REC 12:04 · 23 here`).

| State | Tap | Swipe | Double-tap |
|---|---|---|---|
| ready | start talk, mic on | — | exit (system dialog) |
| live, tray empty | — | — | menu |
| live, tray has items | open the boxed item | move the box | menu |
| confusion card | send clarity check | — | back |
| checking | done → result line | — | back, keep counting |
| poll card | start poll | say it again | ignore |
| poll running | close and publish | — | cancel poll |
| question card | answering now | next question | back |
| answering | done | — | back, not marked |
| menu (list) | run item | move (firmware) | back |

Mic: `audioControl(true, AudioInputSource.Glasses)` after `createStartUpPageContainer`; PCM from `event.audioEvent.audioPcm` is buffered into 500 ms frames and sent as binary. Lifecycle: redraw on `FOREGROUND_ENTER`, stop mic on `ABNORMAL_EXIT` / `SYSTEM_EXIT`, persist pairing with `bridge.setLocalStorage`. Lens captures in `docs/design/` come from the simulator galleries.

## 9. Mini App

Screens: join (anonymous note, *Send me my notes* → `requestWriteAccess()`), waiting room, **Live** tab (captions + *Didn't get that* + *Ask*), **Questions** tab (list, upvote, status), sheets (clarity check, poll, Catch me up), notes. Telegram features: `initData`, `start_param`, theme CSS variables, MainButton. No haptics: the phone never vibrates during a talk. Reference prototype: https://claude.ai/artifact/QC2XkgJqjpwZXiaKAFjFJ1

## 10. AI calls (OpenAI)

| Call | When | Output | If it fails |
|---|---|---|---|
| Topic label | Span first signals | `{ topic }` | First 4 words of the sentence |
| Poll detector | Finalized sentence passes the keyword prefilter | `{ kind: poll\|open\|rhetorical, question, options[] }` | No suggestion |
| Question filter | Question submitted | `{ allowed, reason }` | Hold the question |
| Catch me up | Request, cached per minute | 3 lines ≤ 40 chars | "Not available right now" |
| Notes and recap | End of talk | summary, per-attendee lost spans + re-explanations | Plain transcript excerpts |

All calls use JSON-schema structured outputs, a 6 s timeout, and never block the live loop. Model names (transcription and chat) are confirmed against OpenAI's docs during the day-1 spike and kept in one config file.

## 11. Risks

| Risk | Plan |
|---|---|
| Transcription too slow or inaccurate on G2 audio | Spike first (resampled 24 kHz); swap provider behind the adapter; phone mic fallback |
| Workers runtime differs from Node | No Node-only libraries; Hono, grammY and the `openai` SDK all run on Workers; engine is plain TS with unit tests |
| Free quota hit during heavy rehearsal | 500 ms audio frames, batched lens updates, hibernation; quotas reset daily at 00:00 UTC |
| WebSocket blocked in the Even WebView | Check on day 1 with the whitelist; fall back to HTTP polling for screens |
| Even app cannot open `t.me` links | 6-digit pairing code on the lens |
| Too few real people for the demo | Fake-audience script drives taps, questions and votes; rehearsal with friends for the video |
| Tap linked to the wrong sentence | Tune the 20 s window; caption tap for precision |

## 12. What existed before Nov 23
Nothing in this repository. Open-source libraries (listed in each `package.json`), the Even Hub SDK, CLI and simulator. Design captures were made during the hackathon from the official minimal template.
