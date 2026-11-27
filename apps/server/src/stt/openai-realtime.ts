import type { Sentence } from '@attune/protocol'
import { Resampler16to24, bytesToBase64, bytesToInt16, int16ToBytes } from '../audio/pcm'
import { SpeechSegmenter, type Turn } from '../audio/segmenter'

// OpenAI Realtime transcription over a WebSocket opened from the Durable Object.
// Docs: https://developers.openai.com/api/docs/guides/realtime-transcription
// - connect to /v1/realtime?intent=transcription with the API key in the Authorization header
// - session.update { type: "transcription", audio.input.format = 24 kHz PCM, turn_detection = null }
// - input_audio_buffer.append (base64 PCM16) … input_audio_buffer.commit at the end of each turn
// - conversation.item.input_audio_transcription.delta / .completed carry the text

export type SttStatus = 'off' | 'connecting' | 'on' | 'no_key' | 'error'

export interface SttOptions {
  apiKey: string
  model: string
  delay: string
  language: string
  /** Recorded-time ms already elapsed when this session starts (talk resumes after pauses). */
  offsetMs: number
  /** Hints for the model: what the recording is, and literal terms it may hear (e.g. the talk title). */
  prompt?: string
  keywords?: string[]
  log: (msg: string) => void
}

export interface SttCallbacks {
  onStatus(status: SttStatus, detail?: string): void
  onPartial(itemId: string, text: string): void
  onSentence(sentence: Sentence): void
}

const OPENAI_REALTIME_URL = 'https://api.openai.com/v1/realtime?intent=transcription'

/** The live transcript ends a sentence, and nothing new has come for this long: commit there. */
export const SENTENCE_QUIET_MS = 700
export const endsSentence = (text: string): boolean => /[.?!…]["'”’)]*\s*$/.test(text)

export class OpenAIRealtimeStt {
  private ws: WebSocket | null = null
  private closing = false
  private readonly resampler = new Resampler16to24()
  private readonly segmenter = new SpeechSegmenter()
  private readonly beforeOpen: string[] = []
  private readonly committedTurns: Turn[] = []
  private readonly turnByItem = new Map<string, Turn>()
  private readonly partialByItem = new Map<string, string>()
  /** Items OpenAI has confirmed as committed; their late deltas are not "live" any more. */
  private readonly committedIds = new Set<string>()
  /** Transcript of the audio sent since the last commit, and when it last grew. */
  private live = { text: '', at: 0 }
  /** Items that already had text when we last committed: their late deltas belong to that commit. */
  private readonly beforeCommit = new Set<string>()

  constructor(
    private readonly opts: SttOptions,
    private readonly cb: SttCallbacks,
  ) {}

  async connect(): Promise<void> {
    this.cb.onStatus('connecting')
    let res: Response
    try {
      res = await fetch(OPENAI_REALTIME_URL, {
        headers: { Upgrade: 'websocket', Authorization: `Bearer ${this.opts.apiKey}` },
      })
    } catch (err) {
      return this.fail(`Could not reach OpenAI: ${String(err)}`)
    }
    const ws = res.webSocket
    if (!ws) {
      const body = await res.text().catch(() => '')
      return this.fail(`OpenAI refused the connection (HTTP ${res.status}). ${body.slice(0, 300)}`)
    }
    ws.accept()
    ws.addEventListener('message', (e) => this.onEvent(typeof e.data === 'string' ? e.data : ''))
    ws.addEventListener('close', (e) => {
      this.ws = null
      if (!this.closing) this.cb.onStatus('error', `OpenAI closed the connection (${e.code} ${e.reason})`)
      else this.cb.onStatus('off')
    })
    ws.addEventListener('error', () => this.cb.onStatus('error', 'OpenAI WebSocket error'))
    this.ws = ws
    this.sendJson({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24_000 },
            transcription: {
              model: this.opts.model,
              delay: this.opts.delay,
              languages: [this.opts.language],
              ...(this.opts.prompt ? { prompt: this.opts.prompt } : {}),
              ...(this.opts.keywords?.length ? { keywords: this.opts.keywords } : {}),
            },
            turn_detection: null,
          },
        },
      },
    })
    for (const m of this.beforeOpen.splice(0)) ws.send(m)
    this.cb.onStatus('on')
    this.opts.log(`[stt] connected · model ${this.opts.model} · delay ${this.opts.delay}`)
  }

  /** 16 kHz PCM16 bytes from the glasses. */
  push(bytes: Uint8Array): void {
    const samples = bytesToInt16(bytes)
    const turns = this.segmenter.push(samples)
    const up = this.resampler.process(samples)
    this.sendJson({ type: 'input_audio_buffer.append', audio: bytesToBase64(int16ToBytes(up)) })
    for (const t of turns) this.commit(t)
    // In a noisy room the energy check may never hear a pause; the transcript itself still shows
    // where a sentence ended.
    if (!turns.length && endsSentence(this.live.text) && Date.now() - this.live.at >= SENTENCE_QUIET_MS && this.segmenter.quietNow()) {
      const t = this.segmenter.cut()
      if (t) this.commit(t)
    }
  }

  /** Commits any open turn and closes the upstream socket. */
  close(): void {
    for (const t of this.segmenter.flush()) this.commit(t)
    this.closing = true
    // Give OpenAI a moment to send the final transcript before closing.
    setTimeout(() => {
      try { this.ws?.close(1000, 'talk paused or ended') } catch { /* already closed */ }
    }, 4000)
  }

  private commit(turn: Turn): void {
    this.committedTurns.push({ t0: turn.t0 + this.opts.offsetMs, t1: turn.t1 + this.opts.offsetMs })
    this.sendJson({ type: 'input_audio_buffer.commit' })
    this.live = { text: '', at: 0 }
    for (const id of this.partialByItem.keys()) this.beforeCommit.add(id)
  }

  private sendJson(obj: unknown): void {
    const msg = JSON.stringify(obj)
    if (this.ws) this.ws.send(msg)
    else if (!this.closing) this.beforeOpen.push(msg)
  }

  private onEvent(raw: string): void {
    let ev: { type?: string; item_id?: string; delta?: string; transcript?: string; error?: { message?: string } }
    try { ev = JSON.parse(raw) } catch { return }
    switch (ev.type) {
      case 'input_audio_buffer.committed': {
        const turn = this.committedTurns.shift()
        if (ev.item_id && turn) this.turnByItem.set(ev.item_id, turn)
        if (ev.item_id) this.committedIds.add(ev.item_id)
        break
      }
      case 'conversation.item.input_audio_transcription.delta': {
        if (!ev.item_id || !ev.delta) break
        const text = (this.partialByItem.get(ev.item_id) ?? '') + ev.delta
        this.partialByItem.set(ev.item_id, text)
        if (!this.committedIds.has(ev.item_id) && !this.beforeCommit.has(ev.item_id)) this.live = { text, at: Date.now() }
        this.cb.onPartial(ev.item_id, text)
        break
      }
      case 'conversation.item.input_audio_transcription.completed': {
        if (!ev.item_id) break
        const text = (ev.transcript ?? '').trim()
        const turn = this.turnByItem.get(ev.item_id) ?? { t0: 0, t1: 0 }
        this.turnByItem.delete(ev.item_id)
        this.partialByItem.delete(ev.item_id)
        this.committedIds.delete(ev.item_id)
        this.beforeCommit.delete(ev.item_id)
        if (text) this.cb.onSentence({ id: ev.item_id, t0: turn.t0, t1: turn.t1, text })
        break
      }
      case 'conversation.item.input_audio_transcription.failed':
        this.opts.log(`[stt] transcription failed for ${ev.item_id}: ${raw.slice(0, 300)}`)
        break
      case 'error':
        this.opts.log(`[stt] OpenAI error: ${ev.error?.message ?? raw.slice(0, 300)}`)
        this.cb.onStatus('error', ev.error?.message)
        break
      case 'session.created':
      case 'session.updated':
        this.opts.log(`[stt] ${ev.type}`)
        break
    }
  }

  private fail(detail: string): void {
    this.opts.log(`[stt] ${detail}`)
    this.cb.onStatus('error', detail)
  }
}
