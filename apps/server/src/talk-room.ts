import { DurableObject } from 'cloudflare:workers'
import {
  LENS_BATCH_MS,
  LENS_JITTER_MS,
  LIKE_WINDOW_MS,
  formatClock,
  parseClientMessage,
  type ClientMessage,
  type Role,
  type Sentence,
  type ServerMessage,
  type SpeakerAction,
  type Notes,
  type Recap,
  type TalkState,
  type TrayItem,
} from '@attune/protocol'
import { catchUp, classifyPoll, moderateQuestion, summarizeTalk, topicLabel, type AiConfig } from './ai/openai'
import { POLL_HINT, PollDesk, type PollsState } from './engine/polls'
import { LikeBoard, type LikesState } from './engine/likes'
import { QuestionBoard, checkQuestion, type QuestionsState } from './engine/questions'
import { DEFAULT_CONFIG, UnderstandingEngine, type EngineState } from './engine/understanding'
import { buildNotes, buildRecap, lostNotesFor } from './engine/wrapup'
import { sendText } from './telegram/bot'
import { notesMessage, recapMessage } from './telegram/messages'
import type { Env } from './env'
import { transcriptionHints } from './stt/hints'
import { OpenAIRealtimeStt, type SttStatus } from './stt/openai-realtime'
import { GUEST_ID, attendeeKey, verifyInitData } from './telegram/init-data'

interface Attachment {
  role: Role
  /** Anonymous per-talk key, set once an attendee's hello is verified. */
  key?: string
  guest?: boolean
  /** Speaker whose glasses proved they belong to the talk's owner (or the talk has no owner). */
  ok?: boolean
  /** Telegram user id, kept only so notes can be sent if this person opts in. Never sent to anyone. */
  uid?: string
}

const NO_SUCH_TALK = 'This talk doesn’t exist. Check the link the speaker shared.'
const CATCHUP_WINDOW_MS = 5 * 60_000
const CATCHUP_GAP_MS = 20_000
/** Lets the last sentence finish transcribing before the recap is built. */
const WRAP_UP_DELAY_MS = 5000
const MAX_MESSAGE_CHARS = 4000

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
  private questions!: QuestionBoard
  private polls!: PollDesk
  private likes!: LikeBoard
  /** The "Good point" count the lens has (null: not sent yet). */
  private likesSent: number | null = null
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
  private readonly lastUpvote = new Map<string, number>()
  private readonly lastCatchUp = new Map<string, number>()
  /** Catch-me-up lines, shared by everyone who asks within the same minute. */
  private catchUpCache: { minute: number; lines: string[] } | null = null
  private wrapped = false
  /** Signals waiting for their topic label: span id → give up at (epoch ms). */
  private readonly awaitingTopic = new Map<string, number>()
  /** Telegram user id of the speaker who created the talk; null for open dev talks like "demo". */
  private ownerId: string | null = null

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // Keep-alive pings are answered by the runtime without waking the talk (free, and fast after a phone wakes up).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(JSON.stringify({ type: 'ping' }), JSON.stringify({ type: 'pong' })))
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
      this.ownerId = (await ctx.storage.get<string>('owner')) ?? null
      this.questions = new QuestionBoard(await ctx.storage.get<QuestionsState>('questions'))
      this.polls = new PollDesk(await ctx.storage.get<PollsState>('polls'))
      this.likes = new LikeBoard(await ctx.storage.get<LikesState>('likes'))
      this.wrapped = this.talk.status === 'ended' && !!(await ctx.storage.get('recap'))
      // After a restart (e.g. a redeploy) a live talk stays live: the clock keeps running, and
      // transcription restarts as soon as the glasses reconnect and send audio again.
    })
  }

  /** Called once by the Worker when the bot creates the talk (RPC). */
  async setup(id: string, title: string, ownerId: string): Promise<void> {
    if (this.ownerId && this.ownerId !== ownerId) throw new Error('talk belongs to someone else')
    this.talk.id = id
    this.talk.title = title
    this.ownerId = ownerId
    await this.ctx.storage.put({ talk: this.talk, owner: ownerId })
    this.broadcast({ type: 'talk', talk: this.talk })
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const role: Role = url.searchParams.get('role') === 'speaker' ? 'speaker' : 'attendee'
    if (!this.talk.id) {
      const asked = url.searchParams.get('talk') ?? 'demo'
      if (asked !== 'demo') {
        // Never created by the bot: a typo or a made-up link. Say so once and keep nothing.
        const [client, server] = Object.values(new WebSocketPair())
        server.accept()
        server.send(JSON.stringify({ type: 'error', message: NO_SUCH_TALK } satisfies ServerMessage))
        server.close(4004, 'no such talk')
        return new Response(null, { status: 101, webSocket: client })
      }
      this.talk.id = asked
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
    if (typeof message === 'string' && message.length > MAX_MESSAGE_CHARS) return this.send(ws, { type: 'error', message: 'Message too long' })
    if (typeof message !== 'string') {
      if (att.role === 'speaker' && att.ok) this.onAudio(new Uint8Array(message))
      return
    }
    const msg = parseClientMessage(message)
    if (!msg) return this.send(ws, { type: 'error', message: 'Bad message' })
    if (msg.type === 'ping') return this.send(ws, { type: 'pong' })
    if (msg.type === 'hello') return att.role === 'speaker' ? this.helloSpeaker(ws, msg) : this.helloAttendee(ws, msg)
    if (att.role === 'speaker') return att.ok ? this.onSpeaker(msg) : this.send(ws, { type: 'error', message: 'Say hello first' })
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
    if (this.talk.status === 'ended' && !(await this.ctx.storage.get('recap'))) await this.wrapUp()
    const now = Date.now()
    if (this.engine.tick(now)) this.engineDirty = true
    if (this.polls.expire(now)) {
      await this.savePolls()
      this.pushPollLive()
    }
    this.evaluate(now)
    this.pushTray()
    this.pushLikes(now)
    this.pushMine()
    if (this.engineDirty) {
      this.engineDirty = false
      await this.ctx.storage.put('engine', this.engine.toJSON())
    }
    // Keep ticking while "Good point" taps are in the window, so the lens count goes back down.
    if (this.engine.hasOpenWork() || this.polls.hasOpenWork() || this.likes.recent(now) > 0) await this.scheduleTick()
  }

  // ---- hello -------------------------------------------------------------------

  private async helloSpeaker(ws: WebSocket, msg: Extract<ClientMessage, { type: 'hello' }>): Promise<void> {
    if (this.ownerId) {
      const dir = this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName('main'))
      const uid = msg.deviceToken ? await dir.speakerOf(msg.deviceToken) : null
      if (uid !== this.ownerId) {
        this.send(ws, { type: 'error', message: 'These glasses are not connected to the speaker of this talk.' })
        ws.close(4003, 'not the speaker')
        return
      }
    } else if (this.env.DEV_RESET !== '1') {
      // An open talk (the "demo" one) has no speaker outside local development: anyone could
      // otherwise stream audio into it and run up the transcription bill.
      this.send(ws, { type: 'error', message: 'This talk has no speaker. Create one with /new in Telegram.' })
      ws.close(4003, 'not the speaker')
      return
    }
    ws.serializeAttachment({ role: 'speaker', ok: true } satisfies Attachment)
    this.send(ws, { type: 'talk', talk: this.talk })
    this.send(ws, { type: 'stt', state: this.sttStatus })
    this.send(ws, { type: 'tray', items: this.trayItems() })
    const check = this.engine.openCheck()
    this.send(ws, { type: 'check', check: check ? this.engine.checkState(check) : null })
    this.send(ws, { type: 'poll_live', poll: this.polls.running ? this.polls.state() : null, listening: this.polls.listening(Date.now()) })
    this.send(ws, { type: 'likes', recent: this.likes.recent(Date.now()) })
    if (this.talk.status === 'ended') {
      const recap = await this.ctx.storage.get<Recap>('recap')
      if (recap) this.send(ws, { type: 'recap', recap })
    }
    if (this.talk.status === 'live' && !this.stt) {
      this.log('speaker back while live: restarting transcription')
      this.startStt(this.recordedMs())
    }
  }

  private async helloAttendee(ws: WebSocket, msg: Extract<ClientMessage, { type: 'hello' }>): Promise<void> {
    const who = await this.identify(msg)
    if (!who) {
      this.send(ws, { type: 'error', message: 'Open Attune from Telegram to join this talk.' })
      ws.close(4001, 'unauthorized')
      return
    }
    ws.serializeAttachment({ role: 'attendee', key: who.key, guest: who.guest, ...(who.uid ? { uid: who.uid } : {}) } satisfies Attachment)
    this.send(ws, { type: 'welcome', anonymous: true, guest: who.guest })
    this.send(ws, { type: 'talk', talk: this.talk })
    if (this.talk.status === 'ended') {
      const notes = await this.notesFor(who.key)
      if (notes) this.send(ws, { type: 'notes', notes })
    }
    for (const s of this.engine.sentences.slice(-CAPTIONS_ON_JOIN)) this.send(ws, { type: 'caption', sentence: s })
    this.send(ws, { type: 'me', marks: this.engine.myMarks(who.key) })
    const check = this.engine.openCheck()
    if (check?.asked.includes(who.key) && !check.answers[who.key]) this.send(ws, this.askClarity(check.spanId, check.id))
    this.send(ws, { type: 'questions', items: this.questions.viewFor(who.key), left: this.questions.left(who.key) })
    this.send(ws, { type: 'poll', poll: this.polls.viewFor(who.key) })
    this.log(`attendee joined (${who.guest ? 'guest' : 'telegram'} ${who.key.slice(0, 4)}…)`)
    await this.refreshPeople()
  }

  private async identify(msg: Extract<ClientMessage, { type: 'hello' }>): Promise<{ key: string; guest: boolean; uid?: string } | null> {
    const secret = this.env.PAIRING_SECRET || 'attune-local'
    if (msg.initData && this.env.TELEGRAM_BOT_TOKEN) {
      const user = await verifyInitData(msg.initData, this.env.TELEGRAM_BOT_TOKEN)
      if (user) return { key: await attendeeKey(this.talk.id, user.id, secret), guest: false, uid: user.id }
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
        if (this.polls.trayItem()?.id === msg.id) {
          this.polls.open(msg.id)
          return this.savePolls()
        }
        this.engine.openItem(msg.id, this.tapTime())
        this.engineDirty = true
        return
      case 'question_seen':
        if (this.questions.seen(msg.qid)) await this.questionsChanged(true)
        return
      case 'answering':
        if (this.questions.answering(msg.qid)) {
          this.log(`[question] answering ${msg.qid}`)
          await this.questionsChanged(true)
        }
        return
      case 'answered':
        if (this.questions.answered(msg.qid, msg.done)) {
          this.log(`[question] ${msg.done ? 'answered' : 'back, not answered'} ${msg.qid}`)
          await this.questionsChanged(true)
        }
        return
      case 'poll_start': {
        const p = this.polls.start(msg.id, now)
        if (!p) return this.broadcast({ type: 'error', message: 'That poll suggestion is gone' }, 'speaker')
        this.log(`[poll] started: ${p.question} (${p.options.join(' / ')})`)
        await this.pollsChanged()
        return
      }
      case 'poll_redo':
        if (this.polls.redo(msg.id, now)) {
          this.log('[poll] say it again: listening for the question')
          await this.pollsChanged()
          await this.scheduleTick()
        }
        return
      case 'poll_ignore':
        if (this.polls.ignore(msg.id)) await this.pollsChanged()
        return
      case 'poll_close': {
        const p = this.polls.close(now)
        if (!p) return
        const st = this.polls.state()!
        this.log(`[poll] closed: ${st.options.map((o, i) => `${o} ${st.votes[i]}`).join(', ')} (${st.total} votes)`)
        this.broadcast({ type: 'poll_live', poll: st, listening: false }, 'speaker')
        await this.pollsChanged(false)
        return
      }
      case 'poll_cancel':
        if (this.polls.cancel()) {
          this.log('[poll] cancelled')
          await this.pollsChanged()
        }
        return
      case 'send_check': {
        const check = this.engine.startCheck(msg.spanId, this.tapTime(), now)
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
      // Whatever is still open ends with the talk, so it is in the recap and nobody is left on a question.
      if (this.engine.openCheck()) await this.onSpeaker({ type: 'close_check' })
      if (this.polls.running) await this.onSpeaker({ type: 'poll_close' })
      this.stopClock('ended')
      this.stopStt()
      if (this.ownerId) this.ctx.waitUntil(this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName('main')).endTalk(this.talk.id))
      // The recap is built by the next alarm, once the last sentence has been transcribed.
      await this.ctx.storage.setAlarm(Date.now() + WRAP_UP_DELAY_MS)
    } else if (action === 'reset_talk' && this.env.DEV_RESET === '1') {
      this.stopStt()
      Object.assign(this.talk, { status: 'ready', startedAt: null, elapsedBeforeMs: 0, liveSince: null })
      this.engine.reset()
      this.wrapped = false
      await this.ctx.storage.delete(['recap', 'lostByKey', 'likedByKey', 'notesSent'])
      this.questions.reset()
      this.polls.reset()
      this.likes.reset()
      this.likesSent = null
      await this.ctx.storage.put({ questions: this.questions.toJSON(), polls: this.polls.toJSON(), likes: this.likes.toJSON() })
      this.pushQuestions()
      this.sendToAttendees({ type: 'poll', poll: null })
      this.broadcast({ type: 'poll_live', poll: null, listening: false }, 'speaker')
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
        // Too fast: ignore, but still answer so the phone knows the server is there.
        if (now - (this.lastTap.get(key) ?? 0) < MIN_TAP_GAP_MS) return this.send(ws, { type: 'me', marks: this.engine.myMarks(key) })
        this.lastTap.set(key, now)
        const age = Math.min(60_000, Math.max(0, Number(msg.ageMs) || 0))
        const m = this.engine.mark(key, Math.max(0, this.tapTime() - age), now - age, msg.sentenceId)
        if (!m) {
          this.send(ws, { type: 'me', marks: this.engine.myMarks(key) })
          return this.send(ws, { type: 'error', message: 'That caption is no longer available.' })
        }
        this.log(`[lost] ${key.slice(0, 4)}… at ${formatClock(m.t)}${age ? ` (sent ${Math.round(age / 1000)} s late)` : ''}${msg.sentenceId ? ' on a caption line' : ''}${m.spanId ? ` → ${m.spanId}` : ' (waiting for captions)'}`)
        return this.afterTap(key, now)
      }
      case 'like': {
        if (this.talk.status !== 'live' && this.talk.status !== 'paused') {
          return this.send(ws, { type: 'error', message: this.talk.status === 'ready' ? 'The talk hasn’t started yet.' : 'The talk has ended.' })
        }
        const age = Math.min(60_000, Math.max(0, Number(msg.ageMs) || 0))
        if (this.likes.add(key, Math.max(0, this.tapTime() - age), now - age)) {
          this.log(`[like] ${key.slice(0, 4)}… at ${formatClock(this.tapTime() - age)}`)
          await this.ctx.storage.put('likes', this.likes.toJSON())
          await this.scheduleTick()
        }
        // Always confirm, so the phone knows the tap arrived (a second tap within the gap counts once).
        return this.send(ws, { type: 'liked' })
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
      case 'ask':
        return this.onAsk(ws, key, String(msg.text ?? ''))
      case 'upvote':
        if (now - (this.lastUpvote.get(key) ?? 0) < 400) return
        this.lastUpvote.set(key, now)
        if (this.questions.upvote(key, msg.qid)) await this.questionsChanged(false)
        return
      case 'notes_optin': {
        const uid = (ws.deserializeAttachment() as Attachment).uid
        // After the end nothing is sent any more, so there is no reason to keep a Telegram id.
        if (!uid || this.talk.status === 'ended') return
        if (msg.on) await this.ctx.storage.put(`dm:${key}`, uid)
        else await this.ctx.storage.delete(`dm:${key}`)
        return
      }
      case 'catchup':
        return this.onCatchUp(ws, key, now)
      case 'vote':
        // No rate limit: each person has one vote that a new tap replaces, and the phone already shows it.
        if (this.polls.vote(key, msg.pollId, msg.option)) {
          await this.savePolls()
          this.sendToAttendees({ type: 'poll', poll: this.polls.viewFor(key) }, (k) => k === key)
          this.pushPollLive()
        }
        return
      default:
        return
    }
  }

  // ---- catch me up -----------------------------------------------------------------

  private async onCatchUp(ws: WebSocket, key: string, now: number): Promise<void> {
    if (now - (this.lastCatchUp.get(key) ?? 0) < CATCHUP_GAP_MS) return this.send(ws, { type: 'catchup', lines: this.catchUpCache?.lines ?? [], message: 'Just a moment, try again shortly.' })
    this.lastCatchUp.set(key, now)
    const minute = Math.floor(now / 60_000)
    if (this.catchUpCache?.minute !== minute) {
      const since = this.recordedMs() - CATCHUP_WINDOW_MS
      const recent = this.engine.sentences.filter((s) => s.t1 >= since).map((s) => s.text)
      if (recent.length < 2) return this.send(ws, { type: 'catchup', lines: [], message: 'Nothing to catch up on yet. Try again in a minute.' })
      const lines = await catchUp(this.ai(), recent)
      if (!lines.length) return this.send(ws, { type: 'catchup', lines: [], message: 'Not available right now.' })
      this.catchUpCache = { minute, lines }
    }
    this.send(ws, { type: 'catchup', lines: this.catchUpCache!.lines })
  }

  // ---- end of talk --------------------------------------------------------------------

  /**
   * Builds the speaker's recap and each person's notes, then deletes the transcript. The transcript
   * stays in memory only for the AI summary; afterwards only the sentences people marked remain, in their notes.
   */
  private async wrapUp(): Promise<void> {
    if (this.talk.status !== 'ended' || (await this.ctx.storage.get('recap'))) return
    const engine = this.engine.toJSON()
    const recap = buildRecap({
      title: this.talk.title, durationMs: this.talk.elapsedBeforeMs, peak: this.talk.peak ?? this.talk.people,
      engine, questions: this.questions, polls: this.polls, likes: this.likes,
    })
    const keys = new Set(engine.marks.map((m) => m.key))
    const lostByKey = Object.fromEntries([...keys].map((k) => [k, lostNotesFor(engine, k)]))
    const likedByKey = Object.fromEntries(this.likes.keys().map((k) => [k, this.likes.mine(k, engine.sentences)]))
    const transcript = engine.sentences.map((s) => s.text)
    this.wrapped = true
    this.engine.reset()
    // Taps only kept who and when; with the sentences gone, they go too.
    this.likes.reset()
    await this.ctx.storage.put({ recap, lostByKey, likedByKey, engine: this.engine.toJSON(), likes: this.likes.toJSON() })
    this.log(`[end] transcript deleted (${transcript.length} sentences); recap: ${recap.lost.length} lost moments, ${recap.questions.length} questions, ${recap.polls.length} polls`)
    this.broadcast({ type: 'recap', recap }, 'speaker')

    recap.summary = await summarizeTalk(this.ai(), recap.title, transcript)
    await this.ctx.storage.put('recap', recap)
    this.broadcast({ type: 'recap', recap }, 'speaker')
    if (this.ownerId) this.log(`[end] recap to the speaker: ${(await sendText(this.env, this.ownerId, recapMessage(recap))) ? 'sent' : 'not delivered'}`)

    const optedIn = await this.ctx.storage.list<string>({ prefix: 'dm:' })
    const sent: string[] = []
    for (const [k, uid] of optedIn) {
      const key = k.slice(3)
      if (await sendText(this.env, uid, notesMessage(buildNotes(recap, lostByKey[key] ?? [], likedByKey[key] ?? [], key, this.questions, this.polls, true)))) sent.push(key)
    }
    // Telegram ids were kept only for this; they go now.
    await this.ctx.storage.put('notesSent', sent)
    if (optedIn.size) await this.ctx.storage.delete([...optedIn.keys()])
    this.log(`[end] notes by message: ${sent.length} of ${optedIn.size} opted in`)
    for (const { ws, key } of this.attendeeSockets()) {
      this.send(ws, { type: 'notes', notes: buildNotes(recap, lostByKey[key] ?? [], likedByKey[key] ?? [], key, this.questions, this.polls, sent.includes(key)) })
    }
  }

  private async notesFor(key: string): Promise<Notes | null> {
    const [recap, lostByKey, likedByKey, sent] = await Promise.all([
      this.ctx.storage.get<Recap>('recap'),
      this.ctx.storage.get<Record<string, Notes['lost']>>('lostByKey'),
      this.ctx.storage.get<Record<string, Notes['liked']>>('likedByKey'),
      this.ctx.storage.get<string[]>('notesSent'),
    ])
    if (!recap) return null
    return buildNotes(recap, lostByKey?.[key] ?? [], likedByKey?.[key] ?? [], key, this.questions, this.polls, (sent ?? []).includes(key))
  }

  // ---- questions ------------------------------------------------------------------

  private async onAsk(ws: WebSocket, key: string, raw: string): Promise<void> {
    const local = checkQuestion(raw, this.questions.askedBy(key))
    if (!local.ok) return this.send(ws, { type: 'ask_result', ok: false, message: local.message })
    const verdict = await moderateQuestion(this.ai(), local.text, this.talk.title)
    // If the AI check is unavailable the local rules already passed, so the question goes through.
    if (verdict && !verdict.allowed) {
      this.log(`[question] held by the filter`)
      return this.send(ws, { type: 'ask_result', ok: false, message: `Held by the filter. ${verdict.reason || 'Try asking it another way.'}` })
    }
    const q = this.questions.add(key, local.text, Date.now())
    this.log(`[question] ${q.id} from ${key.slice(0, 4)}…`)
    this.send(ws, { type: 'ask_result', ok: true, message: 'Sent anonymously. You’ll see when the speaker has seen it.' })
    await this.questionsChanged(false)
  }

  /** Saves, refreshes every attendee's list, and updates the lens (now for the speaker's own actions). */
  private async questionsChanged(forLens: boolean): Promise<void> {
    await this.ctx.storage.put('questions', this.questions.toJSON())
    this.pushQuestions()
    if (forLens) this.pushTray(true)
    else await this.scheduleTick()
  }

  private pushQuestions(): void {
    for (const { ws, key } of this.attendeeSockets()) {
      this.send(ws, { type: 'questions', items: this.questions.viewFor(key), left: this.questions.left(key) })
    }
  }

  // ---- polls ------------------------------------------------------------------------

  /** A finalized sentence that sounds like a question to the room becomes a poll suggestion. */
  private detectPoll(s: Sentence, now: number): void {
    const sents = this.engine.sentences
    const prev = sents.length >= 2 && sents[sents.length - 1].id === s.id ? sents[sents.length - 2] : undefined
    // A question is often split across two captions ("Which do you prefer?" | "Monthly or yearly
    // billing."): read the two together, so options said right after the question replace a guess.
    const followUp = !!prev && !this.polls.running && POLL_HINT.test(prev.text) && s.t0 - prev.t1 < 5000
    if (!followUp && !this.polls.wantsCheck(s.text, now)) return
    const text = followUp ? `${prev!.text} ${s.text}` : s.text
    const before = sents.slice(followUp ? -5 : -4, followUp ? -2 : -1).map((x) => x.text)
    this.ctx.waitUntil(
      classifyPoll(this.ai(), text, before).then(async (guess) => {
        if (guess?.kind !== 'poll') return
        const sug = this.polls.suggest(guess.question, guess.options, Date.now())
        if (!sug) return
        this.log(`[poll] heard: ${sug.question} (${sug.options.join(' / ')})`)
        await this.savePolls()
        this.pushTray(true) // a suggestion is the speaker's own words: no need to batch it
        this.pushPollLive()
        await this.scheduleTick()
      }),
    )
  }

  private async savePolls(): Promise<void> {
    await this.ctx.storage.put('polls', this.polls.toJSON())
  }

  /** Saves, tells every attendee (each sees only their own vote), updates the lens. */
  private async pollsChanged(lensToo = true): Promise<void> {
    await this.savePolls()
    for (const { ws, key } of this.attendeeSockets()) this.send(ws, { type: 'poll', poll: this.polls.viewFor(key) })
    if (lensToo) this.pushPollLive()
    this.pushTray(true)
  }

  private pushPollLive(): void {
    this.broadcast({ type: 'poll_live', poll: this.polls.running ? this.polls.state() : null, listening: this.polls.listening(Date.now()) }, 'speaker')
  }

  private async afterTap(key: string, now: number): Promise<void> {
    this.engineDirty = true
    this.evaluate(now)
    this.mineJson.delete(key) // always confirm a tap, even when it changed nothing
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
          if (topic) {
            this.engine.setTopic(spanId, topic)
            this.engineDirty = true
            this.log(`[signal] ${spanId} topic: ${topic}`)
          }
          // A new signal is the one thing worth not batching: show it as soon as it has its name.
          this.pushTray()
        }),
      )
    }
  }

  private async scheduleTick(): Promise<void> {
    const at = await this.ctx.storage.getAlarm()
    if (at !== null && at > Date.now()) return
    await this.ctx.storage.setAlarm(Date.now() + LENS_BATCH_MS + Math.floor(Math.random() * LENS_JITTER_MS))
  }

  /** Sends the lens the "Good point" count of the last minute when it changed (batched with the tray). */
  private pushLikes(now = Date.now()): void {
    const recent = this.talk.status === 'live' || this.talk.status === 'paused' ? this.likes.recent(now, LIKE_WINDOW_MS) : 0
    if (recent === this.likesSent) return
    this.likesSent = recent
    this.broadcast({ type: 'likes', recent }, 'speaker')
  }

  /** Sends the tray to the lens when it changed. `force` skips the batch for the speaker's own actions. */
  private pushTray(force = false): void {
    const now = Date.now()
    const items = this.trayItems(now)
    const json = JSON.stringify(items)
    if (json === this.trayJson && !force) return
    this.trayJson = json
    this.broadcast({ type: 'tray', items }, 'speaker')
  }

  /** Poll suggestion first (it expires), then confusion signals, then questions. */
  private trayItems(now = Date.now()): TrayItem[] {
    const items: TrayItem[] = []
    const poll = this.polls.trayItem()
    if (poll) items.push(poll)
    items.push(...this.engine.tray(this.people()).filter((it) => !((this.awaitingTopic.get(it.id) ?? 0) > now)))
    const open = this.questions.unanswered()
    if (open.length) items.push({ id: 'questions', kind: 'questions', count: open.length, list: open })
    return items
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

  private startStt(offsetMs = this.talk.elapsedBeforeMs): void {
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
        offsetMs,
        ...transcriptionHints(this.talk.title),
        log: (m) => this.log(m),
      },
      {
        onStatus: (s, d) => this.setSttStatus(s, d),
        onPartial: (itemId, text) => this.sendToAttendees({ type: 'caption_partial', itemId, text }),
        onSentence: (s) => this.onSentence(s),
      },
    )
    this.stt = stt
    this.audioBaseMs = offsetMs
    this.audioBytes = 0
    void stt.connect()
  }

  private onSentence(s: Sentence): void {
    if (this.wrapped) return // a late sentence after the recap: the transcript is already gone
    const now = Date.now()
    this.log(`[caption ${formatClock(s.t0)}–${formatClock(s.t1)}] ${s.text}`)
    this.sendToAttendees({ type: 'caption', sentence: s })
    if (this.engine.addSentence(s, now)) this.evaluate(now)
    this.detectPoll(s, now)
    this.engineDirty = true
    void this.scheduleTick()
  }

  private stopStt(): void {
    this.stt?.close()
    this.stt = null
  }

  private onAudio(bytes: Uint8Array): void {
    if (this.talk.status !== 'live') return
    if (!this.stt && this.sttStatus !== 'no_key') {
      // The talk was live when this Durable Object restarted (a redeploy keeps the sockets open but
      // not the upstream transcription): start it again on the first audio that arrives.
      this.log('audio while live without transcription: restarting it')
      this.startStt(this.recordedMs())
    }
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
    this.talk.peak = Math.max(this.talk.peak ?? 0, people)
    await this.save()
    this.broadcast({ type: 'talk', talk: this.talk })
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    try { ws.send(JSON.stringify(msg)) } catch { /* socket closing */ }
  }

  /** To the speaker (`role` = speaker) or to everyone. Attendee-only messages use sendToAttendees. */
  private broadcast(msg: ServerMessage, role?: Role): void {
    const data = JSON.stringify(msg)
    const speakers = this.ctx.getWebSockets('speaker').filter((ws) => (ws.deserializeAttachment() as Attachment | null)?.ok)
    const sockets = role === 'speaker' ? speakers : [
      ...speakers,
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
