import { describe, expect, it } from 'vitest'
import { AUDIO_FRAME_BYTES, type TalkState } from '@attune/protocol'
import { FrameBuffer } from './mic'
import { endedScreen, liveScreen, menuItems, menuScreen, readyScreen, stripText } from './screens'

const talk: TalkState = { id: 'demo', title: 'Demo talk', status: 'ready', startedAt: null, elapsedBeforeMs: 0, liveSince: null, people: 23 }

describe('FrameBuffer', () => {
  it('turns 100 ms mic events into 500 ms frames', () => {
    const frames: Uint8Array[] = []
    const fb = new FrameBuffer((f) => frames.push(f))
    for (let i = 0; i < 12; i++) fb.push(new Uint8Array(3200).fill(i))
    expect(frames).toHaveLength(2)
    expect(frames.every((f) => f.length === AUDIO_FRAME_BYTES)).toBe(true)
    expect(frames[1][0]).toBe(5)
    fb.flush()
    expect(frames).toHaveLength(3)
    expect(frames[2].length).toBe(6400)
  })
})

describe('screens', () => {
  it('stays within the 8 text/list container budget (+1 capture container)', () => {
    const live = { ...talk, status: 'live' as const, liveSince: Date.now() }
    for (const s of [readyScreen(talk), liveScreen(live, 'no_key'), menuScreen(live), endedScreen(talk)]) {
      const count = s.texts.length + (s.list ? 1 : 1)
      expect(count).toBeLessThanOrEqual(8)
    }
  })

  it('shows REC and the clock while live', () => {
    const live = { ...talk, status: 'live' as const, liveSince: 1_000 }
    expect(stripText(live, 62_000)).toBe('●  REC  1:01  ·  23 here')
  })

  it('offers resume in the menu while paused', () => {
    expect(menuItems({ ...talk, status: 'paused' })[0]).toBe('Resume recording')
    expect(menuItems({ ...talk, status: 'live' })[0]).toBe('Pause recording')
  })
})
