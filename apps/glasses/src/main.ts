// Attune glasses app (speaker). Phase 0: connect → ready → tap to start → live strip, menu, mic → server.
import {
  AudioInputSource,
  CreateStartUpPageContainer,
  ListContainerProperty,
  ListItemContainerProperty,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import type { ServerMessage, SpeakerAction, TalkState } from '@attune/protocol'
import { Connection, serverUrl } from './connection'
import { toGesture, type Gesture } from './input'
import { FrameBuffer } from './mic'
import {
  H,
  STRIP,
  W,
  connectingScreen,
  endedScreen,
  liveScreen,
  menuItems,
  menuScreen,
  readyScreen,
  stripText,
  type Screen,
  type SttState,
} from './screens'

const TALK_ID = (import.meta.env.VITE_TALK_ID as string | undefined) || 'demo'
const MIC_MODE = (import.meta.env.VITE_MIC as string | undefined) ?? 'glasses'
/** `off` skips the microphone (UI tests in the simulator without a mic permission prompt). */
const MIC_SOURCE = MIC_MODE === 'off' ? null : MIC_MODE === 'phone' ? AudioInputSource.Phone : AudioInputSource.Glasses

// ---- phone-side log (the Even app shows this page on the phone) ------------------

const logEl = document.getElementById('log')
function log(msg: string): void {
  console.log(`[attune] ${msg}`)
  if (logEl) logEl.textContent = `${new Date().toLocaleTimeString()}  ${msg}\n${logEl.textContent ?? ''}`.slice(0, 4000)
}

// ---- state ---------------------------------------------------------------------

let talk: TalkState | null = null
let stt: SttState = 'off'
let menuOpen = false
let connectDetail = `Talk "${TALK_ID}"`
let pageCreated = false
let shownSignature = ''
let micOn = false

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
  return liveScreen(talk, stt)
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
  return { containerTotalNum: textObject.length + listObject.length, textObject, listObject, imageObject: [] }
}

async function render(): Promise<void> {
  const s = currentScreen()
  const sig = signature(s)
  if (sig === shownSignature) return updateStrip()
  shownSignature = sig
  const containers = toContainers(s)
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
}

async function updateStrip(): Promise<void> {
  if (!pageCreated || !talk || !conn.isOpen || talk.status === 'ready' || talk.status === 'ended') return
  await call('strip', () =>
    bridge.textContainerUpgrade(new TextContainerUpgrade({
      containerID: STRIP.id, containerName: STRIP.name, contentOffset: 0, contentLength: 0, content: stripText(talk!),
    })),
  )
}

// ---- server messages ----------------------------------------------------------------

function onServer(m: ServerMessage): void {
  switch (m.type) {
    case 'talk':
      talk = m.talk
      if (talk.status !== 'live' && talk.status !== 'paused') menuOpen = false
      void setMic(talk.status === 'live')
      break
    case 'stt':
      stt = m.state
      log(`transcription: ${m.state}${m.detail ? ` (${m.detail})` : ''}`)
      break
    case 'error':
      log(`server: ${m.message}`)
      break
    default:
      return
  }
  void render()
}

function act(action: SpeakerAction): void {
  log(`→ ${action}`)
  conn.send({ type: 'action', action })
}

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
      if (g.kind === 'double') { menuOpen = true; void render() }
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

bridge.onEvenHubEvent((ev) => {
  const g = toGesture(ev)
  if (g) onGesture(g)
})

// ---- start --------------------------------------------------------------------------

log(`server ${serverUrl(TALK_ID)}`)
await render()
conn.start()
setInterval(() => { if (talk?.status === 'live') void updateStrip() }, 1000)
