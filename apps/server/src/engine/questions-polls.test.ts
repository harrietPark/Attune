import { describe, expect, it } from 'vitest'
import { POLL_REDO_MS, POLL_SUGGESTION_MS } from '@attune/protocol'
import { PollDesk, cleanOptions } from './polls'
import { QuestionBoard, checkQuestion } from './questions'

describe('questions', () => {
  it('checks length, the per-person limit and the word list', () => {
    expect(checkQuestion('  How   does pricing work? ', 0)).toEqual({ ok: true, text: 'How does pricing work?' })
    expect(checkQuestion('hi', 0).ok).toBe(false)
    expect(checkQuestion('x'.repeat(141), 0).ok).toBe(false)
    expect(checkQuestion('Why is this so stupid?', 0).ok).toBe(false)
    expect(checkQuestion('A fine question?', 3)).toEqual({ ok: false, message: 'You can ask up to 3 questions in this talk.' })
  })

  it('orders by status and votes; askers cannot upvote their own', () => {
    const b = new QuestionBoard()
    const q1 = b.add('a', 'First?', 1)
    const q2 = b.add('b', 'Second?', 2)
    expect(b.upvote('a', q1.id)).toBe(false)
    b.upvote('a', q2.id)
    b.upvote('c', q2.id)
    expect(b.unanswered().map((q) => q.id)).toEqual([q2.id, q1.id])
    b.upvote('c', q2.id) // toggle off
    expect(b.unanswered()[0].votes).toBe(1)
    expect(b.left('a')).toBe(2)
  })

  it('goes open → seen → answering → answered, one at a time', () => {
    const b = new QuestionBoard()
    const q1 = b.add('a', 'First?', 1)
    const q2 = b.add('b', 'Second?', 2)
    expect(b.seen(q1.id)).toBe(true)
    b.answering(q1.id)
    b.answering(q2.id)
    expect(b.get(q1.id)!.status).toBe('seen')
    expect(b.unanswered()[0].id).toBe(q2.id)
    expect(b.answered(q2.id, false)).toBe(true)
    expect(b.get(q2.id)!.status).toBe('seen')
    b.answering(q2.id)
    b.answered(q2.id, true)
    expect(b.unanswered().map((q) => q.id)).toEqual([q1.id])
    expect(b.viewFor('b').at(-1)).toMatchObject({ id: q2.id, status: 'answered', mine: true })
  })
})

describe('polls', () => {
  it('cleans the options the AI heard', () => {
    expect(cleanOptions(['per seat', 'Per seat', ' per team? ', '', 'a'.repeat(41), 'usage', 'flat', 'other'])).toEqual(['Per seat', 'Per team', 'Usage', 'Flat'])
  })

  it('only checks likely questions, and everything while listening', () => {
    const d = new PollDesk()
    expect(d.wantsCheck('Which do you prefer, per seat or per team?', 0)).toBe(true)
    expect(d.wantsCheck('Teams under ten seats are free.', 0)).toBe(false)
    const s = d.suggest('Which pricing?', ['Per seat', 'Per team'], 0)!
    d.redo(s.id, 1000)
    expect(d.wantsCheck('Teams under ten seats are free.', 2000)).toBe(true)
    expect(d.listening(1000 + POLL_REDO_MS)).toBe(false)
  })

  it('a confirming follow-up keeps the card; new options replace a wrong guess', () => {
    const d = new PollDesk()
    const s1 = d.suggest('Which do you prefer?', ['Monthly', 'Yearly'], 0)!
    expect(d.suggest('Which do you prefer, monthly or yearly?', ['monthly', 'yearly'], 1000)).toBe(s1)
    const s2 = d.suggest('Which do you prefer?', ['Per seat', 'Per team', 'Usage based'], 2000)!
    expect(s2.options).toEqual(['Per seat', 'Per team', 'Usage based'])
    expect(d.trayItem()?.options).toHaveLength(3)
  })

  it('expires an unopened suggestion after 20 s, keeps an opened one', () => {
    const d = new PollDesk()
    const s = d.suggest('Which pricing?', ['Per seat', 'Per team'], 0)!
    expect(d.expire(POLL_SUGGESTION_MS - 1)).toBe(false)
    expect(d.expire(POLL_SUGGESTION_MS)).toBe(true)
    expect(d.trayItem()).toBeNull()
    const s2 = d.suggest('Which pricing?', ['Per seat', 'Per team'], 0)!
    d.open(s2.id)
    expect(d.expire(POLL_SUGGESTION_MS * 2)).toBe(false)
    expect(s.id).not.toBe(s2.id)
  })

  it('runs a poll: votes are private until it closes', () => {
    const d = new PollDesk()
    const s = d.suggest('Which pricing do you prefer?', ['Per seat', 'Per team', 'Usage-based'], 0)!
    const p = d.start(s.id, 1)!
    expect(d.trayItem()).toBeNull()
    expect(d.vote('a', p.id, 0)).toBe(true)
    expect(d.vote('b', p.id, 1)).toBe(true)
    expect(d.vote('b', p.id, 0)).toBe(true) // changed vote
    expect(d.vote('c', p.id, 9)).toBe(false)
    expect(d.state()).toMatchObject({ votes: [2, 0, 0], total: 2, open: true })
    expect(d.viewFor('a')).toMatchObject({ myVote: 0, votes: null, total: null })
    d.close(2)
    expect(d.viewFor('z')).toMatchObject({ myVote: null, votes: [2, 0, 0], total: 2, open: false })
    expect(d.vote('c', p.id, 1)).toBe(false)
  })

  it('cancel publishes nothing; no suggestion while a poll runs', () => {
    const d = new PollDesk()
    const p = d.start(d.suggest('Which?', ['A', 'B'], 0)!.id, 1)!
    expect(d.suggest('Another?', ['C', 'D'], 2)).toBeNull()
    expect(d.cancel()).toBe(true)
    expect(d.viewFor('a')).toBeNull()
    expect(p.id).toBe('p1')
  })
})
