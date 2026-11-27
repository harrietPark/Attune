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
    expect(stripText(live, 62_000, 1)).toBe('●  REC  1:01  ·  23 here  ·  1 good point')
    expect(stripText(live, 62_000, 4)).toBe('●  REC  1:01  ·  23 here  ·  4 good points')
    expect(stripText(live, 62_000, 4).length).toBeLessThanOrEqual(46) // fits the 528 px strip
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

  it('shows the recap when the talk ends', () => {
    const ended = { ...talk, status: 'ended' as const, elapsedBeforeMs: 41 * 60_000 }
    expect(endedScreen(ended).texts.map((t) => t.text)).toContain('Recording stopped. Preparing your recap…')
    const sc = endedScreen(ended, {
      title: 'T', durationMs: 1, peak: 23, summary: [],
      lost: [{ topic: 'Per-seat pricing', quote: 'q', count: 8, check: { asked: 8, clearer: 6, stillLost: 2 } }, { topic: 'x', quote: 'y', count: 3, check: null }],
      questions: [{ text: 'a', votes: 1, status: 'answered' }, { text: 'b', votes: 0, status: 'open' }],
      polls: [{ question: 'Which?', options: ['Per seat', 'Per team'], votes: [6, 3], total: 9 }],
      likes: 0, liked: [],
    })
    expect(sc.texts.map((t) => t.text)).toEqual([
      'TALK ENDED  ·  41:00  ·  23 PEOPLE',
      'Lost 2×  ·  checked 1  ·  clearer 6 of 8',
      'Questions 2  ·  answered 1',
      'Poll  ·  Per seat 67%  ·  Per team 33%',
      'Recap in your Telegram chat. Transcript deleted.',
      '2×  exit',
    ])
    expect(sc.texts.length + 1).toBeLessThanOrEqual(8)
  })

  it('adds the good points to the recap and keeps four lines above the footer', () => {
    const ended = { ...talk, status: 'ended' as const, elapsedBeforeMs: 41 * 60_000 }
    const sc = endedScreen(ended, {
      title: 'T', durationMs: 1, peak: 23, summary: [],
      lost: [{ topic: 'Per-seat pricing', quote: 'q', count: 6, check: { asked: 6, clearer: 5, stillLost: 1 } }],
      questions: [{ text: 'a', votes: 1, status: 'answered' }],
      polls: [{ question: 'Which?', options: ['Per seat', 'Per team'], votes: [6, 3], total: 9 }],
      likes: 12, liked: [{ t: 42_000, quote: 'Teams under ten seats are free.', count: 5 }],
    })
    expect(sc.texts.map((t) => t.text)).toContain('Good points 12  ·  most at 0:42')
    expect(sc.texts.length + 1).toBeLessThanOrEqual(8)
    const body = sc.texts.slice(1, 5)
    const footer = sc.texts[5]
    for (const t of body) expect(t.y + t.h).toBeLessThanOrEqual(footer.y)
  })
})
