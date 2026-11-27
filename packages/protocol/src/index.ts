// Shared WebSocket protocol between the glasses app, the Mini App and the server.
// One socket per client at /ws?talk=<id>&role=<speaker|attendee>.

// ---- audio -----------------------------------------------------------------

/** G2 and the Even Hub simulator deliver 16 kHz, 16-bit little-endian mono PCM. */
export const MIC_SAMPLE_RATE = 16_000
/** OpenAI Realtime transcription only accepts 24 kHz PCM16. */
export const STT_SAMPLE_RATE = 24_000
/** Glasses buffer mic audio into frames of this length before sending (fewer messages = free quota). */
export const AUDIO_FRAME_MS = 500
export const AUDIO_FRAME_BYTES = (MIC_SAMPLE_RATE * 2 * AUDIO_FRAME_MS) / 1000 // 16,000

// ---- understanding engine parameters (tune in rehearsal) -------------------

/** A "Didn't get that" tap links to the sentences spoken in this window before the tap. */
export const LINK_WINDOW_MS = 20_000
/** People tap a moment after the part they missed; the caption line shown as "lost here" is the one
 *  being spoken this long before the tap. */
export const REACTION_MS = 2_500
/** A tap waits this long for transcription to catch up before it links with what is there. */
export const LINK_WAIT_MS = 6_000
/** A confusion signal leaves the tray when nobody adds a mark for this long. */
export const STALE_AFTER_MS = 120_000
/** A span shows on the lens from the first tap. It stays a small count in the corner until the speaker taps. */
export const MIN_SIGNAL = 1
/** "Good point" taps: the lens shows how many came in over this window. One per person every MIN_LIKE_GAP_MS. */
export const LIKE_WINDOW_MS = 60_000
export const MIN_LIKE_GAP_MS = 2_000
/** Lens counts are batched (plus jitter) so the speaker cannot match a count change to one person. */
export const LENS_BATCH_MS = 5_000
export const LENS_JITTER_MS = 3_000
/** How long the attendee button shows "Sent · Undo" before it is ready for the next moment. */
export const SENT_STATE_MS = 30_000

// ---- questions and polls -----------------------------------------------------

export const QUESTION_MAX_CHARS = 140
export const QUESTIONS_PER_PERSON = 3
/** A poll the speaker's voice suggested leaves the tray after this long if nobody opens it. */
export const POLL_SUGGESTION_MS = 20_000
/** After "say it again", the next sentences are checked for the poll this long. */
export const POLL_REDO_MS = 15_000
export const POLL_MAX_OPTIONS = 4

export function signalThreshold(_people: number): number {
  return MIN_SIGNAL
}

// ---- talk state ------------------------------------------------------------

export type Role = 'speaker' | 'attendee'
export type TalkStatus = 'ready' | 'live' | 'paused' | 'ended'

export interface TalkState {
  id: string
  title: string
  status: TalkStatus
  /** Epoch ms when the talk was first started (null before start). */
  startedAt: number | null
  /** Milliseconds recorded before the current live stretch (pauses excluded). */
  elapsedBeforeMs: number
  /** Epoch ms when the current live stretch began (null unless live). */
  liveSince: number | null
  /** Attendees connected right now (verified, one per person). */
  people: number
  /** Most attendees at once during the talk. */
  peak?: number
}

export interface Sentence {
  id: string
  /** Talk-relative start and end, in ms of recorded time. */
  t0: number
  t1: number
  text: string
}

// ---- lens: tray and check ---------------------------------------------------

/** One confusion signal in the speaker's tray. Carries what the card needs, so opening it is instant. */
export interface LostItem {
  id: string
  kind: 'lost'
  /** People who marked this span. */
  count: number
  /** People in the room when the tray was sent. */
  people: number
  topic: string
  /** The sentence most people got lost at. */
  quote: string
  /** A clarity check is running for this span. */
  checking: boolean
}

export type QuestionStatus = 'open' | 'seen' | 'answering' | 'answered'

export interface QuestionInfo {
  id: string
  text: string
  votes: number
  status: QuestionStatus
}

/** Open questions (not answered), answering first, then most votes. One tray item for all of them. */
export interface QuestionsItem {
  id: 'questions'
  kind: 'questions'
  count: number
  list: QuestionInfo[]
}

/** A poll heard in the speaker's voice, waiting for the speaker to start, redo or ignore it. */
export interface PollItem {
  id: string
  kind: 'poll'
  question: string
  options: string[]
}

/** Tray order is priority: poll suggestion (it expires), confusion signals, questions. */
export type TrayItem = LostItem | QuestionsItem | PollItem

/** A running or just-closed poll. Speakers always see counts; attendees see them once it closes. */
export interface PollState {
  id: string
  question: string
  options: string[]
  votes: number[]
  total: number
  open: boolean
}

export type ClarityAnswer = 'clearer' | 'still_lost'

export interface CheckState {
  id: string
  spanId: string
  topic: string
  /** People the check went to (those who marked the span). */
  asked: number
  clearer: number
  stillLost: number
  /** false once the speaker taps done; the lens shows the result line for a few seconds. */
  open: boolean
}

// ---- attendee: own marks ----------------------------------------------------

/** A question as one attendee sees it. */
export interface QuestionView extends QuestionInfo {
  mine: boolean
  voted: boolean
}

/** A poll as one attendee sees it: counts only after it closes. */
export interface PollView {
  id: string
  question: string
  options: string[]
  open: boolean
  myVote: number | null
  votes: number[] | null
  total: number | null
}

// ---- end of talk ------------------------------------------------------------

export interface CheckResult {
  asked: number
  clearer: number
  stillLost: number
}

/** The speaker's recap: on the lens right away, then in the bot chat with the AI summary. */
export interface Recap {
  title: string
  durationMs: number
  peak: number
  /** Up to 3 short lines; empty until the AI summary is ready (or when it is unavailable). */
  summary: string[]
  lost: { topic: string; quote: string; count: number; check: CheckResult | null }[]
  questions: { text: string; votes: number; status: QuestionStatus }[]
  polls: { question: string; options: string[]; votes: number[]; total: number }[]
  /** "Good point" taps: how many in all, and the sentences that got the most (up to 3). */
  likes: number
  liked: { t: number; quote: string; count: number }[]
}

/** One attendee's notes: what everyone gets, plus where this person got lost. */
export interface Notes {
  title: string
  durationMs: number
  summary: string[]
  lost: {
    /** Talk time of the sentence. */
    t: number
    sentence: string
    /** What the speaker said when re-explaining, if they did. */
    reexplained: string | null
    check: CheckResult | null
    yourAnswer: ClarityAnswer | null
  }[]
  questions: { text: string; votes: number; status: QuestionStatus; mine: boolean }[]
  polls: { question: string; options: string[]; votes: number[]; total: number; yourVote: number | null }[]
  /** Sentences this person tapped "Good point" on. */
  liked: { t: number; sentence: string }[]
  /** A copy went to the person's Telegram chat with the bot. */
  sentToTelegram: boolean
}

export interface MyMark {
  id: string
  /** Waiting for transcription to catch up. */
  pending: boolean
  /** The caption line this tap most likely refers to. */
  focusId: string | null
  /** Other people who marked the same moment. */
  others: number
}

// ---- client → server -------------------------------------------------------

/** `reset_talk` only works on a local server (DEV_RESET=1) and puts an ended talk back to ready. */
export type SpeakerAction = 'start_talk' | 'pause' | 'resume' | 'end_talk' | 'reset_talk'

export type ClientMessage =
  /** Attendees send Telegram `initData`; a local server also accepts a `guestId` (ALLOW_GUESTS=1). */
  | { type: 'hello'; role: Role; deviceToken?: string; initData?: string; guestId?: string }
  | { type: 'ping' }
  // speaker
  | { type: 'action'; action: SpeakerAction }
  | { type: 'open_item'; id: string }
  | { type: 'send_check'; spanId: string }
  | { type: 'close_check' }
  /** The question card is showing this question (the asker sees "Seen by the speaker"). */
  | { type: 'question_seen'; qid: string }
  | { type: 'answering'; qid: string }
  /** `done: false` = back without answering (status returns to seen). */
  | { type: 'answered'; qid: string; done: boolean }
  | { type: 'poll_start'; id: string }
  | { type: 'poll_redo'; id: string }
  | { type: 'poll_ignore'; id: string }
  | { type: 'poll_close' }
  | { type: 'poll_cancel' }
  // attendee
  /** `ageMs`: how long ago the person tapped, when the tap waited on the phone for the connection. */
  | { type: 'lost'; sentenceId?: string; ageMs?: number }
  | { type: 'undo_lost' }
  /** "Good point": something landed. Linked to the sentence said just before, like `lost`. */
  | { type: 'like'; ageMs?: number }
  | { type: 'clarity'; checkId: string; answer: ClarityAnswer }
  | { type: 'ask'; text: string }
  /** Send my notes by Telegram message when the talk ends (after Telegram's write-access prompt). */
  | { type: 'notes_optin'; on: boolean }
  /** Three short lines on the last 5 minutes, only for the person asking. */
  | { type: 'catchup' }
  | { type: 'upvote'; qid: string }
  | { type: 'vote'; pollId: string; option: number }

// ---- server → client -------------------------------------------------------

export type ServerMessage =
  | { type: 'talk'; talk: TalkState }
  | { type: 'caption'; sentence: Sentence }
  | { type: 'caption_partial'; itemId: string; text: string }
  | { type: 'error'; message: string }
  | { type: 'pong' }
  // speaker
  | { type: 'stt'; state: 'off' | 'connecting' | 'on' | 'no_key' | 'error'; detail?: string }
  | { type: 'tray'; items: TrayItem[] }
  | { type: 'check'; check: CheckState | null }
  | { type: 'recap'; recap: Recap }
  /** "Good point" taps in the last LIKE_WINDOW_MS, batched like the tray. */
  | { type: 'likes'; recent: number }
  /** Running poll for the lens (null: none). `listening` while waiting for "say it again". */
  | { type: 'poll_live'; poll: PollState | null; listening: boolean }
  // attendee
  | { type: 'welcome'; anonymous: true; guest: boolean }
  | { type: 'me'; marks: MyMark[] }
  /** The server took a "Good point" tap. */
  | { type: 'liked' }
  | { type: 'ask_clarity'; checkId: string; topic: string; quote: string }
  | { type: 'clarity_closed'; checkId: string }
  | { type: 'questions'; items: QuestionView[]; left: number }
  | { type: 'ask_result'; ok: boolean; message: string }
  | { type: 'poll'; poll: PollView | null }
  | { type: 'notes'; notes: Notes }
  | { type: 'catchup'; lines: string[]; message?: string }

// ---- helpers ---------------------------------------------------------------

/** Recorded time so far, in ms, for the bottom status strip. */
export function elapsedMs(talk: TalkState, now = Date.now()): number {
  const live = talk.status === 'live' && talk.liveSince ? now - talk.liveSince : 0
  return talk.elapsedBeforeMs + live
}

/** 754_000 → "12:34" */
/** Whole-number percentages that always add up to 100 (largest remainder), e.g. 7 and 1 → 88 and 12. */
export function percents(votes: number[]): number[] {
  const total = votes.reduce((a, b) => a + b, 0)
  if (!total) return votes.map(() => 0)
  const exact = votes.map((v) => (v / total) * 100)
  const out = exact.map(Math.floor)
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0])
  for (let k = 0; k < 100 - out.reduce((a, b) => a + b, 0); k++) out[order[k][1]]++
  return out
}

export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  // Talks over an hour read 1:05:09, not 65:09.
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${Math.floor(s / 60)}:${ss}`
}

export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const m = JSON.parse(raw)
    return m && typeof m.type === 'string' ? (m as ClientMessage) : null
  } catch {
    return null
  }
}
