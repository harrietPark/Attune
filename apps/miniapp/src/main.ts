// Attune Mini App for attendees: join, read live captions, tap "Didn't get that", answer the
// speaker's "Is that clearer now?". Plain DOM, styled by Telegram's theme variables.
import {
  QUESTION_MAX_CHARS,
  SENT_STATE_MS,
  formatClock,
  type PollView,
  type QuestionView,
  type ClarityAnswer,
  type ClientMessage,
  type MyMark,
  type Sentence,
  type ServerMessage,
  type TalkState,
} from '@attune/protocol'
import { attentionFeel, doneFeel, initData, initTelegram, inTelegram, mainButton, onActivated, startParam, tapFeel } from './telegram'

initTelegram()

const TALK_RE = /^[a-zA-Z0-9_-]{1,40}$/
const fromUrl = new URLSearchParams(location.search).get('talk')
const talkId = [startParam(), fromUrl].find((t): t is string => !!t && TALK_RE.test(t)) ?? 'demo'

const $ = (id: string) => document.getElementById(id)!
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
    if (e.code === 4001) return render()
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
setInterval(() => {
  if (document.visibilityState !== 'visible' || denied) return
  if (ws?.readyState === WebSocket.OPEN && Date.now() - lastPong > 30_000) return reconnectNow()
  if (ws?.readyState === WebSocket.OPEN) ws.send(PING)
  else if (!ws) rejoinIfNeeded()
}, 10_000)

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
        attentionFeel()
      }
      if (before?.open && poll && !poll.open) toast('Poll closed: results are in.')
      if (before?.open && !poll) {
        pollSheet = false
        toast('The speaker cancelled the poll.')
      }
      break
    }
    case 'ask_clarity':
      ask = { checkId: m.checkId, topic: m.topic, quote: m.quote }
      answered = null
      attentionFeel()
      break
    case 'clarity_closed':
      if (ask?.checkId === m.checkId) {
        if (!answered) toast('The speaker moved on.')
        ask = null
      }
      break
    case 'error':
      if (unconfirmed) { clearTimeout(unconfirmed.timer); unconfirmed = null }
      if (/Open Attune from Telegram/.test(m.message)) denied = m.message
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
  if (!joined) return 'join'
  if (talk.status === 'ready') return 'ready'
  if (talk.status === 'ended') return 'ended'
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
      return `<div class="card"><span class="t">Open Attune in Telegram</span>
        <span>${esc(denied ?? '')}</span>
        <span class="hint">Scan the QR on the slides or tap the link the speaker shared.</span></div>`
    case 'connecting':
      return `<div class="card"><span class="hint">Joining the talk…</span></div>`
    case 'join':
      return `
        <div class="card"><span class="lbl">${talk?.status === 'live' ? 'Live now' : talk?.status === 'paused' ? 'Paused' : 'Talk'}</span>
          <span class="t">${esc(talk?.title ?? '')}</span><span class="hint">${peopleHere(talk?.people ?? 0)}</span></div>
        <div class="card"><span>Didn’t get something? Tap <b>Didn’t get that</b> once.</span>
          <span class="hint">The speaker sees how many people got lost and at which sentence, never who.</span></div>
        <div class="card"><span>Live captions while the talk runs.</span>
          <span class="hint">Recording starts only when the speaker starts the talk. Audio is never stored.</span></div>
        ${guest ? '<div class="card"><span class="hint">Browser preview: you joined as a guest. In Telegram you join with one tap.</span></div>' : ''}
        <button type="button" class="primary" id="join">Join</button>`
    case 'ready':
      return `<div id="pinned" class="pinned"></div><div class="card"><span class="lbl">Starts soon</span><span class="t">The speaker hasn’t started yet.</span>
        <span class="hint">Nothing is recorded before the talk starts. Live captions will appear here.</span></div>
        <div class="card"><span>Have a question already? It’s anonymous.</span><button type="button" class="linkish" data-tab="questions">Ask it now →</button></div>`
    case 'ended':
      return `<div class="card"><span class="lbl">Ended</span><span class="t">Thanks for joining.</span>
        <span class="hint">Recording stopped and the audio was never stored.</span></div>`
    case 'live':
      return `<div id="pinned" class="pinned"></div><div class="caps" id="caps"><div class="caps-hint">Live captions · tap the exact line you didn’t get</div>
        <div class="empty" id="empty">Captions appear here as the speaker talks.</div></div>
        <div class="partial" id="partial" aria-live="off"></div>`
  }
}

// ---- questions and polls -------------------------------------------------------------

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
  return q.status === 'seen' ? '<span class="qstat">✓✓ Seen by the speaker</span>' : '<span class="qstat">✓ Sent · waiting for the speaker</span>'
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
          aria-label="Upvote: ${esc(q.text)}">▲<span>${q.votes}</span></button>
        <div class="qtext"><span>${esc(q.text)}</span>${statusLine(q)}${q.mine ? '<span class="badge">Yours</span>' : ''}</div>
      </div>`).join('')
    : '<div class="card"><span class="hint">No questions yet. Ask one below: nobody sees who asked, not even the speaker.</span></div>'
}

function pollBars(p: PollView): string {
  const total = p.total || 0
  const max = Math.max(...(p.votes ?? [0]))
  return p.options.map((o, i) => {
    const n = p.votes?.[i] ?? 0
    const pct = total ? Math.round((n / total) * 100) : 0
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
  const key = JSON.stringify([answeringQ?.id, answeringQ?.text, poll])
  if (key === pinnedKey && el.childElementCount) return
  pinnedKey = key
  let h = ''
  if (answeringQ) h += `<div class="banner"><span class="badge now">Answering now</span><span>${esc(answeringQ.text)}</span></div>`
  if (poll?.open) {
    h += `<div class="card"><span class="lbl">Poll · from the speaker</span><span class="t">${esc(poll.question)}</span>
      <span class="hint">${poll.myVote === null ? 'Your vote is anonymous.' : 'You voted. Results show when the poll closes.'}</span>
      <button type="button" class="primary" data-open-poll>${poll.myVote === null ? 'Vote' : 'Change vote'}</button></div>`
  } else if (poll) {
    h += `<div class="card"><span class="lbl">Poll closed · ${poll.total ?? 0} votes</span><span class="t">${esc(poll.question)}</span>${pollBars(poll)}</div>`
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
  count.textContent = questionsLeft === 0 ? 'You’ve asked 3 questions in this talk.' : `${input.value.length} / ${QUESTION_MAX_CHARS} · ${questionsLeft} left`
}

function peopleHere(n: number): string {
  return `${n} ${n === 1 ? 'person' : 'people'} here`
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
        <button type="submit" id="askSend" aria-label="Send question" disabled>↑</button></form><div class="ccount" id="askCount"></div>`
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
    html = `<div class="sent"><div class="state" role="status"><i aria-hidden="true">✓</i>${label}</div>
      <button type="button" class="undo" id="undo">Undo</button></div>`
  } else {
    key = 'idle'
    html = `<div class="rx"><button type="button" class="lost" id="lost">Didn’t get that <small>· anonymous</small></button>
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
    h += `<span class="lbl">From the speaker · only to people who didn’t get it</span>
      <span class="t" id="sheetTitle">Is that clearer now?</span>
      ${ask.quote ? `<div class="quote"><span class="hint">You got lost at</span><br>${esc(ask.quote)}</div>` : ''}
      <div class="two"><button type="button" class="big yes" data-answer="clearer">Clearer</button>
      <button type="button" class="big" data-answer="still_lost">Still lost</button></div>
      <span class="hint">Anonymous. The speaker sees only the count.</span>`
  } else if (answered === 'clearer') {
    h += `<span class="t" id="sheetTitle">Thanks. Glad it helped.</span><span class="hint">The speaker sees only the count.</span>
      <button type="button" class="primary" data-close>Done</button>`
  } else {
    h += `<span class="t" id="sheetTitle">Thanks. The speaker can see some people are still lost.</span>
      <span class="hint">Anonymous. The speaker sees only the count.</span>
      <button type="button" class="primary" data-close>Done</button>`
  }
  sheet.innerHTML = h
  sheet.hidden = false
  $('scrim').hidden = false
  sheet.querySelector('button')?.focus({ preventScroll: true })
}

function renderPollSheet(sheet: HTMLElement, p: PollView): void {
  const key = `poll:${JSON.stringify(p)}`
  if (sheet.dataset.key === key) return
  sheet.dataset.key = key
  let h = '<div class="grab" aria-hidden="true"></div>'
  if (p.open) {
    h += `<span class="lbl">Poll · from the speaker</span><span class="t" id="sheetTitle">${esc(p.question)}</span>` +
      p.options.map((o, i) => `<button type="button" class="opt" data-vote="${i}" aria-pressed="${p.myVote === i}"><i aria-hidden="true"></i>${esc(o)}</button>`).join('') +
      `<span class="hint">${p.myVote === null ? 'Tap an option to vote. Nobody sees what you picked.' : 'Thanks. Results show when the poll closes. You can still change your vote.'}</span>`
  } else {
    h += `<span class="lbl">Poll closed · ${p.total ?? 0} votes</span><span class="t" id="sheetTitle">${esc(p.question)}</span>${pollBars(p)}`
  }
  h += '<button type="button" class="primary" data-close>Done</button>'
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
  tapFeel()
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
  tapFeel()
  sentAt = Date.now()
  clearTimeout(sentTimer)
  sentTimer = setTimeout(render, SENT_STATE_MS + 50)
  if (sentenceId) toast('Marked this line. The speaker sees the count, never who.')
  render()
}

function closeSheet(): void {
  if (ask) ask = null
  else pollSheet = false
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
      doneFeel()
      const checkId = ask.checkId
      setTimeout(() => { if (ask?.checkId === checkId) closeSheet() }, 2500)
      render()
    }
    return
  }
  if (el.dataset.tab) return switchTab(el.dataset.tab as 'live' | 'questions')
  if (el.dataset.upvote) {
    if (send({ type: 'upvote', qid: el.dataset.upvote })) tapFeel()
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
      tapFeel()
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

render()
connect()
