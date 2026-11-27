# Attune — build order

Riskiest first, then the hero feature end to end, then everything around it. Each step ends with something you can see working. Architecture: [TECH_PLAN.md](TECH_PLAN.md).

Deadline **Nov 29, 19:59 UTC**. Target: submitted by **Nov 29, 12:00 UTC** to leave buffer.

## Phase 0 · Foundation and the biggest risk (Nov 26 night)

- [x] **1. Repo scaffold** · all
  npm workspaces (`apps/server`, `apps/glasses`, `apps/miniapp`, `packages/protocol`), TypeScript, Vitest, `wrangler.toml` with `dev` and `prod` environments, `.gitignore` with `.env`, `.dev.vars` and `*.ehpk` from the first commit, `apps/server/.dev.vars.example`, `apps/glasses/.env.example`, README.
  *Done when:* `npm run dev` starts all three; `git status` never shows a secrets file.
- [x] **2. Server skeleton** · server
  Cloudflare Worker with Hono routes (`/health`, `/ws?talk=`) and a `TalkRoom` Durable Object that accepts WebSockets (Hibernation API), handles `hello` and sends state snapshots; runs with `wrangler dev`.
  *Done when:* a test client connects to a local talk and receives its state.
- [x] **3. Glasses skeleton** · glasses
  Connects to the server, ready screen → tap → live status strip; state machine for tap, swipe, double-tap; runs in the simulator and on G2 via `evenhub qr`.
  *Done when:* tapping on G2 starts the talk and the strip shows `● REC 0:01`.
  *Status:* works in the simulator (ready → live → menu → pause). On G2: blocked, the Even app's developer section (Scan QR) does not appear yet; asked the organizers.
- [x] **4. Speech-to-text spike** · glasses + server
  Mic PCM in 500 ms frames → Durable Object → resample 16 → 24 kHz → OpenAI Realtime transcription → finalized sentences. Confirm the current transcription model names in OpenAI's docs.
  *Done when:* a spoken sentence on G2 appears in the server log within 2 s. If not, try another provider behind the same adapter.
  *Status:* works with `gpt-live-transcribe` through the fake speaker (macOS voice → 500 ms frames → Durable Object → OpenAI): partial words stream while speaking, the final sentence lands after the pause. Also works with a real microphone (simulator + laptop mic: "Can you hear me? Can you hear me well?"). Still to try with the G2 mic.
  *Follow-ups:* split long final transcripts into sentences for the engine (step 8); pass the talk title as transcription `keywords` ("pricing that scales" came back as "price index scales").

## Phase 1 · Understanding Loop, end to end (Nov 27)

- [x] **5. Mini App skeleton** · miniapp + server
  Telegram WebApp init, `initData` verification (dev mock locally), join → waiting → live screens, captions streaming in.
  *Done when:* captions from step 4 appear in the browser in under 2 s.
  *Status:* done. `initData` is verified on the server (HMAC with the bot token, 24 h max age) and turned into an anonymous per-talk key; a plain browser joins as a guest only where `ALLOW_GUESTS=1` (local, dev).
- [x] **6. First deploy** · server
  `wrangler deploy --env dev` to `attune-dev.<account>.workers.dev`, secrets with `wrangler secret put`, Mini App served at `/app`, bot webhook set (with `secret_token`), bot's Main Mini App set in @BotFather, glasses `app.json` whitelist.
  *Done when:* the Mini App opens inside Telegram on a real phone and shows live captions.
  *Status:* deployed to <https://attune-dev.harrietsjpark.workers.dev> (Mini App at `/app/`), 4 secrets set, bot webhook + **Join** menu button + `/start` set, glasses `app.json` whitelists the dev and prod hosts. Tested on a real phone in Telegram (Nov 26): captions, *Didn't get that*, the lens card (`4 of 6`) and *Is that clearer now?* all worked against the deployed Worker, with the simulator as the speaker. The phone left the room whenever Telegram went to the background; the Mini App now rejoins as soon as it is visible again. Still to do: Main Mini App in @BotFather (for `t.me/<bot>?startapp=` links).
- [x] **7. "Didn't get that"** · miniapp + server
  Button + Undo, tap links to the sentences of the last 20 s, caption-line tap, batched counts.
  *Done when:* a tap highlights the right caption line and the server logs the span.
  *Status:* done. Taps are timed on the audio timeline and focus on what was said 2.5 s before the tap; "Sent · 5 others too · Undo".
- [x] **8. Understanding engine** · server
  Spans, threshold, lifecycle (signaled → handled / stale) on Durable Object alarms, OpenAI topic label with fallback; unit tests.
  *Done when:* Vitest covers link, merge, threshold and stale cases.
  *Status:* done (15 tests). Batch tick on Durable Object alarms (5 s + 0–3 s jitter); engine saved to storage at each tick. Topic from `gpt-5.4-mini` in about 1 s; a new signal waits up to 4 s for it.
- [x] **9. Tray and confusion card** · glasses
  Tray image with the selection box (swipe moves, tap opens), confusion card, back.
  *Done when:* 3 taps from phones make `? 3` appear; tap opens `LOST · 3 of N` with the right sentence.
  *Status:* done in the simulator.
- [x] **10. Clarity check** · all
  Tap on the card → check to the markers only (haptic sheet in the Mini App) → live counts → result line → tray clears.
  *Done when:* the whole loop runs on G2 with two phones.
  *Status:* the whole loop runs with the simulator, a real phone in Telegram and fake attendees on the deployed Worker. On G2: after developer access.
- [x] **11. Fake audience** · scripts
  Script that joins N simulated attendees and taps, asks and votes on cue.
  *Done when:* `npm run fake -- --people 23` drives the loop with no real phones.
  *Status:* done; `--on "peak seat:6"` taps when the speaker says the words, `fake-speaker --demo` plays a one-minute pricing talk.

## Phase 2 · Telegram integration (Nov 27 night – Nov 28 morning)

- [x] **12. Bot: create and share a talk** · server
  Bot API over the webhook on the Worker (no library needed at this size): `/new` → title → QR PNG for slides, *Copy link*, *Share to a group* (inline mode, bot never joins the group).
  *Done when:* a group gets a *Join* message and the QR opens the Mini App on that talk.
  *Status:* done. Real phone: `/new` → QR card → *Open as attendee* opened the Mini App on that talk. Inline mode and the Main Mini App are set in @BotFather.
- [x] **13. Glasses pairing** · glasses + server
  *Connect Telegram* deep link, 6-digit fallback code, ready screen shows the speaker's next talk.
  *Done when:* after pairing, the talk made with `/new` shows on the lens.
  *Status:* done. Real Telegram: the code on the simulator's lens, sent to the bot, opened the speaker's talk. Talks made with `/new` only accept the owner's paired glasses as speaker; `demo` stays open for development. The pairing survives restarts (Even app storage, plus a WebView copy because the simulator ignores `setLocalStorage`). *Tap: use another Telegram* on the "no talk yet" screen unpairs.
  *Test:* `npm run e2e -- --url https://attune-dev.harrietsjpark.workers.dev` passes 25/25 (pairing, speaker refusal, initData, taps incl. one sent late from an offline phone, signal, check, end of talk).

## Phase 3 · Questions and Voice-to-Poll (Nov 28)

- [x] **14. Anonymous questions** · all
  Ask (140 chars, 3 per person), word list + OpenAI filter, upvote, status Sent → Seen → Answering now → Answered; tray item, question card, answering, done.
  *Done when:* a question from a phone opens on the lens and the asker sees *Answering now*.
  *Status:* done. Questions tab (ask, ▲, statuses Sent → Seen → Answering now → Answered, banner on the Live tab), filter = word list + `gpt-5.4-mini` (holds insults and personal data; if the AI is down the word list alone decides). Lens: questions icon with the open count, question card (swipe = next), answering card.
- [x] **15. Voice-to-Poll** · all
  Keyword prefilter → OpenAI `poll|open|rhetorical` → tray item (20 s) → poll card → start / say it again / ignore → live bars → close and publish / cancel; Mini App poll sheet and results.
  *Done when:* saying "Which do you prefer, A or B?" shows the tray item within 4 s and votes arrive.
  *Status:* done. The suggestion reaches the lens 0.8 s after the sentence's caption (e2e), and the tray box jumps to it. The AI tells polls (incl. yes/no) from open and rhetorical questions. Poll sheet opens on phones by itself; counts stay hidden from attendees until the speaker closes the poll; the lens shows live counts and a result line.
  *Test:* `npm run e2e` now has 36 checks (polls and questions included), all passing on the deployed dev server.

### Fixed after the first real-phone tests (Nov 26)

| Problem seen | Cause | Fix | Checked by |
|---|---|---|---|
| A phone tap did not count; the room showed one person fewer | Telegram had put the Mini App in the background; on return the socket looked open but was dead | Ping/pong probe on return (Telegram `activated`, visibility, focus) and every 10 s; a tap the server does not confirm within 3 s is kept, the socket is replaced and the tap resent with its age; taps made offline are queued the same way | Browser as the phone with every send silently dropped for 2.5 s: the tap still reached the lens (`3 of 6`) and the phone got *Is that clearer now?* |
| Glasses asked for a new code after every restart | The simulator never answers `getLocalStorage` / `setLocalStorage` | WebView `localStorage` copy of the device token | Simulator restarted twice, stayed paired |
| "price and at scales" for "pricing that scales" | No context for the transcription model | Talk title sent as `prompt` + `keywords` (gpt-live-transcribe) | e2e check: first caption has the title, 2 runs out of 2 |
| `mic off (failed)` in the glasses log | The simulator answers `audioControl(false)` with false | Retry once with the source; then verify no audio arrives for 3 s and log that | Simulator: "mic is silent" after pause |

### Fixed after a real-voice test in the simulator (Nov 27)

Speech played aloud through the laptop speakers into the simulator's microphone (the real audio path, not injected audio), with background sound in the room, one attendee in the browser and 20 scripted.

| Problem seen | Cause | Fix | Checked by |
|---|---|---|---|
| Captions never ended: one growing grey line | Soft speech on a distant mic (RMS 100–600) was under the fixed speech threshold (350), so no sentence was ever committed | Threshold follows the room (quietest block of the last 5 s, ×3 to start a sentence, ×2.4 to keep it); a commit at least every 15 s; a cut where the live transcript ends a sentence and the sound really dropped | Replayed the recorded room audio through the segmenter, then live: 4 of 4 sentences split right |
| The lens signal came ~16 s after the taps | A new signal waited for the next batch after its AI topic arrived | Push the tray as soon as the topic is in | Live: 6 s from taps to `? 6` |
| Poll results added up to 101% | Each percentage rounded on its own | Largest-remainder percentages (lens, Mini App, Telegram) | Unit test |
| The join card showed 20 people while the header said 21 | The card was drawn once and repeated the header | Card removed; the header's live count is the one place | Browser |
| Re-explanation in the notes ran sentences together | Transcript lines joined without punctuation | Full stop where the transcript left none | Unit test |
| *Catch me up* button floated over the captions | Sticky chip without a background | Full-width strip with the page background | Browser |
| Ending the talk with a check or poll still open left them out of the recap, and attendees' question sheet stayed open | *End the talk* did not close them | Close the open check and poll first | Script: ended with both open → both in recap and notes, 4 of 4 phones closed the sheet |
| A late notes opt-in kept a Telegram id after the talk | Opt-in accepted after the end | Ignored once the talk has ended | Script |
| The last sentence could miss the recap | Wrap-up (3 s) ran before transcription closed (4 s) | Wrap-up after 5 s | e2e |
| Long recaps could be rejected by Telegram | Cut at 3,900 characters, possibly inside an HTML tag | Cut at a line break | Unit test |
| Packaged app loaded its script from `/assets/…` | Vite's default absolute base | `base: './'` | Production build in the simulator: pairing → loop → recap |

### Fixed in the second test round (Nov 27)

| Problem seen | Cause | Fix | Checked by |
|---|---|---|---|
| A question split over two captions ("Which do you prefer?" · "Monthly or yearly billing.") became a Yes/No poll, or borrowed an earlier poll's options | The AI saw only the first caption | The next caption is read together with the question; the prompt forbids Yes/No for which/what questions; an identical suggestion keeps its card | Simulator, continuous audio: options from the second caption replaced the guess |
| After a long pause, new confusion joined an old signal (lens: old topic and quote, 15 people) | Spans merged on neighbouring sentences regardless of time | Neighbours count only within the 20 s link window | Unit test; live: two separate `? 5` signals |
| A sentence cut in half after a long silence | The 15 s safety commit fired mid-sentence | The safety commit waits while a sentence is in progress | Unit test |
| A mistyped or made-up talk link opened a phantom "Demo talk" (and created a room for any id) | Rooms accepted any id | Only talks created by the bot (and the local `demo`) open; others get *This talk doesn't exist* | Probe: close 4004; browser view |
| On the deployed server anyone could be the speaker of the open `demo` talk and stream audio (transcription cost) | Ownerless talks accepted any speaker | Only in local development | Probe: close 4003 |
| The bot's *Try the demo talk* and the bare Mini App led to a room that never starts | Demo talk has no speaker outside dev | Button removed; the Mini App without a talk says *Open a talk to join* | Browser |
| After 3 questions the field still invited a fourth | Only the send button was disabled | Field disabled with a hint to upvote instead | Browser |
| The video showed *vibrates* on every tap | Light tap haptics were shown like the attention buzz | Only Telegram's warning haptic (a check or poll arriving) shows *buzz* | Stage |

## Phase 4 · Ending the talk and polish (Nov 28 evening)

- [x] **16. End of talk** · all
  Menu → *End the talk*: mic off, recap on the lens and in the speaker's bot chat; personal notes in the Mini App and by message if allowed (`requestWriteAccess`); transcript deleted.
  *Done when:* an attendee gets notes with "where you got lost" and the re-explanation.
  *Status:* done. 3 s after *End the talk* (an alarm, so the last sentence is in) the server builds the recap and every person's lost moments, then deletes the transcript; the AI summary uses it only in memory. Lens: recap screen. Bot chat: recap for the speaker. Mini App: *Your notes* (lost moments with the re-explanation measured on the audio timeline, summary, your questions, polls). Notes by Telegram message for people who switched on *Send me my notes* and allowed it in Telegram's prompt; their Telegram ids are deleted after sending.
- [x] **17. Catch me up** (P1) · miniapp + server
  *Done when:* three lines on the last 5 minutes, only for the requester.
  *Status:* done; cached per minute, one request per 20 s per person; the chip stays at the top of the Live tab.
- [x] **18. Hardening** · all
  Reconnect with snapshot, lifecycle events, rate limits, empty and error states, CORS, free-quota check (requests per talk-hour).
  *Done when:* redeploying the Worker or dropping Wi-Fi for 10 s recovers without a reload.
  *Status:* done. Redeploy during live speech: captions kept coming with no gap (sockets survive; a restarted talk stays live and transcription restarts on the next audio). Dead sockets: phones and glasses ping (auto-answered without waking the talk) and replace a socket that stops answering; phone taps are confirmed or resent. Rate limits on taps, upvotes, votes, catch-up, message size; 3 questions per person.

## Phase 5 · Ship (Nov 29)

- [ ] **19. Rehearsal and demo video** · in progress
  Storyboard and voice-over script: [DEMO_VIDEO.md](DEMO_VIDEO.md). `npm run demo:record` plays the whole talk against the dev server and films the lens (simulator) next to two attendee phones (real Mini App) into a 1920×1080 MP4 with step captions and chapter times. Left: phone shots in real Telegram, voice-over, edit, upload.
- [ ] **20. Submission** · drafts ready
  Form answers, short description and feature requests: [SUBMISSION.md](SUBMISSION.md). Left: make the repo public, add the video link, submit on the DoraHacks page with **Submit Build**.

## Submission checklist (from the official page)

Source: [Heads Up: Even Realities · Submission and rules](https://dorahacks.io/hackathon/even-realities/detail)

| Item | Required | Notes |
|---|---|---|
| Public GitHub repository | Yes | `harrietPark/Attune` must be public before submitting |
| README that explains setup | Yes | Setup for server, glasses app and Mini App; env vars; how to run the fake audience |
| Demo video, up to 3 minutes | Yes | Simulator or G2; show the Understanding Loop first, then Voice-to-Poll |
| Short description | Yes | Problem, who it is for, how it works, track (Track 01 + Best Telegram integration) |
| What existed before Nov 23 | Yes (rule) | In the README |
| No API keys or secrets in the repo | Yes (rule) | `.env` and `.dev.vars` gitignored; check history before making the repo public |
| Feature requests, up to 5 | Optional | Even Hub overlay layer, background notices, font metrics, `setBackgroundState` export, Telegram `web_app` buttons in groups |
| Packaged `.ehpk` | Optional | `evenhub pack app.json dist -o attune.ehpk` with the prod Worker URL in the network whitelist |

Judging: usefulness on G2 30% · read and write 25% · technical execution 20% · UX for display and voice 15% · business potential and safety 10%. Top 20 pitch online on Dec 1 (Dubai evening); awards Dec 3 in Dubai.

## What is needed from you before Phase 1

Step-by-step for each item: [KEYS.md](KEYS.md).

| Item | Where | Used in step |
|---|---|---|
| A dev bot and a prod bot, tokens | [@BotFather](https://t.me/BotFather) in Telegram | 5, 12 |
| OpenAI API key (transcription and AI), with a small credit balance | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | 4, 8 |
| Cloudflare account (free plan), then `npx wrangler login` in your terminal | [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up) | 2, 6 |
| Even Hub developer access, G2 paired | Register in the Even Realities app ([evenapp.evenrealities.com](https://evenapp.evenrealities.com)), sign in once at [hub.evenrealities.com/login](https://hub.evenrealities.com/login), force-quit and reopen the app ([guide](https://hub.evenrealities.com/docs/get-started/quickstart/hardware)) | 3, 4 |

Keys go into `apps/server/.dev.vars` locally (already created, git-ignored) and into Cloudflare with `wrangler secret put`, never into chat or git.
