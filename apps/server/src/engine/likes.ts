// "Good point" taps. Each tap keeps only who (an anonymous key) and when; the sentence it refers to is
// worked out at the end of the talk, once every sentence is transcribed: the one being said a moment
// before the tap, like a confusion mark. Live, the lens only gets a count of recent taps.
import { LIKE_WINDOW_MS, MIN_LIKE_GAP_MS, REACTION_MS, type Sentence } from '@attune/protocol'

export interface Like {
  key: string
  /** Talk time of the tap (the audio timeline the sentences use). */
  t: number
  /** Epoch ms, for the live count. */
  at: number
}

export interface LikesState {
  likes: Like[]
}

/** The sentence a tap at talk time `t` refers to: the last one that started before the reaction lag. */
export function sentenceAt(sentences: Sentence[], t: number, reactionMs = REACTION_MS): Sentence | undefined {
  let best: Sentence | undefined
  for (const s of sentences) if (s.t0 <= t - reactionMs && (!best || s.t0 > best.t0)) best = s
  // A tap in the first seconds of a sentence that followed nothing: that sentence.
  return best ?? sentences.filter((s) => s.t0 <= t).sort((a, b) => b.t0 - a.t0)[0]
}

export class LikeBoard {
  private s: LikesState

  constructor(saved?: LikesState) {
    this.s = saved ?? { likes: [] }
  }

  /** Adds a tap unless the same person tapped within MIN_LIKE_GAP_MS. Returns whether it counted. */
  add(key: string, t: number, at: number): boolean {
    for (let i = this.s.likes.length - 1; i >= 0; i--) {
      const l = this.s.likes[i]
      if (l.key !== key) continue
      if (at - l.at < MIN_LIKE_GAP_MS) return false
      break
    }
    this.s.likes.push({ key, t, at })
    return true
  }

  /** People who tapped within the window (one person tapping twice counts once). */
  recent(now: number, windowMs = LIKE_WINDOW_MS): number {
    return new Set(this.s.likes.filter((l) => now - l.at < windowMs).map((l) => l.key)).size
  }

  /** Taps by sentence, each person counted once per sentence. */
  private bySentence(sentences: Sentence[]): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>()
    for (const l of this.s.likes) {
      const s = sentenceAt(sentences, l.t)
      if (!s) continue
      if (!out.has(s.id)) out.set(s.id, new Set())
      out.get(s.id)!.add(l.key)
    }
    return out
  }

  /** All taps, each person counted once per sentence. Taps with no sentence (transcription off) count one each. */
  total(sentences: Sentence[]): number {
    let n = this.s.likes.filter((l) => !sentenceAt(sentences, l.t)).length
    for (const keys of this.bySentence(sentences).values()) n += keys.size
    return n
  }

  /** The sentences most people tapped on, most first (ties: earlier first). */
  top(sentences: Sentence[], n = 3): { t: number; quote: string; count: number }[] {
    return [...this.bySentence(sentences)]
      .map(([id, keys]) => ({ s: sentences.find((x) => x.id === id)!, count: keys.size }))
      .sort((a, b) => b.count - a.count || a.s.t0 - b.s.t0)
      .slice(0, n)
      .map(({ s, count }) => ({ t: s.t0, quote: s.text, count }))
  }

  /** The sentences one person tapped on, in talk order. */
  mine(key: string, sentences: Sentence[]): { t: number; sentence: string }[] {
    const ids = new Set<string>()
    for (const l of this.s.likes) {
      if (l.key !== key) continue
      const s = sentenceAt(sentences, l.t)
      if (s) ids.add(s.id)
    }
    return sentences.filter((s) => ids.has(s.id)).sort((a, b) => a.t0 - b.t0).map((s) => ({ t: s.t0, sentence: s.text }))
  }

  keys(): string[] {
    return [...new Set(this.s.likes.map((l) => l.key))]
  }

  reset(): void {
    this.s = { likes: [] }
  }

  toJSON(): LikesState {
    return this.s
  }
}
