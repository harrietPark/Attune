import { describe, expect, it } from 'vitest'
import { cap, notesMessage, recapMessage } from './messages'

describe('end-of-talk messages', () => {
  it('writes the speaker recap with checks, questions and polls', () => {
    const m = recapMessage({
      title: 'Pricing <that> scales', durationMs: 41 * 60_000, peak: 23, summary: ['Teams under 10 seats are free.'],
      lost: [{ topic: 'Per-seat pricing', quote: 'Eight dollars a seat.', count: 8, check: { asked: 8, clearer: 6, stillLost: 2 } }],
      questions: [{ text: 'Discount for schools?', votes: 3, status: 'seen' }],
      polls: [{ question: 'Which pricing?', options: ['Per seat', 'Per team'], votes: [6, 3], total: 9 }],
      likes: 7, liked: [{ t: 65_000, quote: 'Teams under ten seats are free.', count: 5 }, { t: 200_000, quote: 'No setup fee.', count: 1 }],
    })
    expect(m).toContain('<b>Recap · Pricing &lt;that&gt; scales</b>\n41 min · up to 23 people')
    expect(m).toContain('<b>👍 Good points</b> (7 in all)\n• 1:05 “Teams under ten seats are free.”: 5 people\n• 3:20 “No setup fee.”: 1 person')
    expect(m).toContain('8 people at “Eight dollars a seat.” → after your re-explanation: clearer 6 of 8, still lost 2')
    expect(m).toContain('Discount for schools? (▲ 3, seen, not answered)')
    expect(m).toContain('Per seat 67% · Per team 33% (9 votes)')
  })

  it('says "1 person", not "1 people", now that one tap is a signal', () => {
    const m = recapMessage({
      title: 'T', durationMs: 60_000, peak: 5, summary: [], questions: [], polls: [], likes: 0, liked: [],
      lost: [{ topic: 'Seats', quote: 'Eight dollars a seat.', count: 1, check: null }],
    })
    expect(m).toContain('1 person at “Eight dollars a seat.” (no check)')
    expect(m).not.toContain('Good points')
  })

  it('writes personal notes with the moment the person got lost', () => {
    const m = notesMessage({
      title: 'Pricing', durationMs: 90_000, summary: [], sentToTelegram: true,
      lost: [{ t: 845_000, sentence: 'Eight dollars a seat.', reexplained: 'Twelve people pay $96.', check: { asked: 8, clearer: 6, stillLost: 2 }, yourAnswer: 'clearer' }],
      questions: [{ text: 'Mine?', votes: 0, status: 'answered', mine: true }, { text: 'Not mine', votes: 2, status: 'open', mine: false }],
      polls: [], liked: [{ t: 65_000, sentence: 'Teams under ten seats are free.' }],
    })
    expect(m).toContain('• 14:05 “Eight dollars a seat.”\n  The speaker re-explained: “Twelve people pay $96.”\n  You said: clearer.')
    expect(m).toContain('<b>👍 Good points you marked</b>\n• 1:05 “Teams under ten seats are free.”')
    expect(m).toContain('Mine? (answered)')
    expect(m).not.toContain('Not mine')
  })
})

describe('cap', () => {
  it('cuts long messages at a line break so the HTML stays valid', () => {
    const long = Array.from({ length: 200 }, (_, i) => `<b>Question ${i}</b> fish &amp; chips`).join('\n')
    const out = cap(long, 1000)
    expect(out.length).toBeLessThanOrEqual(1000)
    expect(out.endsWith('\n…')).toBe(true)
    expect((out.match(/<b>/g) ?? []).length).toBe((out.match(/<\/b>/g) ?? []).length)
    expect(out).not.toMatch(/&[a-z]*$/m)
  })
})
