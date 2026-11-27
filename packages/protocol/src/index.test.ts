import { describe, expect, it } from 'vitest'
import { AUDIO_FRAME_BYTES, elapsedMs, formatClock, parseClientMessage, type TalkState } from './index'

const base: TalkState = { id: 'demo', title: 'Demo', status: 'ready', startedAt: null, elapsedBeforeMs: 0, liveSince: null, people: 0 }

describe('protocol helpers', () => {
  it('sizes a 500 ms frame of 16 kHz PCM16', () => {
    expect(AUDIO_FRAME_BYTES).toBe(16_000)
  })

  it('formats the status-strip clock', () => {
    expect(formatClock(0)).toBe('0:00')
    expect(formatClock(61_900)).toBe('1:01')
    expect(formatClock(3_909_000)).toBe('1:05:09')
    expect(formatClock(754_000)).toBe('12:34')
  })

  it('counts recorded time across pauses', () => {
    const live: TalkState = { ...base, status: 'live', elapsedBeforeMs: 30_000, liveSince: 1_000 }
    expect(elapsedMs(live, 11_000)).toBe(40_000)
    expect(elapsedMs({ ...live, status: 'paused', liveSince: null }, 99_000)).toBe(30_000)
  })

  it('rejects malformed messages', () => {
    expect(parseClientMessage('not json')).toBeNull()
    expect(parseClientMessage('{"x":1}')).toBeNull()
    expect(parseClientMessage('{"type":"ping"}')).toEqual({ type: 'ping' })
  })
})
