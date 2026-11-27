# Demo video: storyboard and script

**Length 2:55** (limit 3:00). Told in the first person by the speaker, in four parts: the problem, how Attune fixes it, Attune working for real, and the payoff. The last line answers the first.

| Part | Time | What the viewer should take away |
|---|---|---|
| 1. Problem | 0:00–0:26 | Seen through the speaker's eyes: people get lost in every talk, and nobody says so. Raising a hand is awkward, the speaker can't check a laptop mid-sentence, and a feedback form comes too late. |
| 2. Fix | 0:26–0:38 | The same view through G2: one anonymous tap in Telegram shows up on the lens while the speaker keeps facing the room. |
| 3. Proof | 0:38–2:28 | Real Telegram, real transcription, the core loop in real time: 3 taps, nothing typed. |
| 4. Payoff | 2:28–2:55 | Six people got lost; nobody raised a hand; the speaker knew in seconds and never looked away. |

## What each criterion needs to see

| Criterion | Weight | The proof on screen | Scenes |
|---|---|---|---|
| Usefulness on G2 | 30% | The problem is one only a lens can fix: the speaker can't look at a laptop mid-sentence. | 1–3, 9 |
| Read and write | 25% | The whole loop is **3 taps**; a poll is **1 sentence + 2 taps**; AI writes the topic and the poll options. Nothing is typed. | 5–7 |
| Technical execution | 20% | Real Telegram on a real phone, real transcription, the loop in real time with the REC clock visible; only waits sped up, marked ×2. | 4–6 |
| UX for display and voice | 15% | Lens at full size: two lines at most, the middle empty until a tap, the same gestures everywhere. | 3, 5–7 |
| Business and safety | 10% | Who pays, and what is deleted. | 8, 9 |
| Best Telegram (special) | — | `/new`, QR, *Share to a group* through inline mode, the Mini App, notes as a bot message. | 4, 8 |

## Sources

| Code | What | How |
|---|---|---|
| **S** | Stage recording: lens + two attendee phones (real Mini App), with step captions and a gesture counter | `npm run demo:record` ([DEVELOPMENT.md](DEVELOPMENT.md#recording-the-demo-video)). Times below are from `recordings/attune-demo-202611271332.mp4`; a new take has its own `.chapters.txt`. `npm run demo:edit` cuts the whole video from the latest take; the final take should use your recorded voice (`--voice-dir`). |
| **P** | Your phone in Telegram | iOS Control Center → Screen Recording. Test accounts only. |
| **V** | The speaker's view of a room, with the lens on top (scenes 1–3, 9) | Two free clips from Pexels, same room: [8717005](https://www.pexels.com/video/people-listening-to-the-speaker-8717005/) (the audience facing you, a mic in the foreground) and [8716442](https://www.pexels.com/video/business-people-at-a-conference-8716442/). Put the real lens frames on top: transparent PNGs in `recordings/lens-overlays/` (made from the simulator's lens frames). Keep the label *Through G2 · lens content is the real app* in a corner. Reference frames: `recordings/opening-frames/`. |
| **R** | Real-world shot (optional, replaces V) | You wearing G2 in front of 3–4 people, asking *"Does that make sense?"*, and the silence. Same lens overlays on top. |
| **C** | End card | Dark background, the hand logo (`docs/media/logo/attune-logo.svg`), the name, one line each for business and GitHub. |

## Storyboard

| # | Part | Time | Picture | Source | On-screen text | VO |
|---|---|---|---|---|---|---|
| 1 | Problem | 0:00–0:12 | The speaker's view: a mic in the foreground, the audience looking back. *"Does that make sense?"* Two seconds of silence; people just nod. | V 8717005 (or R) | Subtitles only | 1 |
| 2 | Problem | 0:12–0:26 | Same room, another angle. A small amber `?` appears above a few heads: everyone looks like they're listening; some of them are lost. | V 8716442, amber `?` added in the editor on a still stretch | Subtitles only | 2 |
| 3 | Fix | 0:26–0:38 | The view from scene 1, now through G2. Mina's phone in a corner: she taps *Didn't get that*; `? 6` appears at the top of the view. A tap: `LOST · 6 of 23` and the sentence. The speaker never looks away. Then the hand logo and the name. | V 8717005 + `lens-01-signal`, `lens-02-lost-card` + Mina's phone from S 0:32–0:42 | *Through G2 · lens content is the real app* | 3 |
| 4 | Proof | 0:38–0:55 | `/new` → the bot's QR, *Copy link*, *Share to a group* → an attendee opens the Mini App and taps *Join*. | P1, P2 | *No app to install. The bot never joins your group.* | 4 |
| 5 | Proof | 0:55–1:20 | Start → captions → the signal → **tap 1**: `LOST · 6 of 23`, the topic, the sentence. | S 0:06–0:47 (wait for the signal ×2) | Big *Tap 1*. Small: *Lens: Even Hub simulator* | 5 |
| 6 | Proof | 1:20–1:45 | Explained again → **tap 2** asks only the six → *Clearer* → **tap 3** `Clearer now · 5 of 6`. | S 0:47–1:08 | Big *Tap 2*, *Tap 3*. *The other 17 are not interrupted.* | 6 |
| 7 | Proof | 1:45–2:10 | A question said out loud becomes a poll → tap start → votes → tap close. Then an anonymous question, upvoted → tap → *Answering now* on every phone. | S 1:15–2:10 (typing ×2) | *1 sentence + 2 taps. AI wrote the poll.* | 7 |
| 8 | Proof | 2:10–2:28 | The talk ends: recap on the lens; Mina's notes; the bot's message with notes on a real phone. | S 2:10–2:31, P3 | *The transcript is deleted.* | 8 |
| 9 | Payoff | 2:28–2:55 | The room from scene 2 again; instead of amber `?`, the lens shows `Clearer now · 5 of 6`. Then the end card with the hand logo. | V 8716442 + `lens-04-result`, then C | *Six people got lost. Nobody had to raise a hand. I knew in seconds, and never looked away from the room.* · ✋ **Attune** · *Free for the audience. Speakers and event teams pay.* · github.com/harrietPark/Attune · *Lens: Even Hub simulator. Transcription, AI and Telegram are real.* | 9 |

## Voice-over

First person, as the speaker. About 210 words, so there is room to breathe. In scenes 5–7 the demo talk plays under the VO at about 30%.

| # | Line |
|---|---|
| 1 | When I give a talk, I always ask: does that make sense? And nobody ever says no. |
| 2 | Nobody wants to be the one who raises a hand. I can't stop mid-sentence to check a laptop. And a form after the talk is too late. |
| 3 | So now, anyone who's lost taps once in Telegram. And I see it on my glasses, while I'm still talking. |
| 4 | Before the talk, I send /new to the bot and put the QR on my slide. People join in one tap. No app to install. |
| 5 | Six people tapped at the same sentence. One tap shows me how many, and exactly which sentence lost them. So I know what to explain again. |
| 6 | I explain it with an example. One more tap asks only those six if it's clearer now. Nobody else is interrupted. Five of six got it. |
| 7 | If I ask the room a question out loud, it becomes a poll. Nothing goes out until I tap. Questions come in anonymously, for when I'm ready. |
| 8 | When the talk ends, the transcript is deleted. I get a recap, and everyone who got lost gets their own notes in Telegram. |
| 9 | Six people got lost, and nobody had to raise a hand. I knew in seconds, and I never looked away from the room. This is Attune, for Even G2. |

## Lines to record

Two sets. Save each line as its own file, mono, no music, about half a second of silence at both ends.

**A. The speaker in the demo talk** (folder `voice/`, files `01`–`11`, `.mp3` `.m4a` or `.wav`). Calm, like a real talk, not an ad. Then: `npm run demo:record -- --url … --voice-dir voice`

| File | Line |
|---|---|
| 01 | Thanks for coming. Today is about pricing that scales. |
| 02 | Most teams start small, three or four people. |
| 03 | So we price per seat, not per room. Teams under ten seats are free. |
| 04 | Above that, it is eight dollars a seat each month, billed on the peak seat count of the cycle. |
| 05 | We count seats once a month, not every day. |
| 06 | Let me put that another way. |
| 07 | We look at your busiest day of the month. If twelve people used it that day, you pay for twelve seats: ninety six dollars. |
| 08 | Okay, quick question for you. |
| 09 | Which pricing do you prefer, per seat or per team? |
| 10 | Good question. Yes, nonprofits get half off, on every plan. |
| 11 | That is all from me. Thank you! |

**B. The voice-over** (files `vo1`, `vo2` … `vo9`, with line 7 split into `vo7a` / `vo7b` at *Questions come in…* and line 9 into `vo9` / `vo9b` at *This is Attune…*): the lines in [Voice-over](#voice-over). `npm run demo:edit -- --vo <folder>` places them at the times in the cue sheet.

## Phone shots

| Shot | What to record |
|---|---|
| P1 | The bot chat: send `/new`, type *Pricing that scales*, show the reply with the QR and buttons. Tap *Share to a group* and pick a test group. |
| P2 | Second account in that group: the *Join* post → the Mini App → *Join* with *Send me my notes afterwards* on → Telegram's permission prompt → *Allow*. |
| P3 | After a talk ends: the bot's message with the notes (attendee) or the recap (speaker). |

## Editing checklist

- Mark every speed-up with a small *×2* so nothing looks faked.
- Keep the REC clock on the lens visible in scene 4.
- Burn in captions; judges often watch muted.
- Upload to YouTube as **Unlisted**; put the link in the README and the DoraHacks form.
