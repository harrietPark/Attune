// Anonymous questions: ask (3 per person, 140 chars), upvote, and the speaker's statuses
// open → seen → answering → answered. Plain TypeScript, saved as JSON with the talk.
import {
  QUESTION_MAX_CHARS,
  QUESTIONS_PER_PERSON,
  type QuestionInfo,
  type QuestionStatus,
  type QuestionView,
} from '@attune/protocol'

export interface Question {
  id: string
  /** Anonymous per-talk key of the asker; never sent to anyone. */
  key: string
  text: string
  voters: string[]
  status: QuestionStatus
  createdAt: number
}

export interface QuestionsState {
  seq: number
  list: Question[]
}

/** Obvious insults are held before any AI check (which catches the rest). */
const BLOCKED = /\b(fuck\w*|shit\w*|bitch\w*|asshole\w*|cunt\w*|retard\w*|idiot\w*|moron\w*|stupid)\b/i

export type AskCheck = { ok: true; text: string } | { ok: false; message: string }

/** Cleans the text and applies the local rules (length, limit, word list). */
export function checkQuestion(raw: string, askedSoFar: number): AskCheck {
  const text = raw.replace(/\s+/g, ' ').trim()
  if (askedSoFar >= QUESTIONS_PER_PERSON) return { ok: false, message: `You can ask up to ${QUESTIONS_PER_PERSON} questions in this talk.` }
  if (text.length < 3) return { ok: false, message: 'That question is too short.' }
  if (text.length > QUESTION_MAX_CHARS) return { ok: false, message: `Questions can be up to ${QUESTION_MAX_CHARS} characters.` }
  if (BLOCKED.test(text)) return { ok: false, message: 'Held by the filter. Try asking it without insults.' }
  return { ok: true, text }
}

const ORDER: Record<QuestionStatus, number> = { answering: 0, open: 1, seen: 1, answered: 2 }

export class QuestionBoard {
  private s: QuestionsState

  constructor(state?: QuestionsState) {
    this.s = state ?? { seq: 0, list: [] }
  }

  toJSON(): QuestionsState {
    return this.s
  }

  reset(): void {
    this.s = { seq: 0, list: [] }
  }

  askedBy(key: string): number {
    return this.s.list.filter((q) => q.key === key).length
  }

  left(key: string): number {
    return Math.max(0, QUESTIONS_PER_PERSON - this.askedBy(key))
  }

  add(key: string, text: string, now: number): Question {
    const q: Question = { id: `q${++this.s.seq}`, key, text, voters: [], status: 'open', createdAt: now }
    this.s.list.push(q)
    return q
  }

  get(id: string): Question | undefined {
    return this.s.list.find((q) => q.id === id)
  }

  /** Toggles this person's upvote. Askers cannot upvote their own question. */
  upvote(key: string, id: string): boolean {
    const q = this.get(id)
    if (!q || q.key === key || q.status === 'answered') return false
    q.voters = q.voters.includes(key) ? q.voters.filter((k) => k !== key) : [...q.voters, key]
    return true
  }

  seen(id: string): boolean {
    const q = this.get(id)
    if (!q || q.status !== 'open') return false
    q.status = 'seen'
    return true
  }

  /** Only one question is answered at a time. */
  answering(id: string): boolean {
    const q = this.get(id)
    if (!q || q.status === 'answered') return false
    for (const other of this.s.list) if (other.status === 'answering' && other !== q) other.status = 'seen'
    q.status = 'answering'
    return true
  }

  answered(id: string, done: boolean): boolean {
    const q = this.get(id)
    if (!q || q.status !== 'answering') return false
    q.status = done ? 'answered' : 'seen'
    return true
  }

  answeringNow(): Question | undefined {
    return this.s.list.find((q) => q.status === 'answering')
  }

  /** For the lens: unanswered questions, the one being answered first, then by votes, then oldest. */
  unanswered(limit = 10): QuestionInfo[] {
    return this.sorted()
      .filter((q) => q.status !== 'answered')
      .slice(0, limit)
      .map((q) => ({ id: q.id, text: q.text, votes: q.voters.length, status: q.status }))
  }

  /** For one attendee: every question with their own flags; answered ones last. */
  viewFor(key: string): QuestionView[] {
    return this.sorted().map((q) => ({
      id: q.id,
      text: q.text,
      votes: q.voters.length,
      status: q.status,
      mine: q.key === key,
      voted: q.voters.includes(key),
    }))
  }

  private sorted(): Question[] {
    return [...this.s.list].sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.voters.length - a.voters.length || a.createdAt - b.createdAt)
  }
}
