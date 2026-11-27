<img src="docs/media/logo/attune-icon-tile.png" width="88" alt="Attune icon: a raised hand in pixel art, as it appears in the Even Hub catalogue" align="right">

# Attune

**Know when your audience is lost, while you're still talking.**

People in the audience tap one button in Telegram when they don't follow. The speaker sees it on Even G2 glasses: how many people, and the exact sentence. After explaining again, one tap asks only those people *Is that clearer now?*

[Heads Up: Even Realities](https://dorahacks.io/hackathon/even-realities/detail) · Track 01 Messaging & News · Best Telegram integration · **Demo video:** _link coming_

![Left: the speaker's G2 lens showing LOST · 6 of 23 and the sentence. Right: two attendees in the Telegram Mini App.](docs/media/demo-stage.jpg)
*Left: the speaker's lens (Even Hub simulator). Right: two people in the audience, in the Telegram Mini App.*

## One minute of a talk with Attune

You're presenting pricing to 23 people. You say *"…billed on the peak seat count of the cycle."* Six people don't get it. Nobody raises a hand.

1. Each of the six taps **Didn't get that** in Telegram. The tap is linked to the sentence you just said.
2. `? 6` appears in the corner of your lens. You keep talking.
3. **Tap.** The lens shows `LOST · 6 of 23`, a short topic, and the sentence.
4. You explain it again with an example. **Tap.** Only those six get *Is that clearer now?* on their phones.
5. **Tap.** The lens shows `Clearer now · 5 of 6 · Still lost 1`.

Three taps. No typing, no phone, no looking away from the room.

## What else it does

- **Ask out loud, get a poll.** Say *"Which do you prefer, per seat or per team?"* and the lens offers a poll with those two options. Tap to start, tap to close. Phones see the results only after it closes.
- **Good point.** When something lands, people tap 👍. The lens strip shows a quiet count (*4 good points*, last minute), and the recap shows which sentences landed most.
- **Anonymous questions.** Anyone can ask. Everyone sees the questions and upvotes them, without names. The lens shows the top one; tap, and every phone shows *Answering now*.
- **Catch me up.** Someone who drifted off gets the last five minutes in three lines, only for them.
- **After the talk.** The speaker gets a recap on the lens and in Telegram: where people got lost, whether it got clearer, the questions, the poll. Each person gets their own notes: the sentences they marked, how they were explained again, and the good points they tapped.

## On the lens

Real frames at 576 × 288, shown larger. The middle stays empty until the speaker taps. Tap = do, swipe = next, double tap = back.

| | |
|---|---|
| ![LOST · 6 of 23, topic and sentence](docs/media/lens/lost-card.png)<br>Who got lost, and at which sentence | ![CHECKING · asked the 6 who were lost](docs/media/lens/checking.png)<br>Answers from those six, live |
| ![Poll suggestion heard in the speaker's voice](docs/media/lens/poll-suggestion.png)<br>A poll from a question said out loud | ![Poll running with counts](docs/media/lens/poll-live.png)<br>Votes, seen only by the speaker |
| ![Top question with upvotes](docs/media/lens/question.png)<br>The most upvoted question | ![Recap after the talk](docs/media/lens/recap.png)<br>The recap at the end |

## Telegram

- **Bot.** `/new` creates a talk and replies with a QR for your slides, a link, and *Share to a group* (a *Join* button posted through inline mode; the bot never joins the group). The bot also pairs your glasses and sends the recap and notes.
- **Mini App.** People join from the QR, nothing to install. The server checks Telegram's signed `initData`; each person becomes an anonymous ID for that talk. The Mini App uses Telegram's theme, main button, and the write-access prompt for notes. It never vibrates: nothing on the phone competes with the talk.

## Privacy

- Nothing is recorded until the speaker taps *Start*. Audio is never stored.
- The speaker sees counts, never names.
- The transcript is deleted when the talk ends. Only the recap and each person's notes remain.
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

- **Server** (`apps/server`): Cloudflare Workers, free plan. One Durable Object per talk holds every connection, transcribes the speaker's audio, and links each tap to the sentence spoken just before it.
- **Glasses app** (`apps/glasses`): TypeScript and the Even Hub SDK, running in the Even Realities app.
- **Mini App** (`apps/miniapp`): TypeScript, no framework, served by the same Worker.
- **AI** (OpenAI): short topic names, polls from speech, the question filter, Catch me up, the recap.

Tested with 79 unit tests and a 47-check end-to-end test in which every role (the speaker in Telegram, the glasses, the voice, the audience) is a script.

## Run it

You need Node.js 20+, a Telegram bot token and an OpenAI API key ([how to get them](docs/KEYS.md)).

```bash
npm install
cp apps/server/.dev.vars.example apps/server/.dev.vars   # add your keys here
npm run dev      # server :8787, glasses app :5173, Mini App :5174
npm run sim      # in a second terminal: the Even Hub simulator
```

Open <http://localhost:5174> to join as an attendee. In the simulator, click the lens to start the talk and speak into your laptop microphone.

Deploy to Cloudflare (free plan):

```bash
npm run deploy:dev && npm run secrets:dev
npm run telegram:dev -- https://attune-dev.<account>.workers.dev
```

**On G2:** install `attune.ehpk` from the [latest release](https://github.com/harrietPark/Attune/releases), open Attune, and send the 6-digit code on the lens to the bot. To build it yourself: `VITE_SERVER_URL=https://attune-dev.<account>.workers.dev npm run pack -w @attune/glasses`.

Pairing, testing without people, and recording the demo: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## API feature requests

1. **Even Hub SDK:** keep the mic and lens updates running while the phone is locked or the Even app is in the background. A talk lasts up to an hour.
2. **Even Hub SDK:** a signed user identity a server can verify, so apps don't need their own pairing codes.
3. **Even Hub SDK:** timestamps on microphone audio, to line up taps with speech exactly.
4. **Even Hub simulator:** storage calls that answer like on the device, and a way to feed it test audio.
5. **Telegram Mini Apps:** a light notification to people who have the Mini App open or minimized, without a bot message.

Details: [docs/SUBMISSION.md](docs/SUBMISSION.md#feature-requests).

## Built at Heads Up

All code was written during the hackathon (Nov 23–29, 2026); nothing existed before. It uses open-source libraries and the Even Hub SDK, CLI and simulator.
