// Pure screen builders: talk state in, container specs out. No SDK calls here, so they are testable.
// Lens rules: 576 × 288, ≤ 8 text/list containers per page, brightness 1–4 for hierarchy.
import {
  elapsedMs,
  formatClock,
  percents,
  type CheckState,
  type LostItem,
  type PollItem,
  type PollState,
  type QuestionInfo,
  type Recap,
  type TalkState,
  type TrayItem,
} from '@attune/protocol'

export const W = 576
export const H = 288
export const DIM = 1
export const MID = 2
export const BODY = 3
export const HI = 4

/** The bottom status strip keeps a fixed id/name so it can be updated in place every second. */
export const STRIP = { id: 20, name: 'strip' } as const

export interface TextSpec {
  id?: number
  name?: string
  x: number
  y: number
  w: number
  h: number
  text: string
  color?: number
  border?: { width: number; color: number; radius: number }
  pad?: number
}

export interface ListSpec {
  x: number
  y: number
  w: number
  h: number
  items: string[]
}

/** An image container; its pixels are sent separately (one image at a time, after the page is built). */
export interface ImageSpec {
  id: number
  name: string
  x: number
  y: number
  w: number
  h: number
}

export interface Screen {
  key: string
  texts: TextSpec[]
  /** When present the list captures input; otherwise a full-screen text container does. */
  list?: ListSpec
  images?: ImageSpec[]
}

/** The tray: top right, openable items only, a selection box shows what a tap opens. */
export const TRAY: ImageSpec = { id: 60, name: 'tray', x: 316, y: 4, w: 256, h: 44 }

export type SttState = 'off' | 'connecting' | 'on' | 'no_key' | 'error'

/** "Good point" taps in the last minute, from the server. Shown in the strip only: nothing to open. */
let goodPoints = 0
export function setGoodPoints(n: number): void {
  goodPoints = Math.max(0, n)
}

export function stripText(talk: TalkState, now = Date.now(), good = goodPoints): string {
  const clock = formatClock(elapsedMs(talk, now))
  if (talk.status === 'live') return `●  REC  ${clock}  ·  ${talk.people} here${good ? `  ·  ${good} good point${good === 1 ? '' : 's'}` : ''}`
  if (talk.status === 'paused') return `PAUSED  ${clock}  ·  ${talk.people} here  ·  not recording`
  return `${talk.people} here`
}

const strip = (talk: TalkState): TextSpec => ({
  id: STRIP.id, name: STRIP.name, x: 24, y: 252, w: 528, h: 34, text: stripText(talk), color: talk.status === 'paused' ? MID : DIM,
})

export function connectingScreen(detail: string): Screen {
  return {
    key: 'connecting',
    texts: [
      { x: 24, y: 24, w: 528, h: 34, text: 'ATTUNE', color: MID },
      { x: 24, y: 70, w: 528, h: 34, text: 'Connecting to the server…', color: BODY },
      { x: 24, y: 236, w: 528, h: 34, text: detail, color: DIM },
    ],
  }
}

/** First run: link these glasses to the speaker's Telegram so their talks show up here. */
export function pairingScreen(code: string, bot: string): Screen {
  return {
    key: `pair:${code}`,
    texts: [
      { x: 24, y: 24, w: 528, h: 34, text: 'CONNECT TELEGRAM', color: MID },
      { x: 24, y: 62, w: 528, h: 34, text: `Send this code to @${bot}`, color: BODY },
      { x: 24, y: 106, w: 240, h: 56, text: `${code.slice(0, 3)} ${code.slice(3)}`, color: HI, pad: 10, border: { width: 2, color: 12, radius: 8 } },
      { x: 24, y: 180, w: 528, h: 34, text: 'or tap Connect Telegram on your phone.', color: DIM },
      { x: 24, y: 236, w: 528, h: 34, text: 'Code works for 10 minutes      2×  exit', color: DIM },
    ],
  }
}

/** Paired, but the speaker has no upcoming talk yet. */
export function noTalkScreen(bot: string): Screen {
  return {
    key: 'no-talk',
    texts: [
      { x: 24, y: 24, w: 528, h: 34, text: 'NO TALK YET', color: MID },
      { x: 24, y: 62, w: 528, h: 34, text: `In Telegram, send /new to @${bot}`, color: BODY },
      { x: 24, y: 96, w: 528, h: 34, text: 'Your talk shows up here on its own.', color: DIM },
      { x: 24, y: 236, w: 528, h: 34, text: 'Tap  use another Telegram      2×  exit', color: DIM },
    ],
  }
}

export function readyScreen(talk: TalkState): Screen {
  return {
    key: 'ready',
    texts: [
      { x: 24, y: 24, w: 528, h: 34, text: 'NEXT TALK', color: MID },
      { x: 24, y: 60, w: 528, h: 34, text: talk.title, color: HI },
      { x: 24, y: 94, w: 528, h: 34, text: `${talk.people} ${talk.people === 1 ? 'person' : 'people'} waiting`, color: BODY },
      { x: 24, y: 146, w: 300, h: 50, text: 'Tap to start the talk', color: HI, pad: 8, border: { width: 2, color: 12, radius: 8 } },
      { x: 24, y: 236, w: 528, h: 34, text: 'Not recording yet. REC starts when you tap.', color: DIM },
    ],
  }
}

/**
 * Live and paused share one layout: empty center, read-only strip at the bottom, and (while live)
 * the tray at the top right. `result` is the one-line outcome of the last clarity check.
 */
export function liveScreen(talk: TalkState, stt: SttState, tray: TrayItem[] = [], result: string | null = null): Screen {
  const texts: TextSpec[] = [strip(talk)]
  const note = sttNote(stt)
  const showTray = talk.status === 'live' && tray.length > 0
  if (showTray) texts.push({ x: 330, y: 50, w: 240, h: 34, text: tray.length > 1 ? 'Swipe  move      Tap  open' : 'Tap  open', color: DIM })
  const line = talk.status === 'paused' ? 'Tap  resume      2×  menu' : result ?? note
  if (line) texts.push({ x: 24, y: 214, w: 528, h: 34, text: line, color: result && talk.status !== 'paused' ? MID : DIM })
  return {
    key: `live:${talk.status}:${showTray ? tray.length > 1 ? 'tray+' : 'tray' : ''}:${line}`,
    texts,
    ...(showTray ? { images: [TRAY] } : {}),
  }
}

const cardBox = (width: number, color: number): TextSpec => ({ x: 16, y: 20, w: 544, h: 210, text: ' ', border: { width, color, radius: 8 } })
const cardLine = (y: number, text: string, color: number, h = 34): TextSpec => ({ x: 34, y, w: 508, h, text, color })

/** Confusion card: how many, about what, at which sentence. Evidence only, no advice. */
export function lostCard(talk: TalkState, item: LostItem): Screen {
  return {
    key: `lost:${item.id}:${item.count}:${item.people}:${item.topic}:${item.quote}`,
    texts: [
      cardBox(2, 7),
      cardLine(34, `LOST  ·  ${item.count} of ${item.people}`, MID),
      cardLine(70, item.topic, HI),
      cardLine(104, quoteText(item.quote), BODY, 64),
      cardLine(180, 'Tap  ask if clearer      2×  back', DIM),
      strip(talk),
    ],
  }
}

/** Live counts while the clarity check runs, only from the people who were lost. */
export function checkCard(talk: TalkState, check: CheckState): Screen {
  const waiting = Math.max(0, check.asked - check.clearer - check.stillLost)
  return {
    key: `check:${check.id}:${check.asked}:${check.clearer}:${check.stillLost}`,
    texts: [
      cardBox(3, 13),
      cardLine(34, `●  CHECKING  ·  asked the ${check.asked} who were lost`, HI),
      cardLine(70, `Clearer  ${check.clearer}`, HI),
      cardLine(104, `Still lost  ${check.stillLost}   ·   no answer yet  ${waiting}`, BODY),
      cardLine(180, 'Tap  done      2×  back, keep counting', DIM),
      strip(talk),
    ],
  }
}

/** One audience question; swipe moves through them, most upvoted first. */
export function questionCard(talk: TalkState, q: QuestionInfo, index: number, total: number): Screen {
  return {
    key: `question:${q.id}:${q.votes}:${index}:${total}`,
    texts: [
      cardBox(2, 7),
      cardLine(34, `QUESTION ${index + 1} OF ${total}  ·  ▲ ${q.votes}`, MID),
      cardLine(70, q.text, HI, 100),
      cardLine(180, total > 1 ? 'Tap  answering now      Swipe  next      2×  back' : 'Tap  answering now      2×  back', DIM),
      strip(talk),
    ],
  }
}

/** The question is marked "Answering now" for everyone while the speaker answers it. */
export function answeringCard(talk: TalkState, q: QuestionInfo): Screen {
  return {
    key: `answering:${q.id}:${q.votes}`,
    texts: [
      cardBox(3, 13),
      cardLine(34, `●  ANSWERING NOW  ·  ▲ ${q.votes}`, HI),
      cardLine(70, q.text, BODY, 100),
      cardLine(180, 'Tap  done      2×  back, not answered', DIM),
      strip(talk),
    ],
  }
}

/** A poll heard in the speaker's voice: start it, say it again, or ignore it. */
export function pollDraftCard(talk: TalkState, poll: PollItem): Screen {
  return {
    key: `poll:${poll.id}:${poll.question}:${poll.options.join('|')}`,
    texts: [
      cardBox(2, 7),
      cardLine(34, 'POLL  ·  heard just now', MID),
      cardLine(70, poll.question, HI, 64),
      cardLine(136, poll.options.join('   ·   '), BODY),
      cardLine(180, 'Tap  start      Swipe  say it again      2×  ignore', DIM),
      strip(talk),
    ],
  }
}

export function listeningCard(talk: TalkState): Screen {
  return {
    key: 'poll:listening',
    texts: [
      cardBox(2, 7),
      cardLine(34, 'SAY IT AGAIN', MID),
      cardLine(70, 'Ask the question once more. The poll updates from what you say.', BODY, 64),
      cardLine(180, '2×  cancel', DIM),
      strip(talk),
    ],
  }
}

/** Live counts while the poll runs (attendees see results only when it closes). */
export function pollLiveCard(talk: TalkState, poll: PollState): Screen {
  return {
    key: `poll-live:${poll.id}:${poll.votes.join(',')}`,
    texts: [
      cardBox(3, 13),
      cardLine(34, `●  POLL  ·  ${poll.total} ${poll.total === 1 ? 'vote' : 'votes'}`, HI),
      cardLine(70, poll.question, BODY),
      cardLine(106, pollCounts(poll), HI, 64),
      cardLine(180, 'Tap  close and show results      2×  cancel', DIM),
      strip(talk),
    ],
  }
}

export function pollCounts(poll: PollState): string {
  return poll.options.map((o, i) => `${o}  ${poll.votes[i]}`).join('     ')
}

export function pollResultText(poll: PollState): string {
  const pct = percents(poll.votes)
  return `Poll  ·  ${poll.options.map((o, i) => `${o} ${pct[i]}%`).join('  ·  ')}`
}

/** The line shown for a few seconds after the speaker taps done. */
export function resultText(check: CheckState): string {
  const base = `Clearer now  ·  ${check.clearer} of ${check.asked}`
  return check.stillLost > 0 ? `${base}   ·   Still lost  ${check.stillLost}` : base
}

/** Quotes fit two lens lines; long sentences keep their end, where the hard part usually is. */
export function quoteText(text: string, max = 84): string {
  const t = text.trim()
  if (t.length <= max) return `“${t}”`
  const tail = t.slice(t.length - (max - 1))
  const cut = tail.indexOf(' ')
  return `“…${cut > 0 && cut < 16 ? tail.slice(cut + 1) : tail}”`
}

export function menuScreen(talk: TalkState): Screen {
  return {
    key: `menu:${talk.status}`,
    texts: [
      { x: 24, y: 20, w: 528, h: 34, text: 'MENU', color: MID },
      { x: 24, y: 200, w: 528, h: 34, text: 'Swipe  move      Tap  choose      2×  back', color: DIM },
      strip(talk),
    ],
    list: { x: 12, y: 56, w: 552, h: 130, items: menuItems(talk) },
  }
}

export function menuItems(talk: TalkState): string[] {
  return [talk.status === 'paused' ? 'Resume recording' : 'Pause recording', 'End the talk', 'Back']
}

export function endedScreen(talk: TalkState, recap: Recap | null = null): Screen {
  const n = recap?.peak ?? talk.people
  const head = `TALK ENDED  ·  ${formatClock(talk.elapsedBeforeMs)}  ·  ${n} ${n === 1 ? 'PERSON' : 'PEOPLE'}`
  if (!recap) {
    return {
      key: 'ended',
      texts: [
        { x: 24, y: 24, w: 528, h: 34, text: head, color: MID },
        { x: 24, y: 72, w: 528, h: 34, text: 'Recording stopped. Preparing your recap…', color: BODY },
        { x: 24, y: 236, w: 528, h: 34, text: '2×  exit', color: DIM },
      ],
    }
  }
  const checked = recap.lost.filter((l) => l.check)
  const clearer = checked.reduce((n, l) => n + (l.check?.clearer ?? 0), 0)
  const asked = checked.reduce((n, l) => n + (l.check?.asked ?? 0), 0)
  const answered = recap.questions.filter((q) => q.status === 'answered').length
  const poll = recap.polls[recap.polls.length - 1]
  const lines = [
    recap.lost.length
      ? `Lost ${recap.lost.length}×${checked.length ? `  ·  checked ${checked.length}  ·  clearer ${clearer} of ${asked}` : ''}`
      : 'Nobody signalled being lost',
    recap.questions.length ? `Questions ${recap.questions.length}  ·  answered ${answered}` : 'No questions',
    poll ? `Poll  ·  ${poll.options.map((o, i) => `${o} ${percents(poll.votes)[i]}%`).join('  ·  ')}` : '',
    recap.likes ? `Good points ${recap.likes}${recap.liked[0] ? `  ·  most at ${formatClock(recap.liked[0].t)}` : ''}` : '',
  ].filter(Boolean)
  // Four lines fit above the footer only a little closer together.
  const [top, gap, h] = lines.length > 3 ? [64, 32, 32] : [70, 36, 34]
  return {
    key: `ended:${JSON.stringify(lines)}`,
    texts: [
      { x: 24, y: 24, w: 528, h: 34, text: head, color: MID },
      ...lines.map((text, i) => ({ x: 24, y: top + i * gap, w: 528, h, text, color: BODY })),
      { x: 24, y: 196, w: 528, h: 34, text: 'Recap in your Telegram chat. Transcript deleted.', color: DIM },
      { x: 24, y: 236, w: 528, h: 34, text: '2×  exit', color: DIM },
    ],
  }
}

function sttNote(stt: SttState): string {
  switch (stt) {
    case 'no_key': return 'Transcription off: no OpenAI key on the server'
    case 'error': return 'Transcription error: check the server log'
    case 'connecting': return 'Starting transcription…'
    default: return ''
  }
}
