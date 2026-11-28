import { describe, expect, it } from 'vitest'
import type { Sentence } from '@attune/protocol'
import { DEFAULT_CONFIG, UnderstandingEngine, fallbackTopic } from './understanding'

const S = (n: number, t0: number, t1: number, text = `Sentence ${n}.`): Sentence => ({ id: `n${n}`, t0, t1, text })

/** Ten sentences of 5 s each: n0 = 0–5 s, n1 = 5–10 s, … */
function talk(engine = new UnderstandingEngine()) {
  for (let i = 0; i < 10; i++) engine.addSentence(S(i, i * 5000, i * 5000 + 4800, `Sentence number ${i} here.`), 0)
  return engine
}

describe('understanding engine', () => {
  it('links a tap to the sentences of the last 20 s and focuses the latest one', () => {
    const e = talk()
    const m = e.mark('a', 30_000, 1000)!
    expect(m.spanId).not.toBeNull()
    expect(m.sentenceIds).toEqual(['n2', 'n3', 'n4', 'n5'])
    expect(m.focusId).toBe('n5')
  })

  it('links a caption-line tap to exactly that line', () => {
    const e = talk()
    const m = e.mark('a', 49_000, 1000, 'n1')!
    expect(m.sentenceIds).toEqual(['n1'])
    expect(e.mark('a', 49_000, 1000, 'nope')).toBeNull()
  })

  it('waits for transcription to catch up, then links', () => {
    const e = new UnderstandingEngine()
    e.addSentence(S(0, 0, 4800), 0)
    const m = e.mark('a', 8000, 1000)!
    expect(m.spanId).toBeNull()
    expect(e.addSentence(S(1, 5000, 9000), 1500)).toBe(true)
    expect(m.focusId).toBe('n1')
  })

  it('links at once when the tap comes just after the last caption', () => {
    const e = new UnderstandingEngine()
    e.addSentence(S(0, 0, 4800), 0)
    const m = e.mark('a', 6500, 1000)! // 1.7 s after the sentence ended: it is about n0 whatever comes next
    expect(m.spanId).not.toBeNull()
    expect(m.focusId).toBe('n0')
  })

  it('links with what is there after the wait', () => {
    const e = new UnderstandingEngine()
    e.addSentence(S(0, 0, 4800), 0)
    const m = e.mark('a', 7400, 1000)!
    expect(e.tick(1000 + DEFAULT_CONFIG.linkWaitMs - 1)).toBe(false)
    expect(e.tick(1000 + DEFAULT_CONFIG.linkWaitMs)).toBe(true)
    expect(m.focusId).toBe('n0')
  })

  it('merges taps on neighbouring sentences into one span, one mark per person', () => {
    const e = talk()
    const a = e.mark('a', 22_000, 1000, 'n4')!
    const b = e.mark('b', 27_000, 2000, 'n5')!
    e.mark('a', 23_000, 3000, 'n4')
    expect(a.spanId).toBe(b.spanId)
    expect(e.markersOf(b.spanId!)).toEqual(['b', 'a'])
    expect(e.spans).toHaveLength(1)
  })

  it('after a long pause, the next sentence is a new moment', () => {
    const e = new UnderstandingEngine()
    e.addSentence(S(0, 0, 4800), 0)
    e.addSentence(S(1, 60_000, 64_800), 0) // the speaker showed a video for a minute
    const a = e.mark('a', 5000, 1000, 'n0')!
    const b = e.mark('b', 66_000, 2000, 'n1')!
    expect(a.spanId).not.toBe(b.spanId)
    expect(e.spans).toHaveLength(2)
  })

  it('keeps distant moments apart', () => {
    const e = talk()
    e.mark('a', 0, 1000, 'n0')
    e.mark('b', 0, 1000, 'n8')
    expect(e.spans).toHaveLength(2)
  })

  it('signals from the first tap, in any size of room', () => {
    const e = talk()
    expect(e.evaluate(30, 2000)).toEqual([])
    e.mark('a', 30_000, 1000)
    expect(e.evaluate(30, 2000)).toHaveLength(1)
    expect(e.tray(30)[0]).toMatchObject({ kind: 'lost', count: 1, people: 30 })
    e.mark('b', 30_000, 1000)
    e.mark('c', 30_000, 1000)
    expect(e.evaluate(30, 2000)).toEqual([]) // already a signal: the count grows
    const [item] = e.tray(30)
    expect(item).toMatchObject({ kind: 'lost', count: 3, people: 30, checking: false, quote: 'Sentence number 5 here.' })
    expect(item.topic).toBe('Sentence number 5 here')
  })

  it('picks the most-focused sentence as the quote', () => {
    const e = talk()
    e.mark('a', 30_000, 1000, 'n4')
    e.mark('b', 30_000, 1000, 'n4')
    e.mark('c', 30_000, 1000)
    expect(e.quoteOf(e.spans[0].id)?.id).toBe('n4')
  })

  it('goes stale after quiet time and leaves the tray', () => {
    const e = talk()
    for (const k of ['a', 'b', 'c']) e.mark(k, 30_000, 1000)
    e.evaluate(5, 1000)
    expect(e.tick(1000 + DEFAULT_CONFIG.staleAfterMs - 1)).toBe(false)
    expect(e.tick(1000 + DEFAULT_CONFIG.staleAfterMs)).toBe(true)
    expect(e.spans[0].state).toBe('stale')
    expect(e.tray(5)).toEqual([])
  })

  it('undo takes back the latest tap', () => {
    const e = talk()
    e.mark('a', 30_000, 1000)
    expect(e.undo('a')).toBe(true)
    expect(e.spans).toHaveLength(0)
    expect(e.undo('a')).toBe(false)
  })

  it('runs the clarity check only with the people who marked the span', () => {
    const e = talk()
    for (const k of ['a', 'b', 'c']) e.mark(k, 30_000, 1000)
    const [spanId] = e.evaluate(5, 1000)
    e.openItem(spanId, 32_000)
    e.addSentence(S(10, 50_000, 54_000, 'Let me put that another way.'), 2000)
    const check = e.startCheck(spanId, 55_000, 3000)!
    expect(check.asked.sort()).toEqual(['a', 'b', 'c'])
    expect(e.span(spanId)!.reexplainIds).toEqual(['n7', 'n8', 'n9', 'n10'])
    expect(e.answer(check.id, 'a', 'clearer')).toBe(true)
    expect(e.answer(check.id, 'z', 'clearer')).toBe(false)
    e.answer(check.id, 'b', 'still_lost')
    expect(e.tray(5)[0].checking).toBe(true)
    expect(e.tick(1000 + DEFAULT_CONFIG.staleAfterMs * 2)).toBe(false) // a running check never goes stale
    expect(e.checkState(check)).toMatchObject({ asked: 3, clearer: 1, stillLost: 1, open: true })
    e.closeCheck(4000)
    expect(e.span(spanId)!.state).toBe('handled')
    expect(e.tray(5)).toEqual([])
    expect(e.openCheck()).toBeNull()
  })

  it('reports each person only their own taps', () => {
    const e = talk()
    e.mark('a', 30_000, 1000)
    e.mark('b', 30_000, 1000)
    expect(e.myMarks('a')).toEqual([{ id: expect.any(String), pending: false, focusId: 'n5', others: 1 }])
    expect(e.myMarks('z')).toEqual([])
  })

  it('survives a JSON round trip', () => {
    const e = talk()
    for (const k of ['a', 'b', 'c']) e.mark(k, 30_000, 1000)
    e.evaluate(5, 1000)
    const copy = new UnderstandingEngine(DEFAULT_CONFIG, JSON.parse(JSON.stringify(e.toJSON())))
    expect(copy.tray(5)).toEqual(e.tray(5))
    copy.mark('d', 30_000, 2000)
    expect(copy.tray(5)[0].count).toBe(4)
  })

  it('focuses on what was said a moment before the tap', () => {
    const e = talk()
    expect(e.mark('a', 26_000, 1000)!.focusId).toBe('n4') // n5 started only 1 s before the tap
    expect(e.mark('b', 28_000, 1000)!.focusId).toBe('n5')
  })

  it('makes a short fallback topic', () => {
    expect(fallbackTopic('“Above that, it’s eight dollars a seat.”')).toBe('Above that, it’s eight')
    expect(fallbackTopic('')).toBe('This part')
  })
})
