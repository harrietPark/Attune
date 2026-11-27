// End of talk: the speaker's recap and each attendee's notes, built from the engine, the questions
// and the polls before the transcript is deleted. Plain functions, unit-tested.
import type { CheckResult, ClarityAnswer, Notes, Recap } from '@attune/protocol'
import type { LikeBoard } from './likes'
import type { PollDesk } from './polls'
import type { QuestionBoard } from './questions'
import type { EngineState, Check } from './understanding'
import { fallbackTopic } from './understanding'

const REEXPLAIN_GRACE_MS = 2000

const text = (st: EngineState, id: string | null | undefined) => (id ? st.sentences.find((s) => s.id === id) : undefined)

function checkResult(c: Check): CheckResult {
  const answers = Object.values(c.answers)
  return { asked: c.asked.length, clearer: answers.filter((a) => a === 'clearer').length, stillLost: answers.filter((a) => a === 'still_lost').length }
}

/** Most-focused sentence of a span (same rule as the live card). */
function quote(st: EngineState, spanId: string): string {
  const score = new Map<string, number>()
  for (const m of st.marks) {
    if (m.spanId !== spanId) continue
    for (const id of m.sentenceIds) score.set(id, (score.get(id) ?? 0) + 1)
    if (m.focusId) score.set(m.focusId, (score.get(m.focusId) ?? 0) + 2)
  }
  let best: string | undefined
  for (const [id, n] of score) if (best === undefined || n >= (score.get(best) ?? 0)) best = id
  return text(st, best)?.text ?? ''
}

export function buildRecap(args: {
  title: string
  durationMs: number
  peak: number
  engine: EngineState
  questions: QuestionBoard
  polls: PollDesk
  likes?: LikeBoard
  summary?: string[]
}): Recap {
  const st = args.engine
  const lost = st.spans
    .filter((s) => s.signaledAt !== null)
    .map((s) => {
      const q = quote(st, s.id)
      const checks = st.checks.filter((c) => c.spanId === s.id && !c.open)
      return {
        topic: s.topic ?? fallbackTopic(q),
        quote: q,
        count: new Set(st.marks.filter((m) => m.spanId === s.id).map((m) => m.key)).size,
        check: checks.length ? checkResult(checks[checks.length - 1]) : null,
      }
    })
  return {
    title: args.title,
    durationMs: args.durationMs,
    peak: args.peak,
    summary: args.summary ?? [],
    lost,
    questions: args.questions.viewFor('').map((q) => ({ text: q.text, votes: q.votes, status: q.status })),
    polls: args.polls.closed().map(({ poll, votes, total }) => ({ question: poll.question, options: poll.options, votes, total })),
    likes: args.likes?.total(st.sentences) ?? 0,
    liked: args.likes?.top(st.sentences, 3) ?? [],
  }
}

/** Where this person got lost: one entry per moment they marked, oldest first. */
export function lostNotesFor(st: EngineState, key: string): Notes['lost'] {
  const seen = new Set<string>()
  const out: Notes['lost'] = []
  for (const m of st.marks) {
    if (m.key !== key || !m.focusId) continue
    const groupKey = m.spanId ?? m.id
    if (seen.has(groupKey)) continue
    seen.add(groupKey)
    const focus = text(st, m.focusId)
    if (!focus) continue
    const span = m.spanId ? st.spans.find((s) => s.id === m.spanId) : undefined
    // Recomputed now that every sentence is transcribed: what the speaker said from opening the card
    // until sending the check (the last sentence usually lands a moment after the check went out).
    let reIds = span?.reexplainIds ?? []
    if (span?.openedT != null && span.checkT != null) {
      const from = span.openedT
      const to = span.checkT + REEXPLAIN_GRACE_MS
      reIds = st.sentences.filter((sn) => sn.t0 >= from && sn.t0 <= to).map((sn) => sn.id)
    }
    const re = joinSentences(reIds.map((id) => text(st, id)?.text))
    const check = st.checks.filter((c) => c.spanId === m.spanId && c.asked.includes(key) && !c.open).pop()
    out.push({
      t: focus.t0,
      sentence: focus.text,
      reexplained: re ? re.slice(0, 400) : null,
      check: check ? checkResult(check) : null,
      yourAnswer: (check?.answers[key] as ClarityAnswer | undefined) ?? null,
    })
  }
  return out.sort((a, b) => a.t - b.t)
}

export function buildNotes(recap: Recap, lost: Notes['lost'], liked: Notes['liked'], key: string, questions: QuestionBoard, polls: PollDesk, sentToTelegram: boolean): Notes {
  return {
    title: recap.title,
    durationMs: recap.durationMs,
    summary: recap.summary,
    lost,
    questions: questions.viewFor(key).map((q) => ({ text: q.text, votes: q.votes, status: q.status, mine: q.mine })),
    polls: polls.closed().map(({ poll, votes, total }) => ({ question: poll.question, options: poll.options, votes, total, yourVote: poll.votes[key] ?? null })),
    liked,
    sentToTelegram,
  }
}

/** Joins transcript sentences into readable text: a full stop where the transcript left none. */
export function joinSentences(parts: (string | undefined)[]): string {
  return parts.filter((p): p is string => !!p?.trim()).map((p) => p.trim()).map((p) => (/[.?!…:;,]$/.test(p) ? p : `${p}.`)).join(' ')
}
