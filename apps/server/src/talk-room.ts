import { DurableObject } from 'cloudflare:workers'
import {
  formatClock,
  parseClientMessage,
  type Role,
  type Sentence,
  type ServerMessage,
  type SpeakerAction,
  type TalkState,
} from '@attune/protocol'
import type { Env } from './env'
import { OpenAIRealtimeStt, type SttStatus } from './stt/openai-realtime'

interface Attachment {
  role: Role
}

const LOG_AUDIO_EVERY = 20 // frames of 500 ms → one log line every 10 s of audio

/**
 * One talk = one Durable Object. Holds every WebSocket of the talk (the speaker's glasses and
 * all attendees), the talk state, and the upstream transcription session while recording.
 * Uses the WebSocket Hibernation API so an idle talk costs nothing.
 */
export class TalkRoom extends DurableObject<Env> {
  private talk!: TalkState
  private stt: OpenAIRealtimeStt | null = null
  private sttStatus: SttStatus = 'off'
  private readonly sentences: Sentence[] = []
  private audioFrames = 0

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    void ctx.blockConcurrencyWhile(async () => {
      this.talk = (await ctx.storage.get<TalkState>('talk')) ?? {
        id: '',
        title: 'Demo talk',
        status: 'ready',
        startedAt: null,
        elapsedBeforeMs: 0,
        liveSince: null,
        people: 0,
      }
      // After a restart nothing is recording anymore.
      if (this.talk.status === 'live') this.stopClock('paused')
    })
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const role: Role = url.searchParams.get('role') === 'speaker' ? 'speaker' : 'attendee'
    if (!this.talk.id) {
      this.talk.id = url.searchParams.get('talk') ?? 'demo'
      await this.save()
    }
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    this.ctx.acceptWebSocket(server, [role])
    server.serializeAttachment({ role } satisfies Attachment)
    this.log(`${role} connected`)
    await this.refreshPeople()
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const { role } = ws.deserializeAttachment() as Attachment
    if (typeof message !== 'string') {
      if (role === 'speaker') this.onAudio(new Uint8Array(message))
      return
    }
    const msg = parseClientMessage(message)
    if (!msg) return this.send(ws, { type: 'error', message: 'Bad message' })
    switch (msg.type) {
      case 'ping':
        return this.send(ws, { type: 'pong' })
      case 'hello':
        this.send(ws, { type: 'talk', talk: this.talk })
        if (role === 'speaker') this.send(ws, { type: 'stt', state: this.sttStatus })
        else for (const s of this.sentences.slice(-20)) this.send(ws, { type: 'caption', sentence: s })
        return
      case 'action':
        if (role !== 'speaker') return this.send(ws, { type: 'error', message: 'Only the speaker can do that' })
        return this.onAction(msg.action)
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try { ws.close(code, reason) } catch { /* already closed */ }
    await this.refreshPeople(ws)
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.refreshPeople(ws)
  }

  // ---- speaker actions -------------------------------------------------------

  private async onAction(action: SpeakerAction): Promise<void> {
    const now = Date.now()
    const { status } = this.talk
    if (action === 'start_talk' && status === 'ready') {
      this.talk.startedAt = now
      this.talk.status = 'live'
      this.talk.liveSince = now
      this.startStt()
    } else if (action === 'resume' && status === 'paused') {
      this.talk.status = 'live'
      this.talk.liveSince = now
      this.startStt()
    } else if (action === 'pause' && status === 'live') {
      this.stopClock('paused')
      this.stopStt()
    } else if (action === 'end_talk' && (status === 'live' || status === 'paused')) {
      this.stopClock('ended')
      this.stopStt()
    } else if (action === 'reset_talk' && this.env.DEV_RESET === '1') {
      this.stopStt()
      Object.assign(this.talk, { status: 'ready', startedAt: null, elapsedBeforeMs: 0, liveSince: null })
      this.sentences.length = 0
    } else {
      return this.log(`ignored ${action} while ${status}`)
    }
    this.log(`${action} → ${this.talk.status} at ${formatClock(this.recordedMs())}`)
    await this.save()
    this.broadcast({ type: 'talk', talk: this.talk })
  }

  private stopClock(next: 'paused' | 'ended'): void {
    if (this.talk.liveSince) this.talk.elapsedBeforeMs += Date.now() - this.talk.liveSince
    this.talk.liveSince = null
    this.talk.status = next
  }

  private recordedMs(): number {
    const live = this.talk.status === 'live' && this.talk.liveSince ? Date.now() - this.talk.liveSince : 0
    return this.talk.elapsedBeforeMs + live
  }

  // ---- audio and transcription ----------------------------------------------

  private startStt(): void {
    if (!this.env.OPENAI_API_KEY) {
      this.setSttStatus('no_key', 'Add OPENAI_API_KEY to apps/server/.dev.vars (see docs/KEYS.md)')
      return
    }
    const stt = new OpenAIRealtimeStt(
      {
        apiKey: this.env.OPENAI_API_KEY,
        model: this.env.STT_MODEL,
        delay: this.env.STT_DELAY,
        language: this.env.STT_LANGUAGE,
        offsetMs: this.talk.elapsedBeforeMs,
        log: (m) => this.log(m),
      },
      {
        onStatus: (s, d) => this.setSttStatus(s, d),
        onPartial: (itemId, text) => this.broadcast({ type: 'caption_partial', itemId, text }, 'attendee'),
        onSentence: (s) => {
          this.sentences.push(s)
          if (this.sentences.length > 400) this.sentences.shift()
          this.log(`[caption ${formatClock(s.t0)}–${formatClock(s.t1)}] ${s.text}`)
          this.broadcast({ type: 'caption', sentence: s })
        },
      },
    )
    this.stt = stt
    void stt.connect()
  }

  private stopStt(): void {
    this.stt?.close()
    this.stt = null
  }

  private onAudio(bytes: Uint8Array): void {
    if (this.talk.status !== 'live') return
    this.audioFrames++
    if (this.audioFrames % LOG_AUDIO_EVERY === 1) {
      this.log(`[audio] frame ${this.audioFrames} · ${bytes.byteLength} bytes · transcription ${this.sttStatus}`)
    }
    this.stt?.push(bytes)
  }

  private setSttStatus(status: SttStatus, detail?: string): void {
    this.sttStatus = status
    if (detail) this.log(`[stt] ${status}: ${detail}`)
    this.broadcast({ type: 'stt', state: status, detail }, 'speaker')
  }

  // ---- plumbing ----------------------------------------------------------------

  private async refreshPeople(closing?: WebSocket): Promise<void> {
    const people = this.ctx
      .getWebSockets('attendee')
      .filter((ws) => ws !== closing && ws.readyState === WebSocket.OPEN).length
    if (people === this.talk.people) return
    this.talk.people = people
    await this.save()
    this.broadcast({ type: 'talk', talk: this.talk })
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    try { ws.send(JSON.stringify(msg)) } catch { /* socket closing */ }
  }

  private broadcast(msg: ServerMessage, role?: Role): void {
    const data = JSON.stringify(msg)
    for (const ws of this.ctx.getWebSockets(role)) {
      try { ws.send(data) } catch { /* socket closing */ }
    }
  }

  private async save(): Promise<void> {
    await this.ctx.storage.put('talk', this.talk)
  }

  private log(msg: string): void {
    console.log(`[talk ${this.talk?.id || '?'}] ${msg}`)
  }
}
