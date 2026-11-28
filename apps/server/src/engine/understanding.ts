// Understanding engine: turns anonymous "Didn't get that" taps into confusion signals for the lens.
// Plain TypeScript with no I/O, so it is unit-tested and its state can be saved as JSON.
//
// 1. Link   A tap at talk time t links to the sentences overlapping [t − window, t]; a tapped caption
//           line links to that sentence. A tap waits (up to LINK_WAIT_MS) for transcription to catch up.
// 2. Span   Taps whose sentences touch (same or neighbouring sentences) share one span.
// 3. Signal A span with ≥ threshold(people) people becomes `signaled` and shows in the tray.
// 4. Check  The speaker asks only that span's people "Is that clearer now?"; done → `handled`.
// 5. Stale  No new taps for STALE_AFTER_MS → `stale`. Handled and stale spans leave the tray.
import {
  LINK_WAIT_MS,
  LINK_WINDOW_MS,
  REACTION_MS,
  STALE_AFTER_MS,
  signalThreshold,
  type CheckState,
  type ClarityAnswer,
  type LostItem,
  type MyMark,
  type Sentence,
} from '@attune/protocol'

export interface EngineConfig {
  linkWindowMs: number
  linkWaitMs: number
  reactionMs: number
  staleAfterMs: number
  threshold: (people: number) => number
}

export const DEFAULT_CONFIG: EngineConfig = {
  linkWindowMs: LINK_WINDOW_MS,
  linkWaitMs: LINK_WAIT_MS,
  reactionMs: REACTION_MS,
  staleAfterMs: STALE_AFTER_MS,
  threshold: signalThreshold,
}

export interface Mark {
  id: string
  key: string
  /** Talk time of the tap, in ms of recorded time. */
  t: number
  /** Wall clock of the tap. */
  at: number
  explicitId: string | null
  spanId: string | null
  focusId: string | null
  sentenceIds: string[]
}

export type SpanState = 'active' | 'signaled' | 'handled' | 'stale'

export interface Span {
  id: string
  /** In talk order. */
  sentenceIds: string[]
  state: SpanState
  createdAt: number
  lastMarkAt: number
  signaledAt: number | null
  closedAt: number | null
  topic: string | null
  /** Talk time when the speaker first opened the card; what follows is the re-explanation. */
  openedT: number | null
  /** Talk time when the speaker sent the clarity check: the end of the re-explanation. */
  checkT?: number | null
  reexplainIds: string[]
}

export interface Check {
  id: string
  spanId: string
  asked: string[]
  answers: Record<string, ClarityAnswer>
  open: boolean
  startedAt: number
  closedAt: number | null
}

export interface EngineState {
  seq: number
  sentences: Sentence[]
  marks: Mark[]
  spans: Span[]
  checks: Check[]
}

const emptyState = (): EngineState => ({ seq: 0, sentences: [], marks: [], spans: [], checks: [] })
const isOpen = (s: Span) => s.state === 'active' || s.state === 'signaled'

/** Drop a tap that still has nothing to link to after this many link waits. */
const DROP_AFTER_WAITS = 5

export class UnderstandingEngine {
  private s: EngineState
  private readonly index = new Map<string, number>()

  constructor(private readonly cfg: EngineConfig = DEFAULT_CONFIG, state?: EngineState) {
    this.s = state ?? emptyState()
    this.s.sentences.forEach((sn, i) => this.index.set(sn.id, i))
  }

  toJSON(): EngineState {
    return this.s
  }

  reset(): void {
    this.s = emptyState()
    this.index.clear()
  }

  get sentences(): readonly Sentence[] {
    return this.s.sentences
  }

  sentence(id: string): Sentence | undefined {
    const i = this.index.get(id)
    return i === undefined ? undefined : this.s.sentences[i]
  }

  // ---- input ------------------------------------------------------------------

  /** Returns true when waiting taps got linked. */
  addSentence(sn: Sentence, now: number): boolean {
    if (this.index.has(sn.id)) return false
    this.index.set(sn.id, this.s.sentences.length)
    this.s.sentences.push(sn)
    return this.linkPending(now, false)
  }

  /** A tap. Returns the mark, or null when the tapped caption line is unknown. */
  mark(key: string, t: number, now: number, explicitId?: string): Mark | null {
    if (explicitId !== undefined && !this.index.has(explicitId)) return null
    const m: Mark = {
      id: `m${++this.s.seq}`, key, t, at: now, explicitId: explicitId ?? null, spanId: null, focusId: null, sentenceIds: [],
    }
    this.s.marks.push(m)
    this.link(m, now, false)
    return m
  }

  /** Takes back this person's latest tap that is not part of a closed span. */
  undo(key: string): boolean {
    for (let i = this.s.marks.length - 1; i >= 0; i--) {
      const m = this.s.marks[i]
      if (m.key !== key) continue
      const span = m.spanId ? this.span(m.spanId) : null
      if (span && !isOpen(span)) return false
      this.s.marks.splice(i, 1)
      if (span && this.markersOf(span.id).length === 0) {
        if (span.state === 'active') this.s.spans = this.s.spans.filter((x) => x !== span)
        else this.close(span, 'stale', m.at)
      }
      return true
    }
    return false
  }

  /** Links overdue taps and retires quiet spans. Returns true when anything changed. */
  tick(now: number): boolean {
    let changed = this.linkPending(now, true)
    const open = this.openCheck()
    for (const span of this.s.spans) {
      if (!isOpen(span) || open?.spanId === span.id) continue
      if (now - span.lastMarkAt >= this.cfg.staleAfterMs) {
        this.close(span, 'stale', now)
        changed = true
      }
    }
    return changed
  }

  /** Promotes spans that reached the threshold. Returns the ids that just became signals. */
  evaluate(people: number, now: number): string[] {
    const need = this.cfg.threshold(people)
    const fresh: string[] = []
    for (const span of this.s.spans) {
      if (span.state === 'active' && this.markersOf(span.id).length >= need) {
        span.state = 'signaled'
        span.signaledAt = now
        fresh.push(span.id)
      }
    }
    return fresh
  }

  setTopic(spanId: string, topic: string): void {
    const span = this.span(spanId)
    if (span) span.topic = topic
  }

  /** The speaker opened the card: what is said from now on counts as the re-explanation. */
  openItem(spanId: string, t: number): void {
    const span = this.span(spanId)
    if (span && span.openedT === null) span.openedT = t
  }

  // ---- clarity check ----------------------------------------------------------

  startCheck(spanId: string, t: number, now: number): Check | null {
    const span = this.span(spanId)
    if (!span || span.state !== 'signaled') return null
    const running = this.openCheck()
    if (running?.spanId === spanId) return running
    if (running) this.closeCheck(now)
    const last = this.sentence(span.sentenceIds[span.sentenceIds.length - 1])
    const from = span.openedT ?? last?.t1 ?? t
    span.checkT = t
    span.reexplainIds = this.s.sentences.filter((sn) => sn.t0 >= from && sn.t0 <= t).map((sn) => sn.id)
    const check: Check = {
      id: `c${++this.s.seq}`, spanId, asked: this.markersOf(spanId), answers: {}, open: true, startedAt: now, closedAt: null,
    }
    this.s.checks.push(check)
    return check
  }

  answer(checkId: string, key: string, answer: ClarityAnswer): boolean {
    const check = this.s.checks.find((c) => c.id === checkId)
    if (!check?.open || !check.asked.includes(key)) return false
    check.answers[key] = answer
    return true
  }

  closeCheck(now: number): Check | null {
    const check = this.openCheck()
    if (!check) return null
    check.open = false
    check.closedAt = now
    const span = this.span(check.spanId)
    if (span && isOpen(span)) this.close(span, 'handled', now)
    return check
  }

  openCheck(): Check | null {
    return this.s.checks.find((c) => c.open) ?? null
  }

  lastCheck(): Check | null {
    return this.s.checks[this.s.checks.length - 1] ?? null
  }

  checkState(check: Check): CheckState {
    const answers = Object.values(check.answers)
    return {
      id: check.id,
      spanId: check.spanId,
      topic: this.topicOf(check.spanId),
      asked: check.asked.length,
      clearer: answers.filter((a) => a === 'clearer').length,
      stillLost: answers.filter((a) => a === 'still_lost').length,
      open: check.open,
    }
  }

  // ---- views ------------------------------------------------------------------

  /** Tray items, newest signal first. */
  tray(people: number): LostItem[] {
    const checking = this.openCheck()?.spanId
    return this.s.spans
      .filter((s) => s.state === 'signaled')
      .sort((a, b) => (b.signaledAt ?? 0) - (a.signaledAt ?? 0))
      .map((s) => ({
        id: s.id,
        kind: 'lost' as const,
        count: this.markersOf(s.id).length,
        people: Math.max(people, this.markersOf(s.id).length),
        topic: this.topicOf(s.id),
        quote: this.quoteOf(s.id)?.text ?? '',
        checking: checking === s.id,
      }))
  }

  myMarks(key: string): MyMark[] {
    return this.s.marks
      .filter((m) => m.key === key)
      .map((m) => ({
        id: m.id,
        pending: m.spanId === null,
        focusId: m.focusId,
        others: m.spanId ? this.markersOf(m.spanId).length - 1 : 0,
      }))
  }

  /** People (keys) who marked this span. */
  markersOf(spanId: string): string[] {
    return [...new Set(this.s.marks.filter((m) => m.spanId === spanId).map((m) => m.key))]
  }

  /** Keys with at least one tap, for sending everyone their own state. */
  keysWithMarks(): string[] {
    return [...new Set(this.s.marks.map((m) => m.key))]
  }

  span(id: string): Span | undefined {
    return this.s.spans.find((s) => s.id === id)
  }

  get spans(): readonly Span[] {
    return this.s.spans
  }

  hasOpenWork(): boolean {
    return this.s.marks.some((m) => m.spanId === null) || this.s.spans.some(isOpen) || this.openCheck() !== null
  }

  /** Most-focused sentence of the span; ties go to more links, then to the later sentence. */
  quoteOf(spanId: string): Sentence | undefined {
    const span = this.span(spanId)
    if (!span) return undefined
    const score = new Map<string, number>()
    for (const m of this.s.marks) {
      if (m.spanId !== spanId) continue
      for (const id of m.sentenceIds) score.set(id, (score.get(id) ?? 0) + 1)
      if (m.focusId) score.set(m.focusId, (score.get(m.focusId) ?? 0) + 2)
    }
    let best: string | undefined
    for (const id of span.sentenceIds) {
      if (best === undefined || (score.get(id) ?? 0) >= (score.get(best) ?? 0)) best = id
    }
    return best ? this.sentence(best) : undefined
  }

  topicOf(spanId: string): string {
    const span = this.span(spanId)
    if (span?.topic) return span.topic
    return fallbackTopic(this.quoteOf(spanId)?.text ?? '')
  }

  // ---- internals --------------------------------------------------------------

  private linkPending(now: number, force: boolean): boolean {
    let changed = false
    for (const m of [...this.s.marks]) {
      if (m.spanId === null && this.link(m, now, force)) changed = true
    }
    return changed
  }

  /** Links one waiting tap. Returns true when it was linked or dropped. */
  private link(m: Mark, now: number, force: boolean): boolean {
    let ids: string[]
    let focus: string
    if (m.explicitId) {
      ids = [m.explicitId]
      focus = m.explicitId
    } else {
      const sents = this.s.sentences
      // Caught up when the captions reach the tap, or nearly: a tap focuses on what was said reactionMs
      // before it, so a caption still on its way could not change which line it is about. People tap
      // just after the sentence they missed, and that tap should count at once, not after the next one.
      const caughtUp = sents.length > 0 && sents[sents.length - 1].t1 >= m.t - this.cfg.reactionMs
      const waited = now - m.at >= this.cfg.linkWaitMs
      if (!caughtUp && !(force && waited)) return false
      const inWindow = sents.filter((sn) => sn.t1 >= m.t - this.cfg.linkWindowMs && sn.t0 < m.t)
      if (inWindow.length === 0) {
        if (now - m.at >= this.cfg.linkWaitMs * DROP_AFTER_WAITS) {
          this.s.marks = this.s.marks.filter((x) => x !== m)
          return true
        }
        return false
      }
      ids = inWindow.map((sn) => sn.id)
      // People tap a moment after the part they missed: focus on what was being said reactionMs earlier.
      const before = inWindow.filter((sn) => sn.t0 < m.t - this.cfg.reactionMs)
      focus = (before[before.length - 1] ?? inWindow[inWindow.length - 1]).id
    }
    m.sentenceIds = ids
    m.focusId = focus
    this.assign(m, now)
    return true
  }

  private assign(m: Mark, now: number): void {
    const idx = m.sentenceIds.map((id) => this.index.get(id)!).sort((a, b) => a - b)
    const sents = this.s.sentences
    // Next to each other in the talk *and* in time: after a long pause (a demo, a video) the next
    // sentence is a new moment, not more of the old confusion.
    const near = (i: number, j: number) => {
      const a = sents[Math.min(i, j)]
      const b = sents[Math.max(i, j)]
      return !!a && !!b && b.t0 - a.t1 <= this.cfg.linkWindowMs
    }
    const touches = (span: Span) =>
      span.sentenceIds.some((id) => {
        const i = this.index.get(id)!
        return idx.some((j) => Math.abs(i - j) <= 1 && near(i, j))
      })
    const touching = this.s.spans.filter((s) => isOpen(s) && touches(s)).sort((a, b) => a.createdAt - b.createdAt)

    let target: Span
    if (touching.length === 0) {
      target = {
        id: `s${++this.s.seq}`, sentenceIds: [], state: 'active', createdAt: now, lastMarkAt: now,
        signaledAt: null, closedAt: null, topic: null, openedT: null, reexplainIds: [],
      }
      this.s.spans.push(target)
    } else {
      target = touching[0]
      for (const other of touching.slice(1)) this.merge(target, other)
    }

    const isNewPerson = !this.s.marks.some((x) => x !== m && x.spanId === target.id && x.key === m.key)
    // One mark per person per span: the newer tap replaces the older one.
    this.s.marks = this.s.marks.filter((x) => !(x !== m && x.spanId === target.id && x.key === m.key))
    m.spanId = target.id
    target.sentenceIds = this.sortIds([...target.sentenceIds, ...m.sentenceIds])
    if (isNewPerson) target.lastMarkAt = now
  }

  private merge(into: Span, from: Span): void {
    for (const m of this.s.marks) if (m.spanId === from.id) m.spanId = into.id
    // Keep one mark per person after the merge (the newest).
    const seen = new Set<string>()
    this.s.marks = [...this.s.marks].reverse().filter((m) => {
      if (m.spanId !== into.id) return true
      if (seen.has(m.key)) return false
      seen.add(m.key)
      return true
    }).reverse()
    into.sentenceIds = this.sortIds([...into.sentenceIds, ...from.sentenceIds])
    into.lastMarkAt = Math.max(into.lastMarkAt, from.lastMarkAt)
    if (from.state === 'signaled') {
      into.signaledAt = into.state === 'signaled' ? Math.min(into.signaledAt ?? Infinity, from.signaledAt ?? Infinity) : from.signaledAt
      into.state = 'signaled'
    }
    into.topic ??= from.topic
    into.openedT ??= from.openedT
    this.s.spans = this.s.spans.filter((s) => s !== from)
  }

  private close(span: Span, state: 'handled' | 'stale', now: number): void {
    span.state = state
    span.closedAt = now
  }

  private sortIds(ids: string[]): string[] {
    return [...new Set(ids)].sort((a, b) => this.index.get(a)! - this.index.get(b)!)
  }
}

/** First four words of the sentence, without trailing punctuation. */
export function fallbackTopic(text: string): string {
  const words = text.replace(/[“”"]/g, '').split(/\s+/).filter(Boolean).slice(0, 4).join(' ')
  return words.replace(/[.,;:!?…]+$/, '') || 'This part'
}
