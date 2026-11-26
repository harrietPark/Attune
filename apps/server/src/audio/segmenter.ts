import { rms } from './pcm'

/**
 * Decides where one spoken sentence ends, so we can ask OpenAI for its final transcript.
 * gpt-live-transcribe has no server-side turn detection: the client commits each turn.
 *
 * Energy-based: a 100 ms block is "voiced" when it is clearly louder than the running noise floor.
 * A turn is committed after `silenceToCommitMs` of quiet, or every `maxTurnMs` of continuous speech.
 */
export interface SegmenterOptions {
  sampleRate: number
  blockMs: number
  silenceToCommitMs: number
  maxTurnMs: number
  minSpeechMs: number
  /** Absolute floor for "voiced", in RMS units of 16-bit PCM. */
  minVoiceRms: number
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
  minVoiceRms: 350,
}

export class SpeechSegmenter {
  private readonly blockSamples: number
  private carry = new Int16Array(0)
  private cursorMs = 0
  private noise = 200
  private inTurn = false
  private turnStart = 0
  private lastVoiceEnd = 0
  private voicedMs = 0

  constructor(private readonly opts: SegmenterOptions = DEFAULT_SEGMENTER) {
    this.blockSamples = (opts.sampleRate * opts.blockMs) / 1000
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
    if (this.inTurn && this.voicedMs >= this.opts.minSpeechMs) {
      this.inTurn = false
      return [{ t0: this.turnStart, t1: this.lastVoiceEnd }]
    }
    this.inTurn = false
    return []
  }

  get noiseFloor(): number {
    return this.noise
  }

  private step(level: number, turns: Turn[]): void {
    const { blockMs, silenceToCommitMs, maxTurnMs, minSpeechMs, minVoiceRms } = this.opts
    const voiced = level > Math.max(minVoiceRms, this.noise * 2.5)
    if (!voiced) this.noise = this.noise * 0.95 + level * 0.05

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
    if (!this.inTurn) return

    if (!voiced && this.cursorMs - this.lastVoiceEnd >= silenceToCommitMs) {
      if (this.voicedMs >= minSpeechMs) turns.push({ t0: this.turnStart, t1: this.lastVoiceEnd })
      this.inTurn = false
    } else if (this.cursorMs - this.turnStart >= maxTurnMs) {
      turns.push({ t0: this.turnStart, t1: this.cursorMs })
      this.turnStart = this.cursorMs
      this.voicedMs = 0
    }
  }
}
