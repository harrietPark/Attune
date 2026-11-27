// WebSocket to the talk's Durable Object, with reconnect and keep-alive.
import type { ClientMessage, ServerMessage } from '@attune/protocol'

export interface ConnectionEvents {
  onOpen(): void
  onClose(retryInMs: number): void
  onMessage(msg: ServerMessage): void
  /** The server refused this client for good (4001/4003): no more retries. */
  onRefused?(code: number): void
}

export class Connection {
  private ws: WebSocket | null = null
  private retry = 0
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private stopped = false
  private lastPong = Date.now()

  constructor(
    private readonly url: string,
    private readonly events: ConnectionEvents,
  ) {}

  start(): void {
    this.stopped = false
    this.open()
  }

  stop(): void {
    this.stopped = true
    this.clearPing()
    this.ws?.close(1000, 'app closed')
    this.ws = null
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  send(msg: ClientMessage): void {
    if (this.isOpen) this.ws!.send(JSON.stringify(msg))
  }

  sendBinary(data: Uint8Array): void {
    if (this.isOpen) this.ws!.send(data)
  }

  private open(): void {
    const ws = new WebSocket(this.url)
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.onopen = () => {
      this.retry = 0
      this.lastPong = Date.now()
      this.clearPing()
      // Every 15 s: a ping the server answers without waking the talk. No pong for 40 s means the socket
      // died without closing (Wi-Fi drop, phone sleep): replace it instead of waiting for TCP to notice.
      this.pingTimer = setInterval(() => {
        if (this.ws !== ws) return
        if (Date.now() - this.lastPong > 40_000) return this.replace(ws)
        this.send({ type: 'ping' })
      }, 15_000)
      this.events.onOpen()
    }
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return
      try {
        const m = JSON.parse(e.data) as ServerMessage
        if (m.type === 'pong') { this.lastPong = Date.now(); return }
        this.events.onMessage(m)
      } catch { /* ignore bad frames */ }
    }
    ws.onclose = (e) => {
      if (this.ws !== ws) return // replaced already
      this.clearPing()
      if (this.stopped) return
      if (e.code === 4001 || e.code === 4003) {
        this.stopped = true
        this.events.onRefused?.(e.code)
        return
      }
      const wait = Math.min(10_000, 1000 * 2 ** this.retry++)
      this.events.onClose(wait)
      setTimeout(() => { if (!this.stopped) this.open() }, wait)
    }
    ws.onerror = () => { /* onclose follows */ }
  }

  private replace(dead: WebSocket): void {
    this.clearPing()
    this.ws = null
    try { dead.close() } catch { /* already closed */ }
    this.events.onClose(0)
    if (!this.stopped) this.open()
  }

  private clearPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
  }
}

/** Dev: same origin through the Vite proxy. Production (.ehpk): VITE_SERVER_URL. */
export function httpBase(): string {
  const base = (import.meta.env.VITE_SERVER_URL as string | undefined)?.trim()
  return base ? base.replace(/\/$/, '') : `${location.protocol}//${location.host}`
}

export function serverUrl(talkId: string): string {
  return `${httpBase().replace(/^http/, 'ws')}/ws?talk=${encodeURIComponent(talkId)}&role=speaker`
}

// ---- pairing with Telegram and the speaker's next talk (plain HTTP) ------------------------

export interface PairStart { code: string; nonce: string; expiresAt: number; bot: string; link: string }
export type PairStatus = { state: 'waiting' | 'expired' } | { state: 'paired'; deviceToken: string }
export interface SpeakerTalk { talk: { id: string; title: string } | null; bot: string }

async function http<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T | null }> {
  const res = await fetch(`${httpBase()}${path}`, { ...init, signal: AbortSignal.timeout(8000) })
  return { status: res.status, body: (await res.json().catch(() => null)) as T | null }
}

export const pairStart = () => http<PairStart>('/pair/start', { method: 'POST' })
export const pairStatus = (nonce: string) => http<PairStatus>(`/pair/status?nonce=${encodeURIComponent(nonce)}`)
export const speakerTalk = (token: string) => http<SpeakerTalk>('/speaker/talk', { headers: { Authorization: `Bearer ${token}` } })
