// PCM helpers for the speech-to-text path: 16 kHz from G2 → 24 kHz for OpenAI.

/** Copies little-endian PCM16 bytes into an aligned Int16Array. */
export function bytesToInt16(bytes: Uint8Array): Int16Array {
  const even = bytes.byteLength - (bytes.byteLength % 2)
  const out = new Int16Array(even / 2)
  const view = new DataView(bytes.buffer, bytes.byteOffset, even)
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true)
  return out
}

export function int16ToBytes(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2)
  const view = new DataView(out.buffer)
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i], true)
  return out
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/**
 * Streaming 16 kHz → 24 kHz resampler (linear interpolation, ratio 3:2).
 * Positions are tracked in thirds of an input sample so chunk boundaries line up exactly:
 * resampling a stream in pieces gives the same output as resampling it whole.
 */
export class Resampler16to24 {
  private last = 0
  private hasLast = false
  /** Next output position, in thirds of an input sample, relative to the current source start. */
  private posThirds = 0

  process(input: Int16Array): Int16Array {
    if (input.length === 0) return new Int16Array(0)
    const src = this.hasLast ? new Int16Array(input.length + 1) : input
    if (this.hasLast) {
      src[0] = this.last
      src.set(input, 1)
    }
    const lastIndexThirds = (src.length - 1) * 3
    const out: number[] = []
    let pos = this.posThirds
    while (pos <= lastIndexThirds) {
      const i0 = Math.floor(pos / 3)
      const frac = (pos % 3) / 3
      const a = src[i0]
      const b = src[Math.min(i0 + 1, src.length - 1)]
      out.push(Math.round(a + (b - a) * frac))
      pos += 2 // one output step = 2/3 of an input sample
    }
    this.posThirds = pos - lastIndexThirds
    this.last = src[src.length - 1]
    this.hasLast = true
    return Int16Array.from(out)
  }
}

/** Root-mean-square level of a block of samples (0 … 32768). */
export function rms(samples: Int16Array, start = 0, end = samples.length): number {
  let sum = 0
  for (let i = start; i < end; i++) sum += samples[i] * samples[i]
  const n = end - start
  return n > 0 ? Math.sqrt(sum / n) : 0
}
