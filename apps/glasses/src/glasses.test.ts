import { describe, expect, it } from 'vitest'
import { AUDIO_FRAME_BYTES, type CheckState, type LostItem, type TalkState } from '@attune/protocol'
import { FrameBuffer } from './mic'
import {
  TRAY, answeringCard, checkCard, endedScreen, listeningCard, liveScreen, lostCard, menuItems, menuScreen, pollDraftCard,
  pollLiveCard, pollResultText, questionCard, quoteText, readyScreen, resultText, stripText,
} from './screens'

const talk: TalkState = { id: 'demo', title: 'Demo talk', status: 'ready', startedAt: null, elapsedBeforeMs: 0, liveSince: null, people: 23 }
const live = { ...talk, status: 'live' as const, liveSince: 1_000 }
const item: LostItem = { id: 's1', kind: 'lost', count: 8, people: 23, topic: 'Per-seat pricing', quote: 'Above that, it is eight dollars a seat each month.', checking: false }
const check: CheckState = { id: 'c1', spanId: 's1', topic: 'Per-seat pricing', asked: 8, clearer: 5, stillLost: 1, open: true }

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
    const screens = [readyScreen(talk), liveScreen(live, 'no_key'), liveScreen(live, 'on', [item, item], 'Clearer now'), menuScreen(live),
      endedScreen(talk), lostCard(live, item), checkCard(live, check)]
    for (const s of screens) {
      expect(s.texts.length + 1).toBeLessThanOrEqual(8)
      expect(s.images?.length ?? 0).toBeLessThanOrEqual(4)
    }
  })

  it('shows REC and the clock while live', () => {
    expect(stripText(live, 62_000)).toBe('●  REC  1:01  ·  23 here')
  })

  it('offers resume in the menu while paused', () => {
    expect(menuItems({ ...talk, status: 'paused' })[0]).toBe('Resume recording')
    expect(menuItems({ ...talk, status: 'live' })[0]).toBe('Pause recording')
  })

  it('shows the tray only while live and only with items', () => {
    expect(liveScreen(live, 'on').images).toBeUndefined()
    expect(liveScreen(live, 'on', [item]).images).toEqual([TRAY])
    expect(liveScreen(live, 'on', [item]).texts.some((t) => t.text === 'Tap  open')).toBe(true)
    expect(liveScreen({ ...live, status: 'paused' }, 'on', [item]).images).toBeUndefined()
  })

  it('shows evidence on the card: how many, about what, where', () => {
    const texts = lostCard(live, item).texts.map((t) => t.text)
    expect(texts).toContain('LOST  ·  8 of 23')
    expect(texts).toContain('Per-seat pricing')
    expect(texts).toContain('“Above that, it is eight dollars a seat each month.”')
    expect(checkCard(live, check).texts.map((t) => t.text)).toContain('Still lost  1   ·   no answer yet  2')
    expect(resultText({ ...check, open: false })).toBe('Clearer now  ·  5 of 8   ·   Still lost  1')
  })

  it('keeps the end of long quotes', () => {
    const q = quoteText('So the way billing works is that above ten seats it is eight dollars a seat each month, billed on the peak seat count of the cycle.')
    expect(q.startsWith('“…')).toBe(true)
    expect(q.endsWith('cycle.”')).toBe(true)
    expect(q.length).toBeLessThanOrEqual(88)
  })

  it('shows questions, polls and answering within the container budget', () => {
    const q = { id: 'q1', text: 'How does pricing work for teams bigger than ten people?', votes: 8, status: 'open' as const }
    const draft = { id: 'p1', kind: 'poll' as const, question: 'Which pricing do you prefer?', options: ['Per seat', 'Per team'] }
    const poll = { id: 'p1', question: 'Which pricing do you prefer?', options: ['Per seat', 'Per team', 'Usage'], votes: [6, 3, 2], total: 11, open: true }
    for (const sc of [questionCard(live, q, 0, 3), answeringCard(live, q), pollDraftCard(live, draft), listeningCard(live), pollLiveCard(live, poll)]) {
      expect(sc.texts.length + 1).toBeLessThanOrEqual(8)
    }
    expect(questionCard(live, q, 0, 3).texts.map((t) => t.text)).toContain('QUESTION 1 OF 3  ·  ▲ 8')
    expect(pollLiveCard(live, poll).texts.map((t) => t.text)).toContain('Per seat  6     Per team  3     Usage  2')
    expect(pollResultText({ ...poll, open: false })).toBe('Poll  ·  Per seat 55%  ·  Per team 27%  ·  Usage 18%')
  })
})
