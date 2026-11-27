import { describe, expect, it } from 'vitest'
import type { Sentence } from '@attune/protocol'
import { LikeBoard, sentenceAt } from './likes'

const S = (n: number, text: string): Sentence => ({ id: `n${n}`, t0: n * 5000, t1: n * 5000 + 4800, text })
const sentences = [S(0, 'Hello.'), S(1, 'Teams under ten seats are free.'), S(2, 'Above that, eight dollars a seat.')]

describe('good points', () => {
  it('links a tap to what was being said a moment before', () => {
    expect(sentenceAt(sentences, 8000)?.id).toBe('n1') // 5.5 s: n1 had started
    expect(sentenceAt(sentences, 11_000)?.id).toBe('n1') // n2 only just started: they mean n1
    expect(sentenceAt(sentences, 13_000)?.id).toBe('n2')
    expect(sentenceAt(sentences, 1000)?.id).toBe('n0') // the very start of the talk
    expect(sentenceAt([], 1000)).toBeUndefined()
  })

  it('takes one tap per person every 2 seconds', () => {
    const b = new LikeBoard()
    expect(b.add('a', 8000, 100_000)).toBe(true)
    expect(b.add('a', 8500, 100_500)).toBe(false)
    expect(b.add('b', 8500, 100_500)).toBe(true)
    expect(b.add('a', 13_000, 102_100)).toBe(true)
  })

  it('counts people in the last minute for the lens', () => {
    const b = new LikeBoard()
    b.add('a', 8000, 100_000)
    b.add('a', 13_000, 103_000)
    b.add('b', 13_000, 103_000)
    expect(b.recent(110_000)).toBe(2) // a twice counts once
    expect(b.recent(160_500)).toBe(2)
    expect(b.recent(163_500)).toBe(0)
  })

  it('ranks sentences and keeps each person once per sentence', () => {
    const b = new LikeBoard()
    b.add('a', 8000, 1)
    b.add('a', 9000, 5000) // the same sentence again
    b.add('b', 9000, 1)
    b.add('a', 13_000, 9000)
    expect(b.total(sentences)).toBe(3)
    expect(b.top(sentences)).toEqual([
      { t: 5000, quote: 'Teams under ten seats are free.', count: 2 },
      { t: 10_000, quote: 'Above that, eight dollars a seat.', count: 1 },
    ])
    expect(b.mine('a', sentences)).toEqual([
      { t: 5000, sentence: 'Teams under ten seats are free.' },
      { t: 10_000, sentence: 'Above that, eight dollars a seat.' },
    ])
    expect(b.mine('nobody', sentences)).toEqual([])
    expect(b.keys().sort()).toEqual(['a', 'b'])
  })

  it('still counts taps when there is no transcript', () => {
    const b = new LikeBoard()
    b.add('a', 8000, 1)
    b.add('b', 9000, 1)
    expect(b.total([])).toBe(2)
    expect(b.top([])).toEqual([])
    expect(b.mine('a', [])).toEqual([])
  })
})
