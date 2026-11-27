import { rms } from './pcm'

/**
 * Decides where one spoken sentence ends, so we can ask OpenAI for its final transcript.
 * gpt-live-transcribe has no server-side turn detection: the client commits each turn.
 *
 * Energy-based: a 100 ms block is "voiced" when it is clearly louder than the room. The room level is
 * the quietest block of the last few seconds, so it follows a noisy hall as well as a quiet one, and
 * soft speech from a distant microphone still counts (a fixed loud threshold missed it, so sentences
 * never ended). A turn is committed after `silenceToCommitMs` of quiet, or every `maxTurnMs` of speech.
 */
export interface SegmenterOptions {
  sampleRate: number
  blockMs: number
  silenceToCommitMs: number
  maxTurnMs: number
  minSpeechMs: number
  /** Absolute floor for "voiced", in RMS units of 16-bit PCM. Soft speech on a laptop mic is ~100–600. */
  minVoiceRms: number
  /** A turn starts when a block is this many times louder than the room… */
  overNoise: number
  /** …and keeps going while blocks stay this many times louder (softer words inside a sentence). */
  holdOverNoise: number
  /** How far back the room level looks. */
  noiseWindowMs: number
  /** A few voiced blocks with no more speech after this long are dropped as noise. */
  dropAfterMs: number
  /** Commit at least this often, even when speech can't be told from the room (music, a noisy hall),
   *  so captions never wait forever. */
  maxUncommittedMs: number
}

export interface Turn {
  /** Recorded-time ms, relative to the start of this segmenter (add the talk offset outside). */
  t0: number
  t1: number
}

export const DEFAULT_SEGMENTER: SegmenterOptions = {
  sampleRate: 16_000,
  blockMs: 100,
  silenceToCommitMs: 700,
  maxTurnMs: 12_000,
  minSpeechMs: 300,
  minVoiceRms: 80,
  overNoise: 3,
  holdOverNoise: 2.4,
  noiseWindowMs: 5000,
  dropAfterMs: 3000,
  maxUncommittedMs: 15_000,
}

export class SpeechSegmenter {
  private readonly blockSamples: number
  private readonly levels: number[]
  private carry = new Int16Array(0)
  private cursorMs = 0
  private inTurn = false
  private turnStart = 0
  private lastVoiceEnd = 0
  private voicedMs = 0
  /** Where the last commit cut the audio (a commit sends everything appended so far). */
  private lastCommit = 0

  constructor(private readonly opts: SegmenterOptions = DEFAULT_SEGMENTER) {
    this.blockSamples = (opts.sampleRate * opts.blockMs) / 1000
    // Start from a quiet-room guess so the first words are not taken for the room.
    this.levels = Array(Math.round(opts.noiseWindowMs / opts.blockMs)).fill(30)
  }

  /** Feed 16 kHz samples; returns turns that should be committed now. */
  push(samples: Int16Array): Turn[] {
    const all = new Int16Array(this.carry.length + samples.length)
    all.set(this.carry)
    all.set(samples, this.carry.length)
    const turns: Turn[] = []
    let i = 0
    for (; i + this.blockSamples <= all.length; i += this.blockSamples) {
      const level = rms(all, i, i + this.blockSamples)
      this.step(level, turns)
    }
    this.carry = all.slice(i)
    return turns
  }

  /** Ends the current turn (pause / end of talk). */
  flush(): Turn[] {
    const out = this.inTurn && this.voicedMs >= this.opts.minSpeechMs ? [{ t0: this.turnStart, t1: this.lastVoiceEnd }] : []
    this.inTurn = false
    return out
  }

  /**
   * Ends the turn here because the transcript says a sentence just ended (used when the room is too
   * noisy for the energy check). Returns null right after a commit, so nothing tiny is sent.
   */
  cut(minMs = 500): Turn | null {
    if (this.cursorMs - this.lastCommit < minMs) return null
    const turn = this.inTurn ? { t0: this.turnStart, t1: this.cursorMs } : { t0: this.lastCommit, t1: this.cursorMs }
    this.inTurn = false
    this.lastCommit = this.cursorMs
    return turn
  }

  /** The last 300 ms are clearly quieter than the speech of the seconds before: a real pause. */
  quietNow(): boolean {
    const recent = Math.max(...this.levels.slice(-3))
    const before = Math.max(...this.levels.slice(-30, -3))
    return recent < before * 0.5
  }

  /** The room level the segmenter is using now. */
  get noiseFloor(): number {
    return Math.min(...this.levels)
  }

  private step(level: number, turns: Turn[]): void {
    const { blockMs, silenceToCommitMs, maxTurnMs, minSpeechMs, minVoiceRms, overNoise, dropAfterMs } = this.opts
    this.levels.shift()
    this.levels.push(level)
    const floor = this.noiseFloor
    const voiced = this.inTurn
      ? level > Math.max(minVoiceRms * 0.6, floor * this.opts.holdOverNoise)
      : level > Math.max(minVoiceRms, floor * overNoise)

    const blockStart = this.cursorMs
    this.cursorMs += blockMs

    if (voiced) {
      if (!this.inTurn) {
        this.inTurn = true
        this.turnStart = blockStart
        this.voicedMs = 0
      }
      this.voicedMs += blockMs
      this.lastVoiceEnd = this.cursorMs
    }
    if (this.inTurn) {
      const quietMs = this.cursorMs - this.lastVoiceEnd
      if (!voiced && quietMs >= silenceToCommitMs && this.voicedMs >= minSpeechMs) {
        this.commit(turns, { t0: this.turnStart, t1: this.lastVoiceEnd })
        this.inTurn = false
      } else if (!voiced && quietMs >= dropAfterMs) {
        // A cough or a click: too little speech to transcribe on its own.
        this.inTurn = false
      } else if (this.cursorMs - this.turnStart >= maxTurnMs && this.voicedMs >= minSpeechMs) {
        this.commit(turns, { t0: this.turnStart, t1: this.cursorMs })
        this.turnStart = this.cursorMs
        this.voicedMs = 0
      }
    }
    // The safety net is for audio the energy check can't place (speech too soft for it, or only room
    // noise). A sentence in progress is left alone: it ends at its pause, or at maxTurnMs.
    if (!this.inTurn && this.cursorMs - this.lastCommit >= this.opts.maxUncommittedMs) {
      this.commit(turns, { t0: this.lastCommit, t1: this.cursorMs })
    }
  }

  private commit(turns: Turn[], turn: Turn): void {
    turns.push(turn)
    this.lastCommit = this.cursorMs
  }
}
