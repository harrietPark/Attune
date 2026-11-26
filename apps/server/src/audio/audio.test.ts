import { describe, expect, it } from 'vitest'
import { Resampler16to24, bytesToBase64, bytesToInt16, int16ToBytes } from './pcm'
import { SpeechSegmenter } from './segmenter'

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
    const turns = seg.push(tone(16_000 * 25, 6000))
    expect(turns.map((t) => t.t1 - t.t0)).toEqual([12_000, 12_000])
    expect(seg.flush()).toEqual([{ t0: 24_000, t1: 25_000 }])
  })

  it('works when audio arrives in 100 ms pieces', () => {
    const seg = new SpeechSegmenter()
    const stream = concat(silence(8000), tone(24_000, 6000), silence(16_000))
    const turns = []
    for (let i = 0; i < stream.length; i += 1600) turns.push(...seg.push(stream.subarray(i, i + 1600)))
    expect(turns).toEqual([{ t0: 500, t1: 2000 }])
  })
})
