import { DurableObject } from 'cloudflare:workers'
import {
  LENS_BATCH_MS,
  LENS_JITTER_MS,
  formatClock,
  parseClientMessage,
  type ClientMessage,
  type Role,
  type Sentence,
  type ServerMessage,
  type SpeakerAction,
  type TalkState,
} from '@attune/protocol'
import { topicLabel, type AiConfig } from './ai/openai'
import { DEFAULT_CONFIG, UnderstandingEngine, type EngineState } from './engine/understanding'
import type { Env } from './env'
import { OpenAIRealtimeStt, type SttStatus } from './stt/openai-realtime'
import { GUEST_ID, attendeeKey, verifyInitData } from './telegram/init-data'

interface Attachment {
  role: Role
  /** Anonymous per-talk key, set once an attendee's hello is verified. */
  key?: string
  guest?: boolean
}

const LOG_AUDIO_EVERY = 20 // frames of 500 ms → one log line every 10 s of audio
const MIN_TAP_GAP_MS = 1500
/** A new signal waits this long for its AI topic so the card does not change under the speaker's eyes. */
const TOPIC_WAIT_MS = 4000
const CAPTIONS_ON_JOIN = 20

/**
 * One talk = one Durable Object. Holds every WebSocket of the talk (the speaker's glasses and
 * all attendees), the talk state, the understanding engine and, while recording, the upstream
 * transcription session. Uses the WebSocket Hibernation API, so state that must survive an idle
 * period is saved to storage (talk on every change, engine at each batch tick).
 */
export class TalkRoom extends DurableObject<Env> {
  private talk!: TalkState
  private engine!: UnderstandingEngine
  private stt: OpenAIRealtimeStt | null = null
  private sttStatus: SttStatus = 'off'
  private audioFrames = 0
  /** Audio timeline of the current transcription session: talk ms at its start + bytes received. */
  private audioBaseMs = 0
  private audioBytes = 0
  private engineDirty = false
  private trayJson = ''
  private readonly mineJson = new Map<string, string>()
  private readonly lastTap = new Map<string, number>()
  /** Signals waiting for their topic label: span id → give up at (epoch ms). */
  private readonly awaitingTopic = new Map<string, number>()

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
      this.engine = new UnderstandingEngine(DEFAULT_CONFIG, await ctx.storage.get<EngineState>('engine'))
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
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment
    if (typeof message !== 'string') {
      if (att.role === 'speaker') this.onAudio(new Uint8Array(message))
      return
    }
    const msg = parseClientMessage(message)
    if (!msg) return this.send(ws, { type: 'error', message: 'Bad message' })
    if (msg.type === 'ping') return this.send(ws, { type: 'pong' })
    if (msg.type === 'hello') return att.role === 'speaker' ? this.helloSpeaker(ws) : this.helloAttendee(ws, msg)
    if (att.role === 'speaker') return this.onSpeaker(msg)
    if (!att.key) return this.send(ws, { type: 'error', message: 'Say hello first' })
    return this.onAttendee(ws, att.key, msg)
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try { ws.close(code, reason) } catch { /* already closed */ }
    await this.refreshPeople(ws)
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.refreshPeople(ws)
  }

  /** Batch tick: link late taps, retire quiet spans, send the lens its tray, save the engine. */
  async alarm(): Promise<void> {
    const now = Date.now()
    if (this.engine.tick(now)) this.engineDirty = true
    this.evaluate(now)
    this.pushTray()
    this.pushMine()
    if (this.engineDirty) {
      this.engineDirty = false
      await this.ctx.storage.put('engine', this.engine.toJSON())
    }
    if (this.engine.hasOpenWork()) await this.scheduleTick()
  }

  // ---- hello -------------------------------------------------------------------

  private helloSpeaker(ws: WebSocket): void {
    this.send(ws, { type: 'talk', talk: this.talk })
    this.send(ws, { type: 'stt', state: this.sttStatus })
    this.send(ws, { type: 'tray', items: this.engine.tray(this.people()) })
    const check = this.engine.openCheck()
    this.send(ws, { type: 'check', check: check ? this.engine.checkState(check) : null })
  }

  private async helloAttendee(ws: WebSocket, msg: Extract<ClientMessage, { type: 'hello' }>): Promise<void> {
    const who = await this.identify(msg)
    if (!who) {
      this.send(ws, { type: 'error', message: 'Open Attune from Telegram to join this talk.' })
      ws.close(4001, 'unauthorized')
      return
    }
    ws.serializeAttachment({ role: 'attendee', key: who.key, guest: who.guest } satisfies Attachment)
    this.send(ws, { type: 'welcome', anonymous: true, guest: who.guest })
    this.send(ws, { type: 'talk', talk: this.talk })
    for (const s of this.engine.sentences.slice(-CAPTIONS_ON_JOIN)) this.send(ws, { type: 'caption', sentence: s })
    this.send(ws, { type: 'me', marks: this.engine.myMarks(who.key) })
    const check = this.engine.openCheck()
    if (check?.asked.includes(who.key) && !check.answers[who.key]) this.send(ws, this.askClarity(check.spanId, check.id))
    this.log(`attendee joined (${who.guest ? 'guest' : 'telegram'} ${who.key.slice(0, 4)}…)`)
    await this.refreshPeople()
  }

  private async identify(msg: Extract<ClientMessage, { type: 'hello' }>): Promise<{ key: string; guest: boolean } | null> {
    const secret = this.env.PAIRING_SECRET || 'attune-local'
    if (msg.initData && this.env.TELEGRAM_BOT_TOKEN) {
      const user = await verifyInitData(msg.initData, this.env.TELEGRAM_BOT_TOKEN)
      if (user) return { key: await attendeeKey(this.talk.id, user.id, secret), guest: false }
      this.log('attendee initData rejected')
    }
    if (this.env.ALLOW_GUESTS === '1' && msg.guestId && GUEST_ID.test(msg.guestId)) {
      return { key: `g${(await attendeeKey(this.talk.id, `guest:${msg.guestId}`, secret)).slice(1)}`, guest: true }
    }
    return null
  }

  // ---- speaker -----------------------------------------------------------------

  private async onSpeaker(msg: ClientMessage): Promise<void> {
    const now = Date.now()
    switch (msg.type) {
      case 'action':
        return this.onAction(msg.action)
      case 'open_item':
        this.engine.openItem(msg.id, this.recordedMs())
        this.engineDirty = true
        return
      case 'send_check': {
        const check = this.engine.startCheck(msg.spanId, this.recordedMs(), now)
        if (!check) return this.broadcast({ type: 'error', message: 'That signal is gone' }, 'speaker')
        this.engineDirty = true
        const ask = this.askClarity(check.spanId, check.id)
        this.sendToAttendees(ask, (key) => check.asked.includes(key))
        this.log(`[check] asked ${check.asked.length} about "${this.engine.topicOf(check.spanId)}"`)
        this.pushCheck()
        this.pushTray(true)
        await this.scheduleTick()
        return
      }
      case 'close_check': {
        const check = this.engine.closeCheck(now)
        if (!check) return
        this.engineDirty = true
        const st = this.engine.checkState(check)
        this.log(`[check] done: clearer ${st.clearer}, still lost ${st.stillLost}, no answer ${st.asked - st.clearer - st.stillLost}`)
        this.broadcast({ type: 'check', check: st }, 'speaker')
        this.sendToAttendees({ type: 'clarity_closed', checkId: check.id }, (key) => check.asked.includes(key))
        this.pushTray(true)
        await this.scheduleTick()
        return
      }
      default:
        return
    }
  }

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
      this.engine.reset()
      this.engineDirty = true
      this.mineJson.clear()
      this.pushTray(true)
      this.broadcast({ type: 'check', check: null }, 'speaker')
      for (const ws of this.attendeeSockets()) this.send(ws.ws, { type: 'me', marks: [] })
    } else {
      return this.log(`ignored ${action} while ${status}`)
    }
    this.log(`${action} → ${this.talk.status} at ${formatClock(this.recordedMs())}`)
    await this.save()
    this.broadcast({ type: 'talk', talk: this.talk })
    if (this.engineDirty) await this.scheduleTick()
  }

  // ---- attendee ----------------------------------------------------------------

  private async onAttendee(ws: WebSocket, key: string, msg: ClientMessage): Promise<void> {
    const now = Date.now()
    switch (msg.type) {
      case 'lost': {
        if (this.talk.status !== 'live' && this.talk.status !== 'paused') {
          return this.send(ws, { type: 'error', message: this.talk.status === 'ready' ? 'The talk hasn’t started yet.' : 'The talk has ended.' })
        }
        if (now - (this.lastTap.get(key) ?? 0) < MIN_TAP_GAP_MS) return
        this.lastTap.set(key, now)
        const m = this.engine.mark(key, this.tapTime(), now, msg.sentenceId)
        if (!m) return this.send(ws, { type: 'error', message: 'That caption is no longer available.' })
        this.log(`[lost] ${key.slice(0, 4)}… at ${formatClock(m.t)}${msg.sentenceId ? ' on a caption line' : ''}${m.spanId ? ` → ${m.spanId}` : ' (waiting for captions)'}`)
        return this.afterTap(key, now)
      }
      case 'undo_lost':
        if (this.engine.undo(key)) {
          this.log(`[lost] ${key.slice(0, 4)}… took it back`)
          await this.afterTap(key, now)
        }
        return
      case 'clarity': {
        if (!this.engine.answer(msg.checkId, key, msg.answer)) return
        this.engineDirty = true
        this.pushCheck()
        return
      }
      default:
        return
    }
  }

  private async afterTap(key: string, now: number): Promise<void> {
    this.engineDirty = true
    this.evaluate(now)
    this.pushMine(key)
    await this.scheduleTick()
  }

  private askClarity(spanId: string, checkId: string): ServerMessage {
    return { type: 'ask_clarity', checkId, topic: this.engine.topicOf(spanId), quote: this.engine.quoteOf(spanId)?.text ?? '' }
  }

  // ---- engine plumbing -----------------------------------------------------------

  /** New signals get an AI topic label in the background. */
  private evaluate(now: number): void {
    for (const spanId of this.engine.evaluate(this.people(), now)) {
      this.engineDirty = true
      const span = this.engine.span(spanId)
      this.log(`[signal] ${spanId}: ${this.engine.markersOf(spanId).length} people at "${this.engine.quoteOf(spanId)?.text ?? ''}"`)
      const quote = this.engine.quoteOf(spanId)
      const before = (span?.sentenceIds ?? []).map((id) => this.engine.sentence(id)).filter((sn) => sn && quote && sn.t0 < quote.t0).map((sn) => sn!.text)
      if (!this.env.OPENAI_API_KEY) continue
      this.awaitingTopic.set(spanId, now + TOPIC_WAIT_MS)
      this.ctx.waitUntil(
        topicLabel(this.ai(), quote?.text ?? '', before).then((topic) => {
          this.awaitingTopic.delete(spanId)
          if (!topic) return
          this.engine.setTopic(spanId, topic)
          this.engineDirty = true
          this.log(`[signal] ${spanId} topic: ${topic}`)
        }),
      )
    }
  }

  private async scheduleTick(): Promise<void> {
    const at = await this.ctx.storage.getAlarm()
    if (at !== null && at > Date.now()) return
    await this.ctx.storage.setAlarm(Date.now() + LENS_BATCH_MS + Math.floor(Math.random() * LENS_JITTER_MS))
  }

  /** Sends the tray to the lens when it changed. `force` skips the batch for the speaker's own actions. */
  private pushTray(force = false): void {
    const now = Date.now()
    const items = this.engine.tray(this.people()).filter((it) => !((this.awaitingTopic.get(it.id) ?? 0) > now))
    const json = JSON.stringify(items)
    if (json === this.trayJson && !force) return
    this.trayJson = json
    this.broadcast({ type: 'tray', items }, 'speaker')
  }

  private pushCheck(): void {
    const check = this.engine.openCheck()
    this.broadcast({ type: 'check', check: check ? this.engine.checkState(check) : null }, 'speaker')
  }

  /** Each attendee's own marks ("Sent · 7 others too"), only to that person and only when changed. */
  private pushMine(onlyKey?: string): void {
    const keys = onlyKey ? [onlyKey] : this.engine.keysWithMarks()
    for (const key of keys) {
      const marks = this.engine.myMarks(key)
      const json = JSON.stringify(marks)
      if (this.mineJson.get(key) === json) continue
      this.mineJson.set(key, json)
      this.sendToAttendees({ type: 'me', marks }, (k) => k === key)
    }
  }

  private ai(): AiConfig {
    return { apiKey: this.env.OPENAI_API_KEY, model: this.env.AI_MODEL, log: (m) => this.log(m) }
  }

  // ---- talk clock ----------------------------------------------------------------

  private stopClock(next: 'paused' | 'ended'): void {
    if (this.talk.liveSince) this.talk.elapsedBeforeMs += Date.now() - this.talk.liveSince
    this.talk.liveSince = null
    this.talk.status = next
  }

  /**
   * Where in the talk a tap lands. While audio streams, this is the audio timeline the sentence
   * timestamps use (the glasses start sending a moment after the clock starts); otherwise the clock.
   */
  private tapTime(): number {
    if (this.stt && this.audioBytes > 0) return this.audioBaseMs + Math.round(this.audioBytes / 32)
    return this.recordedMs()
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
        onPartial: (itemId, text) => this.sendToAttendees({ type: 'caption_partial', itemId, text }),
        onSentence: (s) => this.onSentence(s),
      },
    )
    this.stt = stt
    this.audioBaseMs = this.talk.elapsedBeforeMs
    this.audioBytes = 0
    void stt.connect()
  }

  private onSentence(s: Sentence): void {
    const now = Date.now()
    this.log(`[caption ${formatClock(s.t0)}–${formatClock(s.t1)}] ${s.text}`)
    this.sendToAttendees({ type: 'caption', sentence: s })
    if (this.engine.addSentence(s, now)) this.evaluate(now)
    this.engineDirty = true
    void this.scheduleTick()
  }

  private stopStt(): void {
    this.stt?.close()
    this.stt = null
  }

  private onAudio(bytes: Uint8Array): void {
    if (this.talk.status !== 'live') return
    this.audioFrames++
    this.audioBytes += bytes.byteLength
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

  // ---- sockets -------------------------------------------------------------------

  private attendeeSockets(closing?: WebSocket): { ws: WebSocket; key: string }[] {
    const out: { ws: WebSocket; key: string }[] = []
    for (const ws of this.ctx.getWebSockets('attendee')) {
      if (ws === closing || ws.readyState !== WebSocket.OPEN) continue
      const att = ws.deserializeAttachment() as Attachment | null
      if (att?.key) out.push({ ws, key: att.key })
    }
    return out
  }

  /** People in the room: verified attendees, one per person however many devices they use. */
  private people(closing?: WebSocket): number {
    return new Set(this.attendeeSockets(closing).map((a) => a.key)).size
  }

  private async refreshPeople(closing?: WebSocket): Promise<void> {
    const people = this.people(closing)
    if (people === this.talk.people) return
    this.talk.people = people
    await this.save()
    this.broadcast({ type: 'talk', talk: this.talk })
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    try { ws.send(JSON.stringify(msg)) } catch { /* socket closing */ }
  }

  /** To the speaker (`role` = speaker) or to everyone. Attendee-only messages use sendToAttendees. */
  private broadcast(msg: ServerMessage, role?: Role): void {
    const data = JSON.stringify(msg)
    const sockets = role === 'speaker' ? this.ctx.getWebSockets('speaker') : [
      ...this.ctx.getWebSockets('speaker'),
      ...this.attendeeSockets().map((a) => a.ws),
    ]
    for (const ws of sockets) {
      try { ws.send(data) } catch { /* socket closing */ }
    }
  }

  /** To verified attendees, optionally only the keys that pass `which`. */
  private sendToAttendees(msg: ServerMessage, which?: (key: string) => boolean): void {
    const data = JSON.stringify(msg)
    for (const { ws, key } of this.attendeeSockets()) {
      if (which && !which(key)) continue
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
