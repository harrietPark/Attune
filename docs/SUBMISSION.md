# DoraHacks submission

Where: [Heads Up: Even Realities](https://dorahacks.io/hackathon/even-realities/detail) → **Submit Build**. Deadline **Nov 29, 2026, 19:59 UTC** (aim for 12:00 UTC).

## What the hackathon asks for

| Item | Required | Status |
|---|---|---|
| Public GitHub repo with a README that explains setup | Yes | README ready; make the repo public before submitting |
| Demo video, up to 3 min, simulator or G2 | Yes | Storyboard and script: [DEMO_VIDEO.md](DEMO_VIDEO.md); upload to YouTube (Unlisted) |
| Short description: problem, who it is for, how it works, track | Yes | Below |
| Feature requests, up to 5 things the APIs were missing | Optional | Below |
| Packaged `.ehpk` build | Optional | Built: `apps/glasses/attune.ehpk` (44 KB, against the dev server). Attach it to a GitHub release |

Rules to double-check: say what existed before Nov 23 (README has it), no secrets in the repo or the `.ehpk`, use test accounts in the video.

## Form fields (paste-ready)

The exact fields appear after you log in; these cover the usual DoraHacks BUIDL form.

| Field | Value |
|---|---|
| BUIDL name | Attune |
| One-line vision | Know when your audience is lost, while you're still talking: attendees tap once in Telegram, the speaker sees who is lost and where on Even G2. |
| Track | 01 · Messaging & News (Telegram bot + Mini App). The Best Telegram integration prize is open to every track. |
| Tags | Telegram, Mini App, Smart Glasses, Wearables, AI, Messaging |
| GitHub | https://github.com/harrietPark/Attune |
| Demo video | YouTube link (Unlisted) |
| Try it | Telegram bot link (the dev bot, or a prod bot if you make one) |
| Logo | `docs/media/logo/attune-logo-1024.png`: the raised hand from the Even Hub icon, in G2 green on black (square, 1024 px; also 512 px, SVG, and a white version). Same file works as the bot's picture: @BotFather → `/setuserpic` |
| How did you hear about this hackathon? | The community that sent you (it counts toward the Community Partner Award) |

## Short description

**Problem.** Speakers can't tell how much of what they say the room actually understands, and attendees won't interrupt to say so. *Does that make sense?* gets silence.

**Who it's for.** Anyone who talks to a room: meetup and conference speakers, teachers, workshop hosts, founders at all-hands. Attendees need nothing but Telegram.

**How it works.** Attendees open a Telegram Mini App from a QR on the slides and follow live captions. When they get lost, they tap *Didn't get that*; the tap is linked to the sentence just spoken. When several people mark the same moment, a quiet signal appears in the corner of the speaker's Even G2 lens. One tap shows *LOST · 6 of 23*, a short topic and the sentence. The speaker explains again, and one more tap asks only those people *Is that clearer now?*; the lens counts the answers. Questions the speaker asks out loud become poll suggestions; attendees ask anonymous, upvoted questions; at the end the speaker gets a recap and every attendee gets their own notes in Telegram. Speech goes from the G2 microphone to a Cloudflare Durable Object and OpenAI realtime transcription, and the transcript is deleted when the talk ends.

**Track.** 01 Messaging & News. Telegram is the core integration: the bot creates talks, shares them into any group through inline mode, pairs the glasses and delivers the recap and notes; the Mini App is how the room joins and talks back (signed `initData`, theme, main button, write access). On G2 it is the track's read-and-write loop, for a room instead of a chat: the speaker reads what the audience sends (lost signals, questions) at a glance, and answers with one tap (a targeted *Is that clearer now?*, or a poll the AI drafted from the speaker's own words).

## Longer description (BUIDL page)

Attune gives a speaker one more social sense: whether the room is following.

- **Understanding Loop.** Signal → clarification → confirmation. Taps are grouped per sentence and show from the first one as a small count in the corner; a tap on the lens shows the count and the quote, the speaker re-explains, and only the people who were lost get *Is that clearer now?* The result, such as *Clearer now · 5 of 6*, shows on the lens.
- **Read and write in one tap.** The center of the lens stays empty; signals wait in a tray in the corner. Tap opens, swipe moves, double tap goes back. The speaker never types.
- **Voice-to-Poll.** *Which pricing do you prefer, per seat or per team?* said out loud becomes a poll card with the options; tap starts it, results stay hidden until it closes.
- **Good point.** A 👍 tap when something lands: a quiet count in the lens strip, the sentences that landed most in the recap.
- **Anonymous questions** with upvotes and statuses (*Seen*, *Answering now*, *Answered*), and **Catch me up**: the last few minutes in three lines, only for the person who asked.
- **After the talk.** A recap for the speaker (lost moments and how they resolved, good points, questions, polls, a 3-line summary) on the lens and in Telegram; for each attendee, notes on where they got lost and how it was explained again.
- **Privacy by design.** Recording starts only when the speaker taps. Audio is never stored. Attendees are anonymous; the speaker sees counts only. The transcript is deleted at the end.
- **Built for real rooms.** One Durable Object per talk on Cloudflare's free plan, batched lens updates, reconnects that resend taps, and a 47-check end-to-end test where every role is a script.

## Feature requests

| # | For | Request | Why Attune needs it |
|---|---|---|---|
| 1 | Even Hub SDK | A **long-running session mode**: keep the mic stream and lens updates alive while the phone is locked or the Even app is in the background, with a visible indicator. | A talk lasts 30–60 minutes and the speaker's phone sits in a pocket. Today an app cannot show anything once the user switches away. |
| 2 | Even Hub SDK | A **signed, app-scoped user identity** (like Telegram's `initData`) that a backend can verify. | We built 6-digit-code pairing through our Telegram bot just to know which speaker the glasses belong to. |
| 3 | Even Hub SDK | **Timestamps on microphone frames**, or voice-activity events. | We link each attendee tap to the sentence that was being spoken; frame timestamps would make that exact instead of counted from bytes. |
| 4 | Even Hub simulator | **Parity and test hooks**: `getLocalStorage` / `setLocalStorage` answering in the simulator, `audioControl` returning its real result, and an automation endpoint to inject microphone audio. | Storage calls never return in the simulator (we fall back to WebView storage), and we had to stream test speech straight to our server to test transcription. |
| 5 | Telegram Mini Apps | A light **in-session notification** a Mini App can send to people who have it open or minimized, without a bot message. | *Is that clearer now?* has to reach attendees who put the phone down for a moment. Today the only path is asking for write access and sending a bot DM, which is heavy for a 10-second question. |

## Before you press Submit

1. Commit and push everything; make the repo public.
2. Check git history for secrets: `git log -p | grep -nE "sk-[A-Za-z0-9]{20}|[0-9]{8,10}:[A-Za-z0-9_-]{35}"` should print nothing.
3. Put the YouTube link at the top of the README.
4. Attach `apps/glasses/attune.ehpk` to a GitHub release (Releases → Draft a new release) and link it in the form. To rebuild: `VITE_SERVER_URL=https://attune-dev.<account>.workers.dev npm run pack -w @attune/glasses`.
