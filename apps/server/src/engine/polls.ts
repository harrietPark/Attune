// Voice-to-Poll: a question the speaker asks out loud becomes a poll suggestion in the tray.
// The speaker starts it, asks it again (the next sentences replace the draft) or ignores it.
// While it runs, the lens sees live counts; attendees see results only once it closes.
import {
  POLL_MAX_OPTIONS,
  POLL_REDO_MS,
  POLL_SUGGESTION_MS,
  type PollItem,
  type PollState,
  type PollView,
} from '@attune/protocol'

/** Cheap first pass before the AI: sentences that could be a poll question. */
export const POLL_HINT = /\?|\b(which|prefer|vote|poll|raise your hand|show of hands|how many of you|would you rather)\b/i

export interface Suggestion {
  id: string
  question: string
  options: string[]
  createdAt: number
  /** Opened on the lens: it no longer expires on its own. */
  opened: boolean
}

export interface Poll {
  id: string
  question: string
  options: string[]
  /** key → option index */
  votes: Record<string, number>
  open: boolean
  startedAt: number
  closedAt: number | null
}

export interface PollsState {
  seq: number
  suggestion: Suggestion | null
  /** The running poll, or the last closed one (so late joiners still see results). */
  current: Poll | null
  redoUntil: number | null
  /** Every poll that closed with results, for the recap and notes. */
  history?: Poll[]
}

export function cleanOptions(options: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of options) {
    const o = raw.replace(/\s+/g, ' ').trim().replace(/[?.!,;:]+$/, '').trim()
    if (!o || o.length > 40 || seen.has(o.toLowerCase())) continue
    seen.add(o.toLowerCase())
    out.push(o[0].toUpperCase() + o.slice(1))
  }
  return out.slice(0, POLL_MAX_OPTIONS)
}

export class PollDesk {
  private s: PollsState

  constructor(state?: PollsState) {
    this.s = state ?? { seq: 0, suggestion: null, current: null, redoUntil: null }
  }

  toJSON(): PollsState {
    return this.s
  }

  reset(): void {
    this.s = { seq: 0, suggestion: null, current: null, redoUntil: null }
  }

  get running(): Poll | null {
    return this.s.current?.open ? this.s.current : null
  }

  /** True while the speaker asked to say the question again and we wait for it. */
  listening(now: number): boolean {
    return this.s.redoUntil !== null && now < this.s.redoUntil
  }

  /** Whether a finalized sentence should go to the AI poll check. */
  wantsCheck(text: string, now: number): boolean {
    if (this.running) return false
    return this.listening(now) || POLL_HINT.test(text)
  }

  /** A new suggestion replaces an unopened one; a redo ends the listening window. */
  suggest(question: string, options: string[], now: number): Suggestion | null {
    const opts = cleanOptions(options)
    if (this.running || opts.length < 2 || !question.trim()) return null
    // The same poll heard again (the follow-up caption confirmed it): keep the card the speaker may be reading.
    const cur = this.s.suggestion
    if (cur && cur.options.join('|').toLowerCase() === opts.join('|').toLowerCase()) return cur
    const id = this.s.suggestion?.opened ? this.s.suggestion.id : `p${++this.s.seq}`
    this.s.suggestion = { id, question: question.trim().slice(0, 120), options: opts, createdAt: now, opened: this.s.suggestion?.opened ?? false }
    this.s.redoUntil = null
    return this.s.suggestion
  }

  open(id: string): void {
    if (this.s.suggestion?.id === id) this.s.suggestion.opened = true
  }

  /** Drops a suggestion nobody opened, and ends a listening window. Returns true when something changed. */
  expire(now: number): boolean {
    let changed = false
    const sug = this.s.suggestion
    if (sug && !sug.opened && now - sug.createdAt >= POLL_SUGGESTION_MS) {
      this.s.suggestion = null
      changed = true
    }
    if (this.s.redoUntil !== null && now >= this.s.redoUntil) {
      this.s.redoUntil = null
      changed = true
    }
    return changed
  }

  start(id: string, now: number): Poll | null {
    const sug = this.s.suggestion
    if (!sug || sug.id !== id || this.running) return null
    this.s.current = { id: sug.id, question: sug.question, options: sug.options, votes: {}, open: true, startedAt: now, closedAt: null }
    this.s.suggestion = null
    return this.s.current
  }

  redo(id: string, now: number): boolean {
    if (this.s.suggestion?.id !== id) return false
    this.s.suggestion = null
    this.s.redoUntil = now + POLL_REDO_MS
    return true
  }

  ignore(id: string): boolean {
    if (this.s.suggestion?.id !== id) return false
    this.s.suggestion = null
    return true
  }

  vote(key: string, pollId: string, option: number): boolean {
    const p = this.running
    if (!p || p.id !== pollId || !Number.isInteger(option) || option < 0 || option >= p.options.length) return false
    p.votes[key] = option
    return true
  }

  close(now: number): Poll | null {
    const p = this.running
    if (!p) return null
    p.open = false
    p.closedAt = now
    this.s.history = [...(this.s.history ?? []), p]
    return p
  }

  /** Stops the poll without publishing anything. */
  cancel(): boolean {
    if (!this.running) return false
    this.s.current = null
    return true
  }

  /** Closed polls with counts, oldest first. */
  closed(): { poll: Poll; votes: number[]; total: number }[] {
    return (this.s.history ?? []).map((p) => {
      const votes = p.options.map((_, i) => Object.values(p.votes).filter((v) => v === i).length)
      return { poll: p, votes, total: votes.reduce((a, b) => a + b, 0) }
    })
  }

  trayItem(): PollItem | null {
    const s = this.s.suggestion
    return s ? { id: s.id, kind: 'poll', question: s.question, options: s.options } : null
  }

  hasOpenWork(): boolean {
    return this.s.suggestion !== null || this.s.redoUntil !== null
  }

  /** For the lens: counts always. */
  state(): PollState | null {
    const p = this.s.current
    if (!p) return null
    const votes = p.options.map((_, i) => Object.values(p.votes).filter((v) => v === i).length)
    return { id: p.id, question: p.question, options: p.options, votes, total: votes.reduce((a, b) => a + b, 0), open: p.open }
  }

  /** For one attendee: their vote, and counts only once the poll closed. */
  viewFor(key: string): PollView | null {
    const p = this.s.current
    if (!p) return null
    const st = this.state()!
    return {
      id: p.id,
      question: p.question,
      options: p.options,
      open: p.open,
      myVote: p.votes[key] ?? null,
      votes: p.open ? null : st.votes,
      total: p.open ? null : st.total,
    }
  }
}
