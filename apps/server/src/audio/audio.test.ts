import { describe, expect, it } from 'vitest'
import { Resampler16to24, bytesToBase64, bytesToInt16, int16ToBytes } from './pcm'
import { SpeechSegmenter } from './segmenter'
import { endsSentence } from '../stt/openai-realtime'

const tone = (n: number, amp: number, hz = 220, rate = 16_000) =>
  Int16Array.from({ length: n }, (_, i) => Math.round(amp * Math.sin((2 * Math.PI * hz * i) / rate)))
const silence = (n: number) => new Int16Array(n)
const concat = (...parts: Int16Array[]) => {
  const out = new Int16Array(parts.reduce((s, p) => s + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

describe('PCM helpers', () => {
  it('round-trips little-endian bytes', () => {
    const s = Int16Array.from([0, 1, -1, 32767, -32768, 1234])
    expect(Array.from(bytesToInt16(int16ToBytes(s)))).toEqual(Array.from(s))
  })

  it('encodes base64 like btoa', () => {
    expect(bytesToBase64(new Uint8Array([104, 105]))).toBe('aGk=')
  })
})

describe('Resampler16to24', () => {
  it('makes 1.5x as many samples', () => {
    const out = new Resampler16to24().process(tone(1600, 8000))
    expect(Math.abs(out.length - 2400)).toBeLessThanOrEqual(1)
  })

  it('keeps a constant signal constant', () => {
    const out = new Resampler16to24().process(new Int16Array(300).fill(5000))
    expect(out.every((v) => v === 5000)).toBe(true)
  })

  it('gives the same output in chunks as in one piece', () => {
    const input = tone(4801, 12000, 440)
    const whole = new Resampler16to24().process(input)
    const r = new Resampler16to24()
    const parts = concat(r.process(input.subarray(0, 1600)), r.process(input.subarray(1600, 3207)), r.process(input.subarray(3207)))
    expect(Array.from(parts)).toEqual(Array.from(whole))
  })
})

describe('SpeechSegmenter', () => {
  it('commits one turn after speech followed by silence', () => {
    const seg = new SpeechSegmenter()
    const turns = seg.push(concat(silence(16_000), tone(32_000, 6000), silence(16_000)))
    expect(turns).toHaveLength(1)
    expect(turns[0].t0).toBe(1000)
    expect(turns[0].t1).toBe(3000)
  })

  it('ignores short clicks', () => {
    const seg = new SpeechSegmenter()
    expect(seg.push(concat(silence(8000), tone(1600, 9000), silence(16_000)))).toHaveLength(0)
  })

  it('splits long continuous speech every 12 s', () => {
    const seg = new SpeechSegmenter()
    // Speech has short gaps between words; 1.8 s of voice, 0.2 s gap, for 25 s.
    const parts: Int16Array[] = []
    for (let i = 0; i < 12; i++) parts.push(tone(28_800, 6000), silence(3200))
    parts.push(tone(16_000, 6000))
    const turns = seg.push(concat(...parts))
    expect(turns.map((t) => t.t1 - t.t0)).toEqual([12_000, 12_000])
    expect(seg.flush()).toEqual([{ t0: 24_000, t1: 25_000 }])
  })

  it('hears soft speech from a distant microphone in a quiet room', () => {
    // Measured in the simulator: laptop mic, room ~25 RMS, speech ~100–600 RMS.
    const room = (n: number) => tone(n, 35, 3000)
    const seg = new SpeechSegmenter()
    const turns = seg.push(concat(room(16_000), tone(32_000, 300), room(16_000), tone(24_000, 220), room(16_000)))
    expect(turns).toEqual([{ t0: 1000, t1: 3000 }, { t0: 4000, t1: 5500 }])
  })

  it('follows a noisy room instead of taking the noise for speech', () => {
    const room = (n: number) => tone(n, 300, 3000) // ~210 RMS: a hall with chatter and air conditioning
    const seg = new SpeechSegmenter()
    const turns = seg.push(concat(room(16_000 * 6), tone(32_000, 3000), room(16_000 * 2)))
    // The first seconds may count as one turn of noise (OpenAI returns no text for it); then the room is learned.
    expect(turns.length).toBeLessThanOrEqual(2)
    expect(turns.at(-1)).toEqual({ t0: 6000, t1: 8000 })
  })

  it('never holds text back: commits at least every 15 s even when it cannot tell speech from the room', () => {
    const seg = new SpeechSegmenter()
    const turns = seg.push(tone(16_000 * 32, 60)) // below the speech floor the whole time
    expect(turns).toEqual([{ t0: 0, t1: 15_000 }, { t0: 15_000, t1: 30_000 }])
  })

  it('cuts where the transcript says a sentence ended, but never twice in a row', () => {
    const seg = new SpeechSegmenter()
    seg.push(tone(16_000 * 3, 60)) // speech too soft to tell from the room
    expect(seg.cut()).toEqual({ t0: 0, t1: 3000 })
    expect(seg.cut()).toBeNull()
    seg.push(tone(16_000 * 2, 60))
    expect(seg.cut()).toEqual({ t0: 3000, t1: 5000 })
    expect(endsSentence('billed on the peak seat count of the cycle.')).toBe(true)
    expect(endsSentence('Which do you prefer, per seat or per team?”')).toBe(true)
    expect(endsSentence('billed on the peak seat')).toBe(false)
  })

  it('only calls it a pause when the sound actually dropped', () => {
    const room = (n: number) => tone(n, 35, 3000)
    const seg = new SpeechSegmenter()
    seg.push(concat(room(8000), tone(32_000, 300)))
    expect(seg.quietNow()).toBe(false) // still talking
    seg.push(room(6400))
    expect(seg.quietNow()).toBe(true) // 400 ms of room after speech
  })

  it('never cuts a sentence in progress, even after a long silence', () => {
    const seg = new SpeechSegmenter()
    // 14 s of silence, then a 4 s sentence that crosses the 15 s mark, then a pause
    const turns = seg.push(concat(silence(16_000 * 14), tone(16_000 * 4, 6000), silence(16_000)))
    expect(turns).toEqual([{ t0: 14_000, t1: 18_000 }])
  })

  it('joins soft fragments instead of dropping them', () => {
    const room = (n: number) => tone(n, 35, 3000)
    const seg = new SpeechSegmenter()
    // 200 ms, a 1 s pause, 200 ms: each too short alone, a sentence together.
    const turns = seg.push(concat(room(8000), tone(3200, 400), room(16_000), tone(3200, 400), room(16_000)))
    expect(turns).toEqual([{ t0: 500, t1: 1900 }])
  })

  it('works when audio arrives in 100 ms pieces', () => {
    const seg = new SpeechSegmenter()
    const stream = concat(silence(8000), tone(24_000, 6000), silence(16_000))
    const turns = []
    for (let i = 0; i < stream.length; i += 1600) turns.push(...seg.push(stream.subarray(i, i + 1600)))
    expect(turns).toEqual([{ t0: 500, t1: 2000 }])
  })
})
