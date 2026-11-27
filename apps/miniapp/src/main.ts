// Attune Mini App for attendees: join, read live captions, tap "Didn't get that", answer the
// speaker's "Is that clearer now?". Plain DOM, styled by Telegram's theme variables.
import {
  QUESTION_MAX_CHARS,
  SENT_STATE_MS,
  formatClock,
  percents,
  type Notes,
  type PollView,
  type QuestionView,
  type ClarityAnswer,
  type ClientMessage,
  type MyMark,
  type Sentence,
  type ServerMessage,
  type TalkState,
} from '@attune/protocol'
import { initData, initTelegram, inTelegram, mainButton, onActivated, requestWriteAccess, startParam } from './telegram'

initTelegram()

const TALK_RE = /^[a-zA-Z0-9_-]{1,40}$/
const fromUrl = new URLSearchParams(location.search).get('talk')
const chosen = [startParam(), fromUrl].find((t): t is string => !!t && TALK_RE.test(t))
const talkId = chosen ?? 'demo'
/** Opened without a talk (from the bot's menu, say): outside local development there is nothing to join. */
const NO_TALK = 'no-talk'
const noTalk = !chosen && !import.meta.env.DEV

const $ = (id: string) => document.getElementById(id)!

/** One icon family (24px grid, 2.2 stroke, round joins), drawn inline so it takes the text color. */
const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
const ICON = {
  check: svg('<path d="M20 6 9 17l-5-5"/>'),
  seen: svg('<path d="M17 6 7 16l-4-4"/><path d="m22 9-7 7-1.2-1.2"/>'),
  up: svg('<path d="m6 15 6-6 6 6"/>'),
  send: svg('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>'),
  rewind: svg('<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/>'),
  thumb: svg('<path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>'),
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

function stored(key: string, value?: string): string | null {
  try {
    if (value !== undefined) localStorage.setItem(key, value)
    return localStorage.getItem(key)
  } catch {
    return value ?? null
  }
}

function guestId(): string {
  const have = stored('attune.guest')
  if (have) return have
  const id = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '')
  return stored('attune.guest', id) ?? id
}

// ---- state --------------------------------------------------------------------

let talk: TalkState | null = null
let denied: string | null = null
let guest = false
let joined = stored(`attune.joined.${talkId}`) === '1'
const captions = new Map<string, Sentence>()
let partial = ''
let mine: MyMark[] = []
/** Local time of the last "Good point" tap; the button shows a check for a moment after it. */
let likedAt: number | null = null
let likeTimer: ReturnType<typeof setTimeout> | undefined
const LIKED_STATE_MS = 2200
/** Local time of the last tap; the button shows "Sent · Undo" for SENT_STATE_MS after it. */
let sentAt: number | null = null
let sentTimer: ReturnType<typeof setTimeout> | undefined
let ask: { checkId: string; topic: string; quote: string } | null = null
/** Taps made while the phone was offline; sent with their age once the talk is joined again. */
const queuedTaps: { sentenceId?: string; at: number }[] = []
/** The last tap sent, until the server confirms it with a `me` update. */
let unconfirmed: { sentenceId?: string; at: number; timer: ReturnType<typeof setTimeout> } | null = null
let answered: ClarityAnswer | null = null
let tab: 'live' | 'questions' = 'live'
let questions: QuestionView[] = []
let questionsLeft = 3
let asking = false
let poll: PollView | null = null
let pollSheet = false
/** Each poll opens its sheet once, when it starts. */
let pollAutoOpened = ''
let notes: Notes | null = null
/** "Send me my notes afterwards" on the join screen (Telegram only). */
let wantNotes = stored(`attune.notes.${talkId}`) !== '0'
let catchup: { lines: string[]; message?: string; loading: boolean } | null = null

// ---- connection ---------------------------------------------------------------

let ws: WebSocket | null = null
let retry = 0
let reconnectTimer: ReturnType<typeof setTimeout> | undefined

function connect(): void {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const sock = new WebSocket(`${proto}://${location.host}/ws?talk=${encodeURIComponent(talkId)}&role=attendee`)
  ws = sock
  sock.onopen = () => {
    retry = 0
    joinedRoom = false
    send({ type: 'hello', role: 'attendee', ...(inTelegram ? { initData: initData() } : { guestId: guestId() }) })
  }
  sock.onmessage = (e) => onServer(JSON.parse(e.data as string) as ServerMessage)
  sock.onclose = (e) => {
    if (ws !== sock) return
    ws = null
    joinedRoom = false
    if (e.code === 4001 || e.code === 4004) return render()
    const wait = Math.min(10_000, 800 * 2 ** retry++)
    $('sub').textContent = 'Reconnecting…'
    reconnectTimer = setTimeout(connect, wait)
  }
}

let joinedRoom = false

function send(msg: ClientMessage, quiet = false): boolean {
  if (ws?.readyState !== WebSocket.OPEN || (!joinedRoom && msg.type !== 'hello' && msg.type !== 'ping')) {
    if (!quiet) toast('Not connected. Trying again…')
    rejoinIfNeeded()
    return false
  }
  ws.send(JSON.stringify(msg))
  return true
}

function flushQueuedTaps(): void {
  const now = Date.now()
  while (queuedTaps.length) {
    const tap = queuedTaps.shift()!
    if (now - tap.at > 60_000) continue
    send({ type: 'lost', ...(tap.sentenceId ? { sentenceId: tap.sentenceId } : {}), ageMs: now - tap.at }, true)
  }
}

// ---- staying in the room ------------------------------------------------------------
// Phones suspend the Mini App in the background. Coming back, the socket may be closed, or worse,
// still look open while the server dropped it long ago. A ping that gets no pong means: reconnect now.
const PING = JSON.stringify({ type: 'ping' }) // answered by the server without waking the talk
let lastPong = Date.now()
let probeTimer: ReturnType<typeof setTimeout> | undefined

function reconnectNow(): void {
  const old = ws
  ws = null
  joinedRoom = false
  try { old?.close() } catch { /* already closed */ }
  clearTimeout(reconnectTimer)
  retry = 0
  connect()
  render()
}

function rejoinIfNeeded(): void {
  if (document.visibilityState !== 'visible' || denied) return
  if (ws?.readyState === WebSocket.CONNECTING) return
  if (ws?.readyState !== WebSocket.OPEN) return reconnectNow()
  // Looks open: prove it. No pong within 3 s → the socket is dead.
  const sentAt = Date.now()
  ws.send(PING)
  clearTimeout(probeTimer)
  probeTimer = setTimeout(() => { if (lastPong < sentAt) reconnectNow() }, 3000)
}

document.addEventListener('visibilitychange', rejoinIfNeeded)
window.addEventListener('focus', rejoinIfNeeded)
window.addEventListener('online', rejoinIfNeeded)
onActivated(rejoinIfNeeded)
// Every 25 s while visible (a dead socket on return is caught at once by rejoinIfNeeded above).
// Kept sparse: on the free plan each ping may count as a Durable Object request.
setInterval(() => {
  if (document.visibilityState !== 'visible' || denied) return
  if (ws?.readyState === WebSocket.OPEN && Date.now() - lastPong > 60_000) return reconnectNow()
  if (ws?.readyState === WebSocket.OPEN) ws.send(PING)
  else if (!ws) rejoinIfNeeded()
}, 25_000)

function onServer(m: ServerMessage): void {
  switch (m.type) {
    case 'pong':
      lastPong = Date.now()
      return
    case 'welcome':
      lastPong = Date.now()
      guest = m.guest
      denied = null
      joinedRoom = true
      flushQueuedTaps()
      break
    case 'talk':
      // A talk that is (again) waiting to start has no captions or marks yet.
      if (m.talk.status === 'ready' && talk?.status !== 'ready') {
        captions.clear()
        mine = []
        sentAt = null
        poll = null
        pollSheet = false
        shownView = ''
      }
      talk = m.talk
      if (talk.status !== 'live' && talk.status !== 'paused') partial = ''
      break
    case 'caption':
      partial = ''
      if (!captions.has(m.sentence.id)) {
        captions.set(m.sentence.id, m.sentence)
        appendCaption(m.sentence)
      }
      break
    case 'caption_partial':
      partial = m.text
      break
    case 'me':
      mine = m.marks
      if (unconfirmed) { clearTimeout(unconfirmed.timer); unconfirmed = null }
      break
    case 'questions':
      questions = m.items
      questionsLeft = m.left
      break
    case 'ask_result': {
      asking = false
      toast(m.message)
      const input = document.getElementById('askIn') as HTMLInputElement | null
      if (m.ok && input) input.value = ''
      updateComposer()
      break
    }
    case 'poll': {
      const before = poll
      poll = m.poll
      if (poll?.open && poll.id !== pollAutoOpened) {
        pollAutoOpened = poll.id
        pollSheet = true
      }
      if (before?.open && poll && !poll.open) toast('Poll closed: results are in.')
      if (before?.open && !poll) {
        pollSheet = false
        toast('The speaker cancelled the poll.')
      }
      break
    }
    case 'notes':
      notes = m.notes
      break
    case 'catchup':
      catchup = { lines: m.lines, message: m.message, loading: false }
      break
    case 'liked':
      break // the button already shows the check
    case 'ask_clarity':
      ask = { checkId: m.checkId, topic: m.topic, quote: m.quote }
      answered = null
      break
    case 'clarity_closed':
      if (ask?.checkId === m.checkId) {
        if (!answered) toast('The speaker moved on.')
        ask = null
      }
      break
    case 'error':
      if (unconfirmed) { clearTimeout(unconfirmed.timer); unconfirmed = null }
      if (/Open Attune from Telegram|doesn’t exist/.test(m.message)) denied = m.message
      else {
        toast(m.message)
        sentAt = null
      }
      break
    default:
      return
  }
  render()
}

// ---- rendering ------------------------------------------------------------------

type ViewKey = 'denied' | 'connecting' | 'join' | 'ready' | 'live' | 'ended'

function viewKey(): ViewKey {
  if (denied) return 'denied'
  if (!talk) return 'connecting'
  // Nothing to join once it is over: show the notes (or the summary) straight away.
  if (talk.status === 'ended') return 'ended'
  if (!joined) return 'join'
  if (talk.status === 'ready') return 'ready'
  return 'live'
}

let shownView = ''
let unhookMain: (() => void) | false = false

function render(): void {
  renderHeader()
  const view = viewKey()
  const tabbed = view === 'live' || view === 'ready'
  $('tabs').hidden = !tabbed
  if (!tabbed) tab = 'live'
  renderTabs()
  const shown = tab === 'questions' ? `${view}:questions` : view
  if (shown !== shownView) {
    shownView = shown
    $('main').innerHTML = tab === 'questions' ? questionsShellHtml() : mainHtml(view)
    if (view === 'live') for (const s of captions.values()) appendCaption(s, false)
    if (unhookMain) unhookMain()
    unhookMain = false
    if (view === 'join') unhookMain = mainButton('Join', join)
    $('join')?.toggleAttribute('hidden', !!unhookMain)
    if (view === 'live') scrollToEnd(true)
  }
  if (tab === 'questions') renderQuestions()
  else renderPinned()
  if (view === 'ended') renderNotes()
  if (view === 'live' && tab === 'live') {
    const p = document.getElementById('partial')
    if (p) p.textContent = partial
    markCaptions()
    document.getElementById('empty')?.toggleAttribute('hidden', captions.size > 0 || !!partial)
  }
  renderDock(view)
  renderSheet()
}

function renderHeader(): void {
  $('title').textContent = talk?.title ?? 'Attune'
  const n = talk ? `${talk.people} here` : ''
  const sub = $('sub')
  if (denied) sub.textContent = 'Not joined'
  else if (!talk) sub.textContent = ws ? 'Joining…' : 'Connecting…'
  else if (!joinedRoom) sub.textContent = 'Reconnecting… taps are kept and sent when you’re back'
  else if (talk.status === 'live') sub.innerHTML = `<i class="dot" aria-hidden="true"></i>Live · ${n}`
  else if (talk.status === 'paused') sub.textContent = `Paused · not recording · ${n}`
  else if (talk.status === 'ended') sub.textContent = 'Ended · recording stopped'
  else sub.textContent = `Starts soon · ${n}`
}

function mainHtml(view: ViewKey): string {
  switch (view) {
    case 'denied':
      if (denied === NO_TALK) {
        return `<div class="card head"><span class="t">Open a talk to join</span>
          <span class="hint">Scan the QR on the slides, or tap the link the speaker shared in your group.</span></div>`
      }
      return /doesn’t exist/.test(denied ?? '')
        ? `<div class="card head"><span class="t">This talk doesn’t exist</span>
            <span class="hint">The link may be mistyped or from another event. Scan the QR on the slides or tap the link the speaker shared.</span></div>`
        : `<div class="card head"><span class="t">Open Attune in Telegram</span>
            <span class="hint">${esc(denied ?? '')} Scan the QR on the slides or tap the link the speaker shared.</span></div>`
    case 'connecting':
      return `<div class="card"><span class="hint">Joining the talk…</span></div>`
    case 'join':
      return `
        <div class="card list">
          <div><span>Didn’t get something? Tap <b>Didn’t get that</b> once.</span>
            <span class="hint">The speaker sees how many people got lost and at which sentence, never who.</span></div>
          <div><span>A point landed? Tap <b>Good point</b>.</span>
            <span class="hint">The speaker sees a count, and the recap shows what landed.</span></div>
          <div><span>Live captions while the talk runs.</span>
            <span class="hint">Recording starts only when the speaker starts the talk. Audio is never stored.</span></div>
        </div>
        ${inTelegram ? `<div class="card"><div class="row"><span id="notesLbl">Send me my notes afterwards</span>
          <button type="button" class="switch" role="switch" aria-labelledby="notesLbl" aria-checked="${wantNotes}" data-notes></button></div>
          <span class="hint">Where you got lost and how it was re-explained, the good points you marked, and a short summary. Telegram asks if Attune may message you.</span></div>` : ''}
        ${guest ? '<p class="hint note">Browser preview: you joined as a guest. In Telegram you join with one tap.</p>' : ''}
        <button type="button" class="primary" id="join">Join</button>`
    case 'ready':
      return `<div id="pinned" class="pinned"></div><div class="card head"><span class="t">The speaker hasn’t started yet.</span>
        <span class="hint">Nothing is recorded before the talk starts. Live captions will appear here.</span></div>
        <div class="card"><span>Have a question already? It’s anonymous.</span><button type="button" class="linkish" data-tab="questions">Ask it now →</button></div>`
    case 'ended':
      return `<div id="notes" style="display:flex;flex-direction:column;gap:8px"></div>`
    case 'live':
      // The chip is a direct child of the scrolling area so it can stay at the top while captions scroll.
      return `<div class="stick"><button type="button" class="chip" data-catchup>${ICON.rewind}Catch me up</button></div>
        <div id="pinned" class="pinned"></div><div class="caps" id="caps"><div class="caps-hint">Live captions · tap the exact line you didn’t get</div>
        <div class="empty" id="empty">Captions appear here as the speaker talks.</div></div>
        <div class="partial" id="partial" aria-live="off"></div>`
  }
}

// ---- questions and polls -------------------------------------------------------------

let notesKey = ''
function renderNotes(): void {
  const el = document.getElementById('notes')
  if (!el) return
  const key = JSON.stringify(notes)
  if (key === notesKey && el.childElementCount) return
  notesKey = key
  if (!notes) {
    el.innerHTML = `<div class="card head"><span class="t">Thanks for joining.</span>
      <span class="hint">Recording stopped. Preparing your notes…</span></div>`
    return
  }
  const n = notes
  const mins = Math.max(1, Math.round(n.durationMs / 60_000))
  const lost = n.lost.length
    ? n.lost.map((l) => `<div class="quote"><span class="qmeta">${formatClock(l.t)} · you got lost here</span>${esc(l.sentence)}</div>` +
        (l.reexplained ? `<span class="hint">The speaker re-explained:</span><span>${esc(l.reexplained)}</span>` : '') +
        (l.check ? `<span class="hint">${l.check.clearer} of ${l.check.asked} said it was clearer after.${l.yourAnswer ? ` You said: ${l.yourAnswer === 'clearer' ? 'clearer' : 'still lost'}.` : ''}</span>` : '')).join('')
    : '<span class="hint">You didn’t mark any moments.</span>'
  const mine = n.questions.filter((q) => q.mine)
  el.innerHTML = `
    <div class="card head"><span class="t">${esc(n.title)}</span><span class="hint">Your notes · ${mins} min</span></div>
    <div class="card"><h2 class="sh">Where you got lost</h2>${lost}</div>
    ${n.liked.length ? `<div class="card"><h2 class="sh">Good points you marked</h2>${n.liked.map((l) => `<div class="quote"><span class="qmeta">${formatClock(l.t)}</span>${esc(l.sentence)}</div>`).join('')}</div>` : ''}
    ${n.summary.length ? `<div class="card"><h2 class="sh">Summary</h2><ul class="points">${n.summary.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div>` : ''}
    ${mine.length ? `<div class="card"><h2 class="sh">Your questions</h2>${mine.map((q) => `<span>${esc(q.text)}</span><span class="hint">${q.status === 'answered' || q.status === 'answering' ? 'Answered live.' : q.status === 'seen' ? 'Seen by the speaker, not answered live.' : 'Not answered live.'}</span>`).join('')}</div>` : ''}
    ${n.polls.map((p) => `<div class="card"><div class="head"><h2 class="sh">${esc(p.question)}</h2><span class="hint">Poll · ${votesText(p.total)}</span></div>${pollBars({ id: '', question: p.question, options: p.options, open: false, myVote: p.yourVote, votes: p.votes, total: p.total })}</div>`).join('')}
    <div class="card"><span class="hint">${n.sentToTelegram ? 'A copy was sent to your Telegram chat with Attune.' : 'These notes stay here.'} The audio was never stored and the transcript has been deleted.</span></div>`
}

function renderTabs(): void {
  const open = questions.filter((q) => q.status !== 'answered').length
  $('tab-live').setAttribute('aria-selected', String(tab === 'live'))
  $('tab-questions').setAttribute('aria-selected', String(tab === 'questions'))
  $('tab-questions').innerHTML = `Questions${open ? `<span class="cnt">${open}</span>` : ''}`
}

function questionsShellHtml(): string {
  return `<div id="pinned" class="pinned"></div><div id="qlist" class="qlist" style="display:flex;flex-direction:column;gap:8px"></div>`
}

function statusLine(q: QuestionView): string {
  if (q.status === 'answering') return '<span class="badge now">Answering now</span>'
  if (q.status === 'answered') return '<span class="badge done">Answered</span>'
  if (!q.mine) return ''
  return q.status === 'seen' ? `<span class="qstat seen">${ICON.seen}Seen by the speaker</span>` : `<span class="qstat">${ICON.check}Sent · waiting for the speaker</span>`
}

let qlistKey = ''
function renderQuestions(): void {
  const el = document.getElementById('qlist')
  if (!el) return
  const key = JSON.stringify(questions)
  if (key === qlistKey && el.childElementCount) return
  qlistKey = key
  el.innerHTML = questions.length
    ? questions.map((q) => `
      <div class="q ${q.status}">
        <button type="button" class="vote" data-upvote="${q.id}" aria-pressed="${q.voted}" ${q.mine || q.status === 'answered' ? 'disabled' : ''}
          aria-label="Upvote: ${esc(q.text)}">${ICON.up}<span>${q.votes}</span></button>
        <div class="qtext"><span>${esc(q.text)}</span>${statusLine(q)}${q.mine ? '<span class="badge">Yours</span>' : ''}</div>
      </div>`).join('')
    : '<div class="card"><span class="hint">No questions yet. Ask one below: nobody sees who asked, not even the speaker.</span></div>'
}

function pollBars(p: PollView): string {
  const total = p.total || 0
  const max = Math.max(...(p.votes ?? [0]))
  const pcts = percents(p.votes ?? p.options.map(() => 0))
  return p.options.map((o, i) => {
    const n = p.votes?.[i] ?? 0
    const pct = total ? pcts[i] : 0
    return `<div class="bar ${n === max ? '' : 'lo'}"><div class="row"><span>${esc(o)}${p.myVote === i ? ' <span class="hint">· your vote</span>' : ''}</span><b>${pct}%</b></div>
      <div class="track"><div class="fill" style="width:${pct}%"></div></div></div>`
  }).join('')
}

let pinnedKey = ''
/** Top of the Live tab: the question being answered and the current poll. */
function renderPinned(): void {
  const el = document.getElementById('pinned')
  if (!el) return
  const answeringQ = questions.find((q) => q.status === 'answering')
  const key = JSON.stringify([answeringQ?.id, answeringQ?.text, poll, talk?.status])
  if (key === pinnedKey && el.childElementCount) return
  pinnedKey = key
  let h = ''
  if (answeringQ) h += `<div class="banner"><span class="badge now">Answering now</span><span>${esc(answeringQ.text)}</span></div>`
  if (poll?.open) {
    h += `<div class="card"><div class="head"><span class="t">${esc(poll.question)}</span>
      <span class="hint">Poll from the speaker · ${poll.myVote === null ? 'your vote is anonymous' : 'you voted; results show when it closes'}</span></div>
      <button type="button" class="primary" data-open-poll>${poll.myVote === null ? 'Vote' : 'Change vote'}</button></div>`
  } else if (poll) {
    h += `<div class="card"><div class="head"><span class="t">${esc(poll.question)}</span><span class="hint">Poll closed · ${votesText(poll.total ?? 0)}</span></div>${pollBars(poll)}</div>`
  }
  el.innerHTML = h
  el.style.display = h ? 'flex' : 'none'
  el.style.flexDirection = 'column'
  el.style.gap = '8px'
}

function updateComposer(): void {
  const input = document.getElementById('askIn') as HTMLInputElement | null
  const btn = document.getElementById('askSend') as HTMLButtonElement | null
  const count = document.getElementById('askCount')
  if (!input || !btn || !count) return
  btn.disabled = asking || input.value.trim().length < 3 || questionsLeft === 0
  // Out of questions: the field says so instead of inviting a fourth that would bounce.
  input.disabled = questionsLeft === 0
  input.placeholder = questionsLeft === 0 ? 'You can still upvote others' : 'Ask anonymously…'
  count.textContent = questionsLeft === 0 ? 'You’ve asked 3 questions in this talk.' : `${input.value.length} / ${QUESTION_MAX_CHARS} · ${questionsLeft} left`
}

function votesText(n: number): string {
  return `${n} ${n === 1 ? 'vote' : 'votes'}`
}

function appendCaption(s: Sentence, follow = true): void {
  const caps = document.getElementById('caps')
  if (!caps) return
  const near = nearBottom()
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'cap'
  b.dataset.id = s.id
  b.innerHTML = `<time>${formatClock(s.t0)}</time><span>${esc(s.text)}<span class="tag">You didn’t get this</span></span>`
  caps.append(b)
  if (follow && near) scrollToEnd()
}

function markCaptions(): void {
  const marked = new Set(mine.map((m) => m.focusId).filter(Boolean))
  for (const el of document.querySelectorAll<HTMLButtonElement>('.cap')) {
    const on = marked.has(el.dataset.id!)
    el.classList.toggle('marked', on)
    el.setAttribute('aria-label', `${on ? 'Marked as not understood' : 'Didn’t get this line'}: ${el.textContent ?? ''}`)
  }
}

function nearBottom(): boolean {
  const m = $('main')
  return m.scrollHeight - m.scrollTop - m.clientHeight < 80
}

function scrollToEnd(force = false): void {
  const m = $('main')
  if (force || nearBottom()) m.scrollTop = m.scrollHeight
}

function latestMark(): MyMark | undefined {
  return mine[mine.length - 1]
}

let dockKey = ''
function renderDock(view: ViewKey): void {
  const dock = $('dock')
  if (tab === 'questions' && (view === 'live' || view === 'ready')) {
    dock.hidden = false
    if (dockKey !== 'ask') {
      dockKey = 'ask'
      dock.innerHTML = `<form class="composer" id="askForm"><input id="askIn" maxlength="${QUESTION_MAX_CHARS}" placeholder="Ask anonymously…" autocomplete="off" aria-label="Your question">
        <button type="submit" id="askSend" aria-label="Send question" disabled>${ICON.send}</button></form><div class="ccount" id="askCount"></div>`
    }
    updateComposer()
    return
  }
  if (view === 'ready') {
    dock.hidden = false
    if (dockKey !== 'ready') {
      dockKey = 'ready'
      dock.innerHTML = '<button type="button" class="primary" style="width:100%" data-tab="questions">Ask a question</button>'
    }
    return
  }
  if (view !== 'live') {
    dock.hidden = true
    dockKey = ''
    return
  }
  dock.hidden = false
  const sent = sentAt !== null && Date.now() - sentAt < SENT_STATE_MS
  let key: string
  let html: string
  if (sent) {
    const m = latestMark()
    const others = m && !m.pending ? m.others : 0
    const label = others === 0 ? 'Sent' : `Sent · ${others} ${others === 1 ? 'other' : 'others'} too`
    key = `sent:${label}`
    html = `<div class="sent"><div class="state" role="status">${ICON.check}${label}</div>
      <button type="button" class="undo" id="undo">Undo</button></div>`
  } else {
    const liked = likedAt !== null && Date.now() - likedAt < LIKED_STATE_MS
    key = `idle:${liked}`
    html = `<div class="rx"><button type="button" class="lost" id="lost">Didn’t get that<small>Anonymous</small></button>
      <button type="button" class="likebtn" id="like" aria-pressed="${liked}" aria-label="${liked ? 'Sent: good point' : 'Good point'}">${liked ? ICON.check : ICON.thumb}<small>${liked ? 'Sent' : 'Good point'}</small></button>
      <button type="button" class="askbtn" data-tab="questions" aria-label="Ask a question">Ask</button></div>`
  }
  if (key === dockKey) return
  const hadFocus = dock.contains(document.activeElement)
  dockKey = key
  dock.innerHTML = html
  if (hadFocus) (dock.querySelector('button') as HTMLButtonElement | null)?.focus()
}

function renderSheet(): void {
  const sheet = $('sheet')
  if (!ask && pollSheet && poll) return renderPollSheet(sheet, poll)
  if (!ask && catchup) return renderCatchUpSheet(sheet, catchup)
  if (!ask) {
    sheet.hidden = true
    $('scrim').hidden = true
    sheet.dataset.key = ''
    return
  }
  const key = `${ask.checkId}:${answered ?? ''}`
  if (sheet.dataset.key === key) return
  sheet.dataset.key = key
  let h = '<div class="grab" aria-hidden="true"></div>'
  if (!answered) {
    h += `<div class="head"><h2 class="t" id="sheetTitle">Is that clearer now?</h2>
      <span class="hint">From the speaker, only to the people who didn’t get it.</span></div>
      ${ask.quote ? `<div class="quote"><span class="qmeta">You got lost at</span>${esc(ask.quote)}</div>` : ''}
      <div class="two"><button type="button" class="big yes" data-answer="clearer">Clearer</button>
      <button type="button" class="big" data-answer="still_lost">Still lost</button></div>
      <span class="hint">Anonymous. The speaker sees only the count.</span>`
  } else if (answered === 'clearer') {
    h += `<h2 class="t" id="sheetTitle">Thanks. Glad it helped.</h2><span class="hint">The speaker sees only the count.</span>
      <button type="button" class="primary" data-close>Done</button>`
  } else {
    h += `<h2 class="t" id="sheetTitle">Thanks. The speaker can see some people are still lost.</h2>
      <span class="hint">Anonymous. The speaker sees only the count.</span>
      <button type="button" class="primary" data-close>Done</button>`
  }
  sheet.innerHTML = h
  sheet.hidden = false
  $('scrim').hidden = false
  sheet.querySelector('button')?.focus({ preventScroll: true })
}

function renderCatchUpSheet(sheet: HTMLElement, c: { lines: string[]; message?: string; loading: boolean }): void {
  const key = `catchup:${JSON.stringify(c)}`
  if (sheet.dataset.key === key) return
  sheet.dataset.key = key
  const body = c.loading
    ? '<span class="hint">Reading the last 5 minutes…</span>'
    : c.lines.length
      ? `<ul class="points big">${c.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
      : `<span class="hint">${esc(c.message ?? 'Nothing to catch up on yet.')}</span>`
  sheet.innerHTML = `<div class="grab" aria-hidden="true"></div><div class="head"><h2 class="t" id="sheetTitle">Here’s what you missed</h2>
    <span class="hint">The last 5 minutes</span></div>${body}
    <span class="hint">From the live transcript. Only you see this.</span><button type="button" class="primary" data-close>Done</button>`
  sheet.hidden = false
  $('scrim').hidden = false
}

function renderPollSheet(sheet: HTMLElement, p: PollView): void {
  const key = `poll:${JSON.stringify(p)}`
  if (sheet.dataset.key === key) return
  sheet.dataset.key = key
  let h = '<div class="grab" aria-hidden="true"></div>'
  if (p.open) {
    h += `<div class="head"><h2 class="t" id="sheetTitle">${esc(p.question)}</h2><span class="hint">Poll from the speaker</span></div>` +
      p.options.map((o, i) => `<button type="button" class="opt" data-vote="${i}" aria-pressed="${p.myVote === i}"><i aria-hidden="true"></i>${esc(o)}</button>`).join('') +
      `<span class="hint">${p.myVote === null ? 'Tap an option to vote. Nobody sees what you picked.' : 'Thanks. Results show when the poll closes. You can still change your vote.'}</span>`
  } else {
    h += `<div class="head"><h2 class="t" id="sheetTitle">${esc(p.question)}</h2><span class="hint">Poll closed · ${votesText(p.total ?? 0)}</span></div>${pollBars(p)}`
  }
  // Before a vote the options are the action; closing is the quiet way out.
  h += p.open && p.myVote === null
    ? '<button type="button" class="secondary" data-close>Not now</button>'
    : '<button type="button" class="primary" data-close>Done</button>'
  const hadSheet = !sheet.hidden
  sheet.innerHTML = h
  sheet.hidden = false
  $('scrim').hidden = false
  if (!hadSheet) sheet.querySelector('button')?.focus({ preventScroll: true })
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
function toast(msg: string): void {
  const t = $('toast')
  t.textContent = msg
  t.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { t.hidden = true }, 2600)
}

// ---- actions --------------------------------------------------------------------

function join(): void {
  joined = true
  stored(`attune.joined.${talkId}`, '1')
  render()
  if (inTelegram && wantNotes) {
    // Telegram shows its own prompt; the answer decides whether notes also arrive as a message.
    requestWriteAccess((allowed) => {
      send({ type: 'notes_optin', on: allowed }, true)
      if (!allowed) toast('No problem: your notes will still be here after the talk.')
    })
  }
}

/** "Good point": anonymous, linked on the server to what was just said. No undo; a repeat within 2 s counts once. */
function markLike(): void {
  if (likedAt !== null && Date.now() - likedAt < LIKED_STATE_MS) return
  if (!send({ type: 'like' })) return
  likedAt = Date.now()
  clearTimeout(likeTimer)
  likeTimer = setTimeout(render, LIKED_STATE_MS + 50)
  render()
}

function markLost(sentenceId?: string): void {
  const at = Date.now()
  if (send({ type: 'lost', ...(sentenceId ? { sentenceId } : {}) }, true)) {
    // The server answers every tap with `me`. Silence means the socket died without telling us:
    // keep the tap, reconnect, and send it again with its age (the server ignores a duplicate).
    if (unconfirmed) clearTimeout(unconfirmed.timer)
    unconfirmed = {
      sentenceId, at,
      timer: setTimeout(() => {
        if (!unconfirmed) return
        queuedTaps.push({ sentenceId: unconfirmed.sentenceId, at: unconfirmed.at })
        unconfirmed = null
        reconnectNow()
      }, 3000),
    }
  } else {
    // Offline for a moment (phones drop the connection in the background): keep the tap and send it on rejoin.
    queuedTaps.push({ sentenceId, at })
    toast('Saved. It goes out as soon as you’re back online.')
  }
  sentAt = Date.now()
  clearTimeout(sentTimer)
  sentTimer = setTimeout(render, SENT_STATE_MS + 50)
  if (sentenceId) toast('Marked this line. The speaker sees the count, never who.')
  render()
}

function closeSheet(): void {
  if (ask) ask = null
  else if (pollSheet && poll) pollSheet = false
  else catchup = null
  render()
}

function switchTab(next: 'live' | 'questions'): void {
  tab = next
  render()
  if (next === 'questions') (document.getElementById('askIn') as HTMLInputElement | null)?.focus()
  else scrollToEnd(true)
}

document.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest('button, .scrim') as HTMLElement | null
  if (!el) return
  if (el.id === 'join') return join()
  if (el.id === 'lost') return markLost()
  if (el.id === 'like') return markLike()
  if (el.id === 'undo') {
    if (send({ type: 'undo_lost' })) {
      sentAt = null
      toast('Taken back.')
      render()
    }
    return
  }
  if (el.classList.contains('cap')) {
    if (el.classList.contains('marked')) return toast('You marked this line.')
    return markLost(el.dataset.id)
  }
  if (el.dataset.answer && ask) {
    const answer = el.dataset.answer as ClarityAnswer
    if (send({ type: 'clarity', checkId: ask.checkId, answer })) {
      answered = answer
      const checkId = ask.checkId
      setTimeout(() => { if (ask?.checkId === checkId) closeSheet() }, 2500)
      render()
    }
    return
  }
  if (el.dataset.tab) return switchTab(el.dataset.tab as 'live' | 'questions')
  if (el.hasAttribute('data-notes')) {
    wantNotes = !wantNotes
    stored(`attune.notes.${talkId}`, wantNotes ? '1' : '0')
    el.setAttribute('aria-checked', String(wantNotes))
    return
  }
  if (el.hasAttribute('data-catchup')) {
    if (send({ type: 'catchup' })) {
      catchup = { lines: [], loading: true }
      render()
    }
    return
  }
  if (el.dataset.upvote) {
    send({ type: 'upvote', qid: el.dataset.upvote })
    return
  }
  if (el.hasAttribute('data-open-poll')) {
    pollSheet = true
    return render()
  }
  if (el.dataset.vote !== undefined && poll?.open) {
    const option = Number(el.dataset.vote)
    if (send({ type: 'vote', pollId: poll.id, option })) {
      const first = poll.myVote === null
      poll = { ...poll, myVote: option }
      if (first) toast('Vote sent. Results show when the poll closes.')
      render()
    }
    return
  }
  if (el.hasAttribute('data-close') || el.id === 'scrim') return closeSheet()
})

document.addEventListener('input', (e) => {
  if ((e.target as HTMLElement).id === 'askIn') updateComposer()
})

document.addEventListener('submit', (e) => {
  if ((e.target as HTMLElement).id !== 'askForm') return
  e.preventDefault()
  const input = document.getElementById('askIn') as HTMLInputElement
  const text = input.value.trim()
  if (text.length < 3 || asking) return
  if (send({ type: 'ask', text })) {
    asking = true
    updateComposer()
  }
})

document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (ask || pollSheet)) closeSheet() })

if (noTalk) {
  denied = NO_TALK
  render()
} else {
  render()
  connect()
}
