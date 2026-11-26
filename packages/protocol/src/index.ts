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
  people: number
}

export interface Sentence {
  id: string
  /** Talk-relative start and end, in ms of recorded time. */
  t0: number
  t1: number
  text: string
}

// ---- client → server -------------------------------------------------------

/** `reset_talk` only works on a local server (DEV_RESET=1) and puts an ended talk back to ready. */
export type SpeakerAction = 'start_talk' | 'pause' | 'resume' | 'end_talk' | 'reset_talk'

export type ClientMessage =
  | { type: 'hello'; role: Role; deviceToken?: string; initData?: string }
  | { type: 'action'; action: SpeakerAction }
  | { type: 'ping' }

// ---- server → client -------------------------------------------------------

export type ServerMessage =
  | { type: 'talk'; talk: TalkState }
  | { type: 'caption'; sentence: Sentence }
  | { type: 'caption_partial'; itemId: string; text: string }
  | { type: 'stt'; state: 'off' | 'connecting' | 'on' | 'no_key' | 'error'; detail?: string }
  | { type: 'error'; message: string }
  | { type: 'pong' }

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
