import { describe, expect, it } from 'vitest'
import type { Sentence } from '@attune/protocol'
import { PollDesk } from './polls'
import { QuestionBoard } from './questions'
import { UnderstandingEngine } from './understanding'
import { LikeBoard } from './likes'
import { buildNotes, buildRecap, lostNotesFor } from './wrapup'

const S = (n: number, text: string): Sentence => ({ id: `n${n}`, t0: n * 5000, t1: n * 5000 + 4800, text })

function talk() {
  const e = new UnderstandingEngine()
  const lines = ['Hello.', 'Teams under ten seats are free.', 'Above that, it is eight dollars a seat.', 'Seats are counted monthly.',
    'Let me put that another way.', 'Twelve people pay ninety-six dollars.', 'Any questions?']
  lines.forEach((t, i) => e.addSentence(S(i, t), 0))
  for (const k of ['a', 'b', 'c']) e.mark(k, 16_000, 1000, 'n2')
  e.mark('z', 1000, 1000, 'n0') // one person alone is a signal too
  const [span] = e.evaluate(10, 1000)
  e.setTopic(span, 'Per-seat pricing')
  e.openItem(span, 20_000)
  const check = e.startCheck(span, 31_000, 2000)!
  e.answer(check.id, 'a', 'clearer')
  e.answer(check.id, 'b', 'still_lost')
  e.closeCheck(3000)
  return e
}

describe('end of talk', () => {
  it('recaps signals with their check result, questions and polls', () => {
    const e = talk()
    const q = new QuestionBoard()
    q.add('a', 'Is there a school discount?', 1)
    const p = new PollDesk()
    const run = p.start(p.suggest('Which pricing?', ['Per seat', 'Per team'], 0)!.id, 1)!
    p.vote('a', run.id, 0)
    p.vote('b', run.id, 1)
    p.vote('c', run.id, 0)
    p.close(2)
    const r = buildRecap({ title: 'Pricing', durationMs: 60_000, peak: 10, engine: e.toJSON(), questions: q, polls: p, summary: ['One.'] })
    expect(r.lost).toEqual([
      { topic: 'Per-seat pricing', quote: 'Above that, it is eight dollars a seat.', count: 3, check: { asked: 3, clearer: 1, stillLost: 1 } },
      { topic: 'Hello', quote: 'Hello.', count: 1, check: null },
    ])
    expect(r.questions).toEqual([{ text: 'Is there a school discount?', votes: 0, status: 'open' }])
    expect(r.polls).toEqual([{ question: 'Which pricing?', options: ['Per seat', 'Per team'], votes: [2, 1], total: 3 }])
    expect(r).toMatchObject({ likes: 0, liked: [] })
  })

  it('recaps the good points by sentence', () => {
    const e = talk()
    const likes = new LikeBoard()
    // Sentence n1 runs 5.0–9.8 s; taps a moment after it (2.5 s reaction lag) land on it.
    likes.add('a', 9000, 1)
    likes.add('b', 10_000, 1)
    likes.add('c', 16_000, 1) // n2 (10–14.8 s): what was being said 2.5 s before the tap
    const r = buildRecap({ title: 'T', durationMs: 1, peak: 3, engine: e.toJSON(), questions: new QuestionBoard(), polls: new PollDesk(), likes })
    expect(r.likes).toBe(3)
    expect(r.liked).toEqual([
      { t: 5000, quote: 'Teams under ten seats are free.', count: 2 },
      { t: 10_000, quote: 'Above that, it is eight dollars a seat.', count: 1 },
    ])
  })

  it('gives each person their own lost moments with the re-explanation and their answer', () => {
    const e = talk()
    const a = lostNotesFor(e.toJSON(), 'a')
    expect(a).toEqual([{
      t: 10_000,
      sentence: 'Above that, it is eight dollars a seat.',
      reexplained: 'Let me put that another way. Twelve people pay ninety-six dollars. Any questions?',
      check: { asked: 3, clearer: 1, stillLost: 1 },
      yourAnswer: 'clearer',
    }])
    expect(lostNotesFor(e.toJSON(), 'c')[0].yourAnswer).toBeNull()
    expect(lostNotesFor(e.toJSON(), 'z')).toEqual([{ t: 0, sentence: 'Hello.', reexplained: null, check: null, yourAnswer: null }])
    expect(lostNotesFor(e.toJSON(), 'nobody')).toEqual([])
  })

  it('builds notes with the person’s own question and vote', () => {
    const e = talk()
    const q = new QuestionBoard()
    q.add('a', 'Mine?', 1)
    q.add('b', 'Theirs?', 2)
    const p = new PollDesk()
    const run = p.start(p.suggest('Which?', ['A', 'B'], 0)!.id, 1)!
    p.vote('a', run.id, 1)
    p.close(2)
    const recap = buildRecap({ title: 'T', durationMs: 1, peak: 1, engine: e.toJSON(), questions: q, polls: p })
    const n = buildNotes(recap, lostNotesFor(e.toJSON(), 'a'), [{ t: 5000, sentence: 'Teams under ten seats are free.' }], 'a', q, p, true)
    expect(n.liked).toEqual([{ t: 5000, sentence: 'Teams under ten seats are free.' }])
    expect(n.questions.find((x) => x.mine)?.text).toBe('Mine?')
    expect(n.polls[0].yourVote).toBe(1)
    expect(n.sentToTelegram).toBe(true)
  })
})
