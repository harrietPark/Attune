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
import type { CheckState, ClientMessage, ServerMessage, SpeakerAction, TalkState, TrayItem } from '@attune/protocol'
import { Connection, serverUrl } from './connection'
import { toGesture, type Gesture } from './input'
import { FrameBuffer } from './mic'
import {
  H,
  STRIP,
  TRAY,
  W,
  checkCard,
  connectingScreen,
  endedScreen,
  liveScreen,
  lostCard,
  menuItems,
  menuScreen,
  readyScreen,
  resultText,
  stripText,
  type Screen,
  type SttState,
} from './screens'
import { renderTray } from './tray-image'

const TALK_ID = (import.meta.env.VITE_TALK_ID as string | undefined) || 'demo'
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

type Card = { kind: 'lost'; id: string } | { kind: 'check' } | null

let talk: TalkState | null = null
let stt: SttState = 'off'
let menuOpen = false
let connectDetail = `Talk "${TALK_ID}"`
let pageCreated = false
let shownSignature = ''
let micOn = false
let tray: TrayItem[] = []
let sel = 0
let card: Card = null
let check: CheckState | null = null
let result: string | null = null
let resultTimer: ReturnType<typeof setTimeout> | undefined
let trayOnPage = false
let trayShownKey = ''

const bridge = await waitForEvenAppBridge()
const conn = new Connection(serverUrl(TALK_ID), {
  onOpen: () => {
    log('connected')
    conn.send({ type: 'hello', role: 'speaker' })
  },
  onClose: (wait) => {
    connectDetail = `Reconnecting in ${Math.round(wait / 1000)} s…`
    void setMic(false)
    void render()
  },
  onMessage: (m) => onServer(m),
})
const frames = new FrameBuffer((f) => conn.sendBinary(f))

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
  if (!talk || !conn.isOpen) return connectingScreen(connectDetail)
  if (menuOpen && (talk.status === 'live' || talk.status === 'paused')) return menuScreen(talk)
  if (talk.status === 'ready') return readyScreen(talk)
  if (talk.status === 'ended') return endedScreen(talk)
  if (talk.status === 'live' && card) {
    if (card.kind === 'check' && check?.open) return checkCard(talk, check)
    if (card.kind === 'lost') {
      const id = card.id
      const item = tray.find((t) => t.id === id)
      if (item) return item.checking && check?.open ? checkCard(talk, check) : lostCard(talk, item)
    }
    card = null // the signal went away (stale or handled) while its card was open
  }
  return liveScreen(talk, stt, tray, result)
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
  if (!pageCreated || !talk || !conn.isOpen || talk.status === 'ready' || talk.status === 'ended') return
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
    const key = JSON.stringify([tray.map((t) => [t.id, t.count, t.checking]), sel])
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
      const selectedId = tray[sel]?.id
      if (m.items.length > tray.length) log(`tray: ${m.items.map((t) => `${t.topic} ${t.count}`).join(' · ')}`)
      tray = m.items
      const i = tray.findIndex((t) => t.id === selectedId)
      sel = i >= 0 ? i : 0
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
  conn.send(msg)
}

const act = (action: SpeakerAction) => send({ type: 'action', action })

// ---- microphone -------------------------------------------------------------------

async function setMic(on: boolean): Promise<void> {
  if (on === micOn) return
  micOn = on
  if (!on) frames.flush()
  if (!MIC_SOURCE) return log(`mic ${on ? 'on' : 'off'} skipped (VITE_MIC=off)`)
  const ok = await call(on ? 'mic on' : 'mic off', () => bridge.audioControl(on, on ? MIC_SOURCE : undefined))
  log(`mic ${on ? 'on' : 'off'} (${ok ? 'ok' : 'failed'})`)
}

// ---- input --------------------------------------------------------------------------

function onGesture(g: Gesture): void {
  if (g.kind === 'audio') {
    if (micOn) frames.push(g.pcm)
    return
  }
  if (g.kind === 'exit') {
    void setMic(false)
    conn.stop()
    return
  }
  if (g.kind === 'foreground') {
    shownSignature = ''
    void render()
    return
  }
  if (g.kind === 'background') return
  if (!talk || !conn.isOpen) return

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
  // A card is open: tap acts on it, double tap goes back to the empty lens.
  if (card) {
    if (g.kind === 'double') card = null
    else if (g.kind === 'tap' && card.kind === 'lost') send({ type: 'send_check', spanId: card.id })
    else if (g.kind === 'tap' && card.kind === 'check') { send({ type: 'close_check' }); card = null }
    void render()
    return
  }
  if (g.kind === 'double') {
    menuOpen = true
    void render()
  } else if (g.kind === 'swipe' && tray.length > 1) {
    sel = (sel + (g.dir === 'down' ? 1 : -1) + tray.length) % tray.length
    void pushTray(false)
  } else if (g.kind === 'tap' && tray.length > 0) {
    const item = tray[Math.min(sel, tray.length - 1)]
    if (item.checking && check?.open) card = { kind: 'check' }
    else {
      card = { kind: 'lost', id: item.id }
      send({ type: 'open_item', id: item.id })
    }
    void render()
  }
}

bridge.onEvenHubEvent((ev) => {
  const g = toGesture(ev)
  if (g) onGesture(g)
})

// ---- start --------------------------------------------------------------------------

log(`server ${serverUrl(TALK_ID)}`)
await render()
conn.start()
setInterval(() => { if (talk?.status === 'live') void updateStrip() }, 1000)
