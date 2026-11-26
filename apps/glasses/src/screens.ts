// Pure screen builders: talk state in, container specs out. No SDK calls here, so they are testable.
// Lens rules: 576 × 288, ≤ 8 text/list containers per page, brightness 1–4 for hierarchy.
import { elapsedMs, formatClock, type TalkState } from '@attune/protocol'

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

export interface Screen {
  key: string
  texts: TextSpec[]
  /** When present the list captures input; otherwise a full-screen text container does. */
  list?: ListSpec
}

export type SttState = 'off' | 'connecting' | 'on' | 'no_key' | 'error'

export function stripText(talk: TalkState, now = Date.now()): string {
  const clock = formatClock(elapsedMs(talk, now))
  if (talk.status === 'live') return `●  REC  ${clock}  ·  ${talk.people} here`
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

/** Live and paused share one layout: empty center, read-only strip at the bottom. */
export function liveScreen(talk: TalkState, stt: SttState): Screen {
  const texts: TextSpec[] = [strip(talk)]
  const note = sttNote(stt)
  if (talk.status === 'paused') texts.push({ x: 24, y: 214, w: 528, h: 34, text: 'Tap  resume      2×  menu', color: DIM })
  else if (note) texts.push({ x: 24, y: 214, w: 528, h: 34, text: note, color: DIM })
  return { key: `live:${talk.status}:${note}`, texts }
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

export function endedScreen(talk: TalkState): Screen {
  return {
    key: 'ended',
    texts: [
      { x: 24, y: 24, w: 528, h: 34, text: `TALK ENDED  ·  ${formatClock(talk.elapsedBeforeMs)}  ·  ${talk.people} PEOPLE`, color: MID },
      { x: 24, y: 72, w: 528, h: 34, text: 'Recording stopped.', color: BODY },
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
