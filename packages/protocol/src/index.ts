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
/** A span becomes a signal on the lens at max(MIN_SIGNAL, ceil(SIGNAL_RATIO × people)) people. */
export const MIN_SIGNAL = 3
export const SIGNAL_RATIO = 0.15
/** Lens counts are batched (plus jitter) so the speaker cannot match a count change to one person. */
export const LENS_BATCH_MS = 5_000
export const LENS_JITTER_MS = 3_000
/** How long the attendee button shows "Sent · Undo" before it is ready for the next moment. */
export const SENT_STATE_MS = 30_000

export function signalThreshold(people: number): number {
  return Math.max(MIN_SIGNAL, Math.ceil(SIGNAL_RATIO * people))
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

export type TrayItem = LostItem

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
  // attendee
  | { type: 'lost'; sentenceId?: string }
  | { type: 'undo_lost' }
  | { type: 'clarity'; checkId: string; answer: ClarityAnswer }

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
  // attendee
  | { type: 'welcome'; anonymous: true; guest: boolean }
  | { type: 'me'; marks: MyMark[] }
  | { type: 'ask_clarity'; checkId: string; topic: string; quote: string }
  | { type: 'clarity_closed'; checkId: string }

// ---- helpers ---------------------------------------------------------------

/** Recorded time so far, in ms, for the bottom status strip. */
export function elapsedMs(talk: TalkState, now = Date.now()): number {
  const live = talk.status === 'live' && talk.liveSince ? now - talk.liveSince : 0
  return talk.elapsedBeforeMs + live
}

/** 754_000 → "12:34" */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const m = JSON.parse(raw)
    return m && typeof m.type === 'string' ? (m as ClientMessage) : null
  } catch {
    return null
  }
}
