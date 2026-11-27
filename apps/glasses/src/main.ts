// Attune glasses app (speaker): ready → tap to start → live strip and mic; the tray shows confusion
// signals (swipe moves the box, tap opens it); a card shows who got lost and where; a tap asks only
// them "Is that clearer now?"; live counts; tap done → one result line.
import {
  AudioInputSource,
  CreateStartUpPageContainer,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ListContainerProperty,
  ListItemContainerProperty,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import type { CheckState, ClientMessage, PollState, Recap, ServerMessage, SpeakerAction, TalkState, TrayItem } from '@attune/protocol'
import { Connection, pairStart, pairStatus, serverUrl, speakerTalk } from './connection'
import { toGesture, type Gesture } from './input'
import { FrameBuffer } from './mic'
import {
  H,
  STRIP,
  answeringCard,
  listeningCard,
  pollDraftCard,
  pollLiveCard,
  pollResultText,
  questionCard,
  TRAY,
  W,
  checkCard,
  connectingScreen,
  endedScreen,
  liveScreen,
  lostCard,
  menuItems,
  menuScreen,
  noTalkScreen,
  pairingScreen,
  readyScreen,
  resultText,
  setGoodPoints,
  stripText,
  type Screen,
  type SttState,
} from './screens'
import { renderTray } from './tray-image'

/**
 * A fixed talk skips Telegram pairing. Not set: "demo" in local dev, pairing in a packaged build.
 * Set but empty (VITE_TALK_ID=): pairing, e.g. against the deployed server.
 */
const RAW_TALK = import.meta.env.VITE_TALK_ID as string | undefined
const FIXED_TALK = RAW_TALK === undefined ? (import.meta.env.DEV ? 'demo' : null) : RAW_TALK.trim() || null
const TOKEN_KEY = 'attune.device'
const MIC_MODE = (import.meta.env.VITE_MIC as string | undefined) ?? 'glasses'
/** `off` skips the microphone (UI tests in the simulator without a mic permission prompt). */
const MIC_SOURCE = MIC_MODE === 'off' ? null : MIC_MODE === 'phone' ? AudioInputSource.Phone : AudioInputSource.Glasses
const RESULT_MS = 6000

// ---- phone-side log (the Even app shows this page on the phone) ------------------

const logEl = document.getElementById('log')
function log(msg: string): void {
  console.log(`[attune] ${msg}`)
  if (logEl) logEl.textContent = `${new Date().toLocaleTimeString()}  ${msg}\n${logEl.textContent ?? ''}`.slice(0, 4000)
}

// ---- state ---------------------------------------------------------------------

type Card =
  | { kind: 'lost'; id: string }
  | { kind: 'check' }
  | { kind: 'question'; index: number }
  | { kind: 'answering'; qid: string }
  | { kind: 'poll'; id: string }
  | { kind: 'poll_live' }
  | { kind: 'listening' }
  | null
/** Before a talk is open: waiting for a pairing code to be sent, or for the speaker's first talk. */
type Setup = { kind: 'pairing'; code: string; bot: string } | { kind: 'no_talk'; bot: string } | null

let talk: TalkState | null = null
let stt: SttState = 'off'
let menuOpen = false
let connectDetail = 'Starting…'
let setup: Setup = null
let conn: Connection | null = null
let deviceToken: string | null = null
/** Tap on the pairing screen: show a fresh code. */
let newCodeRequested = false
/** Tap on the "no talk yet" screen: forget this Telegram and pair another one. */
let repairRequested = false
let pageCreated = false
let shownSignature = ''
let micOn = false
let tray: TrayItem[] = []
let sel = 0
let card: Card = null
let check: CheckState | null = null
let pollLive: PollState | null = null
let recap: Recap | null = null
let pollListening = false
let result: string | null = null
let resultTimer: ReturnType<typeof setTimeout> | undefined
let trayOnPage = false
/** The box jumps to a new poll suggestion (it expires soon) unless the speaker is moving it right now. */
let lastSwipeAt = 0
let trayShownKey = ''

const bridge = await waitForEvenAppBridge()
const frames = new FrameBuffer((f) => conn?.sendBinary(f))

function openTalk(talkId: string): void {
  setup = null
  connectDetail = 'Connecting to your talk…'
  log(`talk ${talkId} · ${serverUrl(talkId)}`)
  const c = new Connection(serverUrl(talkId), {
    onOpen: () => {
      log('connected')
      c.send({ type: 'hello', role: 'speaker', ...(deviceToken ? { deviceToken } : {}) })
    },
    onClose: (wait) => {
      connectDetail = `Reconnecting in ${Math.round(wait / 1000)} s…`
      void setMic(false)
      void render()
    },
    onRefused: (code) => {
      log(`server refused these glasses (${code}); pairing again`)
      conn = null
      talk = null
      void setMic(false)
      void forgetToken().then(boot)
    },
    onMessage: (m) => onServer(m),
  })
  conn = c
  c.start()
  void render()
}

// ---- bridge calls: one at a time, each with a time cap (official guidance) ---------

// The simulator applies rebuilds and text updates but often never answers them, so the cap is short
// and repeated timeouts are logged once per label. Check acknowledgements on a real G2.
let chain: Promise<unknown> = Promise.resolve()
const timedOut = new Set<string>()
function call<T>(label: string, fn: () => Promise<T>, ms = 2500): Promise<T | undefined> {
  const run = chain.then(() =>
    Promise.race([
      fn(),
      new Promise<undefined>((resolve) => setTimeout(() => {
        if (!timedOut.has(label)) log(`${label}: no answer within ${ms} ms (logged once)`)
        timedOut.add(label)
        resolve(undefined)
      }, ms)),
    ]),
  )
  chain = run.catch(() => undefined)
  return run.catch((e) => { log(`${label} failed: ${String(e)}`); return undefined })
}

// ---- rendering ---------------------------------------------------------------------

function currentScreen(): Screen {
  if (setup?.kind === 'pairing') return pairingScreen(setup.code, setup.bot)
  if (setup?.kind === 'no_talk') return noTalkScreen(setup.bot)
  if (!talk || !conn?.isOpen) return connectingScreen(connectDetail)
  if (menuOpen && (talk.status === 'live' || talk.status === 'paused')) return menuScreen(talk)
  if (talk.status === 'ready') return readyScreen(talk)
  if (talk.status === 'ended') return endedScreen(talk, recap)
  if (talk.status === 'live' && card) {
    const screen = cardScreen(talk, card)
    if (screen) return screen
    card = null // what the card showed went away (stale, handled, expired) while it was open
  }
  return liveScreen(talk, stt, tray, result)
}

function questionsItem() {
  return tray.find((t) => t.kind === 'questions')
}

function cardScreen(talk: TalkState, c: NonNullable<Card>): Screen | null {
  switch (c.kind) {
    case 'check':
      return check?.open ? checkCard(talk, check) : null
    case 'lost': {
      const item = tray.find((t) => t.id === c.id)
      if (item?.kind !== 'lost') return null
      return item.checking && check?.open ? checkCard(talk, check) : lostCard(talk, item)
    }
    case 'question': {
      const list = questionsItem()?.list ?? []
      if (!list.length) return null
      const i = Math.min(c.index, list.length - 1)
      return questionCard(talk, list[i], i, list.length)
    }
    case 'answering': {
      const q = questionsItem()?.list.find((x) => x.id === c.qid)
      return q ? answeringCard(talk, q) : null
    }
    case 'poll': {
      const item = tray.find((t) => t.id === c.id)
      return item?.kind === 'poll' ? pollDraftCard(talk, item) : null
    }
    case 'poll_live':
      return pollLive?.open ? pollLiveCard(talk, pollLive) : null
    case 'listening':
      return pollListening ? listeningCard(talk) : null
  }
}

/** Everything except the strip text, which is updated in place. */
function signature(s: Screen): string {
  return JSON.stringify({ ...s, texts: s.texts.map((t) => (t.id === STRIP.id ? { ...t, text: '' } : t)) })
}

function toContainers(s: Screen) {
  const textObject: TextContainerProperty[] = []
  let nextId = 1
  if (!s.list) {
    textObject.push(new TextContainerProperty({
      xPosition: 0, yPosition: 0, width: W, height: H, containerID: nextId, containerName: 'capture',
      content: ' ', isEventCapture: 1, borderWidth: 0, borderColor: 0, paddingLength: 0,
    }))
    nextId++
  }
  for (const t of s.texts) {
    const id = t.id ?? nextId++
    textObject.push(new TextContainerProperty({
      xPosition: t.x, yPosition: t.y, width: t.w, height: t.h, containerID: id, containerName: t.name ?? `t${id}`,
      content: t.text, isEventCapture: 0, borderWidth: t.border?.width ?? 0, borderColor: t.border?.color ?? 0,
      borderRadius: t.border?.radius ?? 0, paddingLength: t.pad ?? 0, ...(t.color !== undefined ? { textColor: t.color } : {}),
    }))
  }
  const listObject = s.list
    ? [new ListContainerProperty({
        xPosition: s.list.x, yPosition: s.list.y, width: s.list.w, height: s.list.h, containerID: 40, containerName: 'list',
        isEventCapture: 1, borderWidth: 0, borderColor: 0, paddingLength: 0,
        itemContainer: new ListItemContainerProperty({ itemCount: s.list.items.length, itemWidth: 0, isItemSelectBorderEn: 1, itemName: s.list.items }),
      })]
    : []
  const imageObject = (s.images ?? []).map((im) => new ImageContainerProperty({
    xPosition: im.x, yPosition: im.y, width: im.w, height: im.h, containerID: im.id, containerName: im.name,
  }))
  return { containerTotalNum: textObject.length + listObject.length + imageObject.length, textObject, listObject, imageObject }
}

async function render(): Promise<void> {
  const s = currentScreen()
  const sig = signature(s)
  if (sig === shownSignature) {
    await updateStrip()
    return pushTray(false)
  }
  shownSignature = sig
  const containers = toContainers(s)
  trayOnPage = !!s.images?.some((im) => im.id === TRAY.id)
  if (!pageCreated) {
    // Official rule: create the start-up page exactly once; every later screen is a rebuild.
    // The host can take several seconds to answer the first create, so it gets a longer cap.
    pageCreated = true
    const t0 = Date.now()
    const r = await call('create page', () => bridge.createStartUpPageContainer(new CreateStartUpPageContainer(containers)), 20_000)
    log(`create page → ${r === StartUpPageCreateResult.success ? 'ok' : String(r)} in ${Date.now() - t0} ms`)
  } else {
    const t0 = Date.now()
    const ok = await call('rebuild page', () => bridge.rebuildPageContainer(new RebuildPageContainer(containers)))
    if (ok === false) { shownSignature = ''; log(`rebuild page refused after ${Date.now() - t0} ms`) }
  }
  // A rebuilt page starts with an empty image container: always send the tray again.
  return pushTray(true)
}

async function updateStrip(): Promise<void> {
  if (!pageCreated || !talk || !conn?.isOpen || talk.status === 'ready' || talk.status === 'ended') return
  await call('strip', () =>
    bridge.textContainerUpgrade(new TextContainerUpgrade({
      containerID: STRIP.id, containerName: STRIP.name, contentOffset: 0, contentLength: 0, content: stripText(talk!),
    })),
  )
}

/** Images go one at a time, in order; only when the tray's items or selection changed. */
let trayChain: Promise<void> = Promise.resolve()
function pushTray(force: boolean): Promise<void> {
  trayChain = trayChain.then(async () => {
    if (!trayOnPage) { trayShownKey = ''; return }
    const key = JSON.stringify([tray.map((t) => [t.id, t.kind === 'poll' ? 0 : t.count, t.kind === 'lost' && t.checking]), sel])
    if (!force && key === trayShownKey) return
    trayShownKey = key
    const imageData = await renderTray(tray, sel)
    const r = await call('tray image', () => bridge.updateImageRawData(new ImageRawDataUpdate({
      containerID: TRAY.id, containerName: TRAY.name, imageData,
    })))
    if (r !== undefined && String(r) !== 'success') log(`tray image → ${String(r)}`)
  }).catch((e) => log(`tray image failed: ${String(e)}`))
  return trayChain
}

// ---- server messages ----------------------------------------------------------------

function onServer(m: ServerMessage): void {
  switch (m.type) {
    case 'talk':
      talk = m.talk
      if (talk.status !== 'live' && talk.status !== 'paused') menuOpen = false
      if (talk.status !== 'live') card = null
      void setMic(talk.status === 'live')
      break
    case 'stt':
      stt = m.state
      log(`transcription: ${m.state}${m.detail ? ` (${m.detail})` : ''}`)
      break
    case 'tray': {
      // Said it again: the new suggestion replaces the "say it again" card.
      const fresh = m.items.find((t) => t.kind === 'poll')
      if (card?.kind === 'listening' && fresh) {
        card = { kind: 'poll', id: fresh.id }
        send({ type: 'open_item', id: fresh.id })
      }
      const known = new Set(tray.map((t) => t.id))
      const newPoll = m.items.find((t) => t.kind === 'poll' && !known.has(t.id))
      const selectedId = newPoll && Date.now() - lastSwipeAt > 5000 ? newPoll.id : tray[sel]?.id
      if (m.items.length > tray.length) log(`tray: ${m.items.map((t) => (t.kind === 'lost' ? `${t.topic} ${t.count}` : t.kind === 'poll' ? `poll "${t.question}"` : `questions ${t.count}`)).join(' · ')}`)
      tray = m.items
      const i = tray.findIndex((t) => t.id === selectedId)
      sel = i >= 0 ? i : 0
      break
    }
    case 'likes':
      setGoodPoints(m.recent)
      void updateStrip()
      break
    case 'recap':
      recap = m.recap
      log(`recap: lost ${m.recap.lost.length}, questions ${m.recap.questions.length}, polls ${m.recap.polls.length}`)
      break
    case 'poll_live': {
      const wasOpen = pollLive?.open
      if (m.poll && !m.poll.open && wasOpen) showResult(pollResultText(m.poll))
      pollLive = m.poll?.open ? m.poll : null
      pollListening = m.listening
      if (pollLive && (card?.kind === 'poll' || card?.kind === 'listening')) card = { kind: 'poll_live' }
      break
    }
    case 'check':
      if (m.check && !m.check.open) showResult(resultText(m.check))
      check = m.check?.open ? m.check : null
      if (check && card?.kind === 'lost' && card.id === check.spanId) card = { kind: 'check' }
      if (!check && card?.kind === 'check') card = null
      break
    case 'error':
      log(`server: ${m.message}`)
      break
    default:
      return
  }
  void render()
}

function showResult(text: string): void {
  log(`check done: ${text}`)
  result = text
  clearTimeout(resultTimer)
  resultTimer = setTimeout(() => { result = null; void render() }, RESULT_MS)
}

function send(msg: ClientMessage): void {
  if (msg.type === 'action') log(`→ ${msg.action}`)
  else log(`→ ${msg.type}`)
  conn?.send(msg)
}

const act = (action: SpeakerAction) => send({ type: 'action', action })

// ---- microphone -------------------------------------------------------------------

async function setMic(on: boolean): Promise<void> {
  if (on === micOn) return
  micOn = on
  if (!on) frames.flush()
  if (!MIC_SOURCE) return log(`mic ${on ? 'on' : 'off'} skipped (VITE_MIC=off)`)
  const label = on ? 'mic on' : 'mic off'
  let ok = await call(label, () => bridge.audioControl(on, on ? MIC_SOURCE : undefined))
  if (ok !== true && micOn === on) {
    // Refused or no answer: ask once more, this time naming the source as well.
    await sleep(800)
    ok = await call(`${label} retry`, () => bridge.audioControl(on, MIC_SOURCE))
  }
  log(`${label}: ${ok === true ? 'ok' : ok === false ? 'refused by the host' : 'no answer from the host'}`)
  if (!on) {
    // Whatever the host answered, check that the audio really stopped (it is never sent while micOn is false).
    strayAudio = 0
    setTimeout(() => { if (!micOn) log(strayAudio ? `mic still delivering audio after off (${strayAudio} chunks in 3 s); not sent` : 'mic is silent') }, 3000)
  }
}

let strayAudio = 0

// ---- input --------------------------------------------------------------------------

function onGesture(g: Gesture): void {
  if (g.kind === 'audio') {
    if (micOn) frames.push(g.pcm)
    else strayAudio++
    return
  }
  if (g.kind === 'exit') {
    void setMic(false)
    conn?.stop()
    return
  }
  if (g.kind === 'foreground') {
    shownSignature = ''
    void render()
    return
  }
  if (g.kind === 'background') return
  if (setup) {
    if (g.kind === 'double') void call('exit', () => bridge.shutDownPageContainer(1))
    else if (g.kind === 'tap' && setup.kind === 'pairing') newCodeRequested = true
    else if (g.kind === 'tap' && setup.kind === 'no_talk') repairRequested = true
    return
  }
  if (!talk || !conn?.isOpen) return

  if (menuOpen) {
    if (g.kind === 'double') menuOpen = false
    if (g.kind === 'list') {
      const item = menuItems(talk)[g.index]
      menuOpen = false
      if (item === 'Pause recording') act('pause')
      else if (item === 'Resume recording') act('resume')
      else if (item === 'End the talk') act('end_talk')
    }
    void render()
    return
  }

  switch (talk.status) {
    case 'ready':
      if (g.kind === 'tap') act('start_talk')
      else if (g.kind === 'double') void call('exit', () => bridge.shutDownPageContainer(1))
      break
    case 'live':
      onLiveGesture(g)
      break
    case 'paused':
      if (g.kind === 'tap') act('resume')
      else if (g.kind === 'double') { menuOpen = true; void render() }
      break
    case 'ended':
      if (g.kind === 'double') void call('exit', () => bridge.shutDownPageContainer(1))
      break
  }
}

function onLiveGesture(g: Gesture): void {
  // A card is open: tap acts on it, swipe moves within it, double tap goes back (or cancels).
  if (card) {
    onCardGesture(card, g)
    void render()
    return
  }
  if (g.kind === 'double') {
    menuOpen = true
    void render()
  } else if (g.kind === 'swipe' && tray.length > 1) {
    lastSwipeAt = Date.now()
    sel = (sel + (g.dir === 'down' ? 1 : -1) + tray.length) % tray.length
    void pushTray(false)
  } else if (g.kind === 'tap' && tray.length > 0) {
    openItem(tray[Math.min(sel, tray.length - 1)])
    void render()
  }
}

function openItem(item: TrayItem): void {
  if (item.kind === 'lost') {
    if (item.checking && check?.open) card = { kind: 'check' }
    else {
      card = { kind: 'lost', id: item.id }
      send({ type: 'open_item', id: item.id })
    }
  } else if (item.kind === 'poll') {
    card = { kind: 'poll', id: item.id }
    send({ type: 'open_item', id: item.id })
  } else {
    const answering = item.list.find((q) => q.status === 'answering')
    if (answering) card = { kind: 'answering', qid: answering.id }
    else {
      card = { kind: 'question', index: 0 }
      if (item.list[0]) send({ type: 'question_seen', qid: item.list[0].id })
    }
  }
}

function onCardGesture(c: NonNullable<Card>, g: Gesture): void {
  switch (c.kind) {
    case 'lost':
      if (g.kind === 'tap') send({ type: 'send_check', spanId: c.id })
      else if (g.kind === 'double') card = null
      return
    case 'check':
      if (g.kind === 'tap') { send({ type: 'close_check' }); card = null }
      else if (g.kind === 'double') card = null
      return
    case 'question': {
      const list = questionsItem()?.list ?? []
      const q = list[Math.min(c.index, list.length - 1)]
      if (g.kind === 'double' || !q) card = null
      else if (g.kind === 'tap') {
        send({ type: 'answering', qid: q.id })
        card = { kind: 'answering', qid: q.id }
      } else if (g.kind === 'swipe' && list.length > 1) {
        const index = (c.index + (g.dir === 'down' ? 1 : -1) + list.length) % list.length
        card = { kind: 'question', index }
        send({ type: 'question_seen', qid: list[index].id })
      }
      return
    }
    case 'answering':
      if (g.kind === 'tap') { send({ type: 'answered', qid: c.qid, done: true }); card = null }
      else if (g.kind === 'double') { send({ type: 'answered', qid: c.qid, done: false }); card = null }
      return
    case 'poll':
      if (g.kind === 'tap') send({ type: 'poll_start', id: c.id })
      else if (g.kind === 'swipe') { send({ type: 'poll_redo', id: c.id }); card = { kind: 'listening' }; pollListening = true }
      else if (g.kind === 'double') { send({ type: 'poll_ignore', id: c.id }); card = null }
      return
    case 'poll_live':
      if (g.kind === 'tap') { send({ type: 'poll_close' }); card = null }
      else if (g.kind === 'double') { send({ type: 'poll_cancel' }); card = null }
      return
    case 'listening':
      if (g.kind === 'double') card = null
      return
  }
}

bridge.onEvenHubEvent((ev) => {
  const g = toGesture(ev)
  if (g) onGesture(g)
})

// ---- pairing and the speaker's next talk -----------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// The pairing token lives in the Even app's storage (bridge). The simulator does not answer those calls,
// so the WebView's own localStorage is kept as a second copy.
function webStorage(value?: string | null): string | null {
  try {
    if (value === null) localStorage.removeItem(TOKEN_KEY)
    else if (value !== undefined) localStorage.setItem(TOKEN_KEY, value)
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

async function loadToken(): Promise<string | null> {
  const v = await call('read pairing', () => bridge.getLocalStorage(TOKEN_KEY), 3000)
  return (v ? String(v) : null) || webStorage()
}

async function saveToken(token: string): Promise<void> {
  deviceToken = token
  webStorage(token)
  await call('save pairing', () => bridge.setLocalStorage(TOKEN_KEY, token), 3000)
}

async function forgetToken(): Promise<void> {
  deviceToken = null
  webStorage(null)
  await call('forget pairing', () => bridge.setLocalStorage(TOKEN_KEY, ''), 3000)
}

function showPhoneLink(link: string | null): void {
  const el = document.getElementById('pair')
  if (!el) return
  el.hidden = !link
  const a = el.querySelector('a')
  if (a && link) a.href = link
}

/** Shows a 6-digit code until the speaker sends it to the bot (or taps the phone link). */
async function pair(): Promise<string> {
  for (;;) {
    const start = await pairStart().catch(() => null)
    if (!start?.body) {
      connectDetail = 'Can’t reach the Attune server. Retrying…'
      setup = null
      void render()
      await sleep(5000)
      continue
    }
    const p = start.body
    setup = { kind: 'pairing', code: p.code, bot: p.bot }
    showPhoneLink(p.link)
    log(`pairing code ${p.code} · send it to @${p.bot}`)
    void render()
    newCodeRequested = false
    while (Date.now() < p.expiresAt && !newCodeRequested) {
      await sleep(3000)
      const st = await pairStatus(p.nonce).catch(() => null)
      if (st?.body?.state === 'paired') {
        showPhoneLink(null)
        log('glasses connected to Telegram')
        return st.body.deviceToken
      }
      if (st?.body?.state === 'expired') break
    }
  }
}

/** Pairs if needed, waits for the speaker's next talk, then opens it. */
async function boot(): Promise<void> {
  if (FIXED_TALK) return openTalk(FIXED_TALK)
  deviceToken = deviceToken ?? (await loadToken())
  for (;;) {
    if (!deviceToken) await saveToken(await pair())
    const r = await speakerTalk(deviceToken!).catch(() => null)
    if (r?.status === 401) {
      await forgetToken()
      continue
    }
    if (r?.body?.talk) return openTalk(r.body.talk.id)
    if (r?.body) {
      if (setup?.kind !== 'no_talk') log('paired; waiting for a talk (/new in Telegram)')
      setup = { kind: 'no_talk', bot: r.body.bot }
    } else {
      setup = null
      connectDetail = 'Can’t reach the Attune server. Retrying…'
    }
    void render()
    for (let i = 0; i < 8 && !repairRequested; i++) await sleep(1000)
    if (repairRequested) {
      repairRequested = false
      log('forgetting this Telegram; pairing again')
      await forgetToken()
    }
  }
}

// ---- start --------------------------------------------------------------------------

await render()
void boot()
setInterval(() => { if (talk?.status === 'live') void updateStrip() }, 1000)
