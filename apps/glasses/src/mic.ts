// Collects the glasses mic (100 ms events of 16 kHz PCM16) into 500 ms frames before sending,
// so a talk-hour is ~7,200 WebSocket messages instead of ~36,000 (Cloudflare free quota).
import { AUDIO_FRAME_BYTES } from '@attune/protocol'

export class FrameBuffer {
  private buf = new Uint8Array(AUDIO_FRAME_BYTES * 2)
  private len = 0

  constructor(private readonly onFrame: (frame: Uint8Array) => void) {}

  push(pcm: Uint8Array): void {
    if (this.len + pcm.length > this.buf.length) {
      const bigger = new Uint8Array(Math.max(this.buf.length * 2, this.len + pcm.length))
      bigger.set(this.buf.subarray(0, this.len))
      this.buf = bigger
    }
    this.buf.set(pcm, this.len)
    this.len += pcm.length
    while (this.len >= AUDIO_FRAME_BYTES) {
      this.onFrame(this.buf.slice(0, AUDIO_FRAME_BYTES))
      this.buf.copyWithin(0, AUDIO_FRAME_BYTES, this.len)
      this.len -= AUDIO_FRAME_BYTES
    }
  }

  /** Sends whatever is left (even-length), e.g. when recording pauses. */
  flush(): void {
    const even = this.len - (this.len % 2)
    if (even > 0) this.onFrame(this.buf.slice(0, even))
    this.len = 0
  }
}
