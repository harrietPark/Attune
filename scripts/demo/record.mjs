// Records the demo: every role plays itself against a real server, and a headless Chrome films the stage
// (lens on the left, two attendee phones on the right) into recordings/attune-demo-<time>.mp4.
//
//   speaker in Telegram  → updates posted to our own bot webhook (/new, the pairing code)
//   speaker's glasses    → the Even Hub simulator running apps/glasses, driven through its automation API
//   speaker's voice      → ElevenLabs when ELEVENLABS_API_KEY is set, else macOS `say`, or your own recordings
//                          (--voice-dir), streamed like the G2 mic
//   two attendee phones  → the real Mini App with signed Telegram initData, tapped with real clicks
//   21 more attendees    → WebSockets with signed initData
//
// Before you run it:
//   1. glasses dev server against the same server, in pairing mode, mic off:
//        VITE_TALK_ID= VITE_MIC=off VITE_SERVER_URL=https://attune-dev.<account>.workers.dev npm run dev
//   2. the simulator with its automation API, on the pairing screen:   npm run sim
//   3. npm run demo:record -- --url https://attune-dev.<account>.workers.dev
//
// Voice:   ELEVENLABS_API_KEY in apps/server/.dev.vars, .env or the environment → ElevenLabs
//          --voice-id <ElevenLabs voice id>  --model eleven_multilingual_v2  --tts say|elevenlabs
//          --voice Samantha (macOS voice for --tts say)  --voice-dir <folder of 01.wav, 02.wav…>
//          --voice-only (make the clips into recordings/voice-<time>/ and stop, to listen first)
// Other:   --sim http://127.0.0.1:9898  --people 23  --keep-frames  --chrome <path>
// Needs macOS (say, afconvert, swift), Google Chrome, and apps/server/.dev.vars (bot token, webhook secret).
import WebSocket from 'ws'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, createHmac, randomInt } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const argv = process.argv.slice(2)
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d }
const flag = (n) => argv.includes(`--${n}`)
const base = arg('url', 'http://localhost:8787').replace(/\/$/, '')
const wsBase = base.replace(/^http/, 'ws')
const appBase = arg('app', `${base}/app/`)
const sim = arg('sim', 'http://127.0.0.1:9898').replace(/\/$/, '')
const chromePath = arg('chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
const voice = arg('voice', 'Samantha')
const voiceDir = arg('voice-dir')
const voiceId = arg('voice-id', 'JBFqnCBsd6RMkjVDRZzb')
const ttsModel = arg('model', 'eleven_multilingual_v2')
const people = Number(arg('people', '23'))
const vars = Object.fromEntries(readFileSync(join(root, 'apps/server/.dev.vars'), 'utf8').split('\n')
  .filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]))
const dotEnv = existsSync(join(root, '.env')) ? Object.fromEntries(readFileSync(join(root, '.env'), 'utf8').split('\n')
  .filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])) : {}
const elevenKey = process.env.ELEVENLABS_API_KEY || vars.ELEVENLABS_API_KEY || dotEnv.ELEVENLABS_API_KEY
const tts = arg('tts', elevenKey ? 'elevenlabs' : 'say')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
const work = join(tmpdir(), `attune-demo-${stamp}`)
const outDir = join(root, 'recordings')
mkdirSync(join(work, 'frames'), { recursive: true })
mkdirSync(join(work, 'voice'), { recursive: true })
mkdirSync(outDir, { recursive: true })
let t0 = Date.now()
const log = (msg) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${msg}`)

// ---- the talk the speaker gives (and the subtitles) -------------------------------------------------
const TITLE = 'Pricing that scales'
const LINES = {
  s1: 'Thanks for coming. Today is about pricing that scales.',
  s2: 'Most teams start small, three or four people.',
  s3: 'So we price per seat, not per room. Teams under ten seats are free.',
  s4: 'Above that, it is eight dollars a seat each month, billed on the peak seat count of the cycle.',
  s5: 'We count seats once a month, not every day.',
  s6: 'Let me put that another way.',
  s7: 'We look at your busiest day of the month. If twelve people used it that day, you pay for twelve seats: ninety six dollars.',
  s8: 'Okay, quick question for you.',
  s9: 'Which pricing do you prefer, per seat or per team?',
  s10: 'Good question. Yes, nonprofits get half off, on every plan.',
  s11: 'That is all from me. Thank you!',
}

// ---- helpers: Telegram webhook, signed initData, server ------------------------------------------
async function http(path, init = {}) {
  const res = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(10_000) })
  return { status: res.status, body: (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : null }
}
const speakerId = 990_000_000 + randomInt(9_000_000)
const botMessage = (text) => http('/telegram/webhook', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': vars.TELEGRAM_WEBHOOK_SECRET },
  body: JSON.stringify({ message: { message_id: 1, chat: { id: speakerId, type: 'private' }, from: { id: speakerId, first_name: 'Speaker' }, text } }),
})
function initDataFor(id, name, talk) {
  const f = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name, language_code: 'en' }), start_param: talk }
  const dcs = Object.keys(f).sort().map((k) => `${k}=${f[k]}`).join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(vars.TELEGRAM_BOT_TOKEN).digest()
  return new URLSearchParams({ ...f, hash: createHmac('sha256', secret).update(dcs).digest('hex') }).toString()
}
async function simFetch(path, init) {
  return fetch(`${sim}${path}`, { ...init, signal: AbortSignal.timeout(5000) })
}

// ---- voice: one clip per line, so the speech can wait for the speaker's taps -----------------------
/** ElevenLabs text-to-speech, cached in scripts/audio/elevenlabs (git-ignored) so re-takes cost nothing. */
async function eleven(text, prev, next) {
  if (!elevenKey) throw new Error('ELEVENLABS_API_KEY is not set (apps/server/.dev.vars, .env or the environment)')
  const cache = join(root, 'scripts', 'audio', 'elevenlabs')
  mkdirSync(cache, { recursive: true })
  const id = createHash('sha256').update(JSON.stringify([voiceId, ttsModel, prev, text, next])).digest('hex').slice(0, 16)
  const file = join(cache, `${id}.mp3`)
  if (existsSync(file)) return file
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': elevenKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model_id: ttsModel, ...(prev ? { previous_text: prev } : {}), ...(next ? { next_text: next } : {}) }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 300)}`)
  writeFileSync(file, Buffer.from(await res.arrayBuffer()))
  return file
}
const voiceOut = flag('voice-only') ? join(outDir, `voice-${stamp}`) : join(work, 'voice')
mkdirSync(voiceOut, { recursive: true })
const clips = {}
const keys = Object.keys(LINES)
for (const [i, k] of keys.entries()) {
  const n = String(i + 1).padStart(2, '0')
  const own = voiceDir ? ['wav', 'm4a', 'mp3', 'aiff'].map((e) => join(voiceDir, `${n}.${e}`)).find(existsSync) : null
  let hi = own
  if (!hi && tts === 'elevenlabs') hi = await eleven(LINES[k], LINES[keys[i - 1]], LINES[keys[i + 1]])
  if (!hi) { hi = join(voiceOut, `${n}.aiff`); execFileSync('say', ['-v', voice, '-o', hi, LINES[k]]) }
  const pcmPath = join(work, 'voice', `${k}.16k.wav`)
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', hi, pcmPath])
  if (flag('voice-only') && !hi.startsWith(voiceOut)) execFileSync('cp', [hi, join(voiceOut, `${n}${hi.slice(hi.lastIndexOf('.'))}`)])
  const buf = readFileSync(pcmPath)
  const at = buf.indexOf('data')
  clips[k] = { file: hi, pcm: buf.subarray(at + 8, at + 8 + buf.readUInt32LE(at + 4)), text: LINES[k] }
}
log(`voice ready (${voiceDir ? 'your recordings' : tts === 'elevenlabs' ? `ElevenLabs ${voiceId}` : `macOS ${voice}`}): ${keys.length} lines, ${(Object.values(clips).reduce((n, c) => n + c.pcm.length, 0) / 32000).toFixed(0)} s`)
if (flag('voice-only')) { console.log(`Listen: ${voiceOut}`); process.exit(0) }

// ---- preflight -------------------------------------------------------------------------------
if (!(await http('/health').catch(() => null))?.body?.ok) throw new Error(`server not reachable at ${base}`)
if ((await simFetch('/api/ping').then((r) => r.text()).catch(() => '')) !== 'pong') throw new Error(`simulator automation API not reachable at ${sim} (npm run sim)`)
if (!existsSync(chromePath)) throw new Error(`Chrome not found at ${chromePath} (--chrome <path>)`)

// ---- 1. the speaker makes the talk in Telegram and pairs the glasses (simulator) ----------------------
await botMessage(`/new ${TITLE}`)
await sleep(800)
const consoleCodes = async () => {
  const { entries = [] } = await simFetch('/api/console').then((r) => r.json()).catch(() => ({}))
  return entries.map((e) => e.message.match(/pairing code (\d{6})/)?.[1]).filter(Boolean)
}
const before = (await consoleCodes()).at(-1)
await simFetch('/api/input', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'click' }) })
let code = null
for (let i = 0; i < 20 && !code; i++) {
  await sleep(400)
  const last = (await consoleCodes()).at(-1)
  if (last && last !== before) code = last
}
code ??= before
if (!code) throw new Error('no pairing code in the simulator console: is the glasses app on the pairing screen (VITE_TALK_ID= …)?')
await botMessage(code)
log(`glasses paired with code ${code}`)

// The voice goes in through a second paired device of the same speaker (like a clip-on mic).
const pair = await http('/pair/start', { method: 'POST' })
await botMessage(pair.body.code)
await sleep(800)
const token = (await http(`/pair/status?nonce=${pair.body.nonce}`)).body?.deviceToken
const talkId = (await http('/speaker/talk', { headers: { Authorization: `Bearer ${token}` } })).body?.talk?.id
if (!talkId) throw new Error('no talk for the speaker')
log(`talk ${talkId}`)

// ---- 2. the speaker socket: streams the voice and watches the lens state ------------------------------
const lensState = { tray: [], check: null, poll: null, recap: null, captions: [] }
const watchers = new Set()
const mic = new WebSocket(`${wsBase}/ws?talk=${talkId}&role=speaker`)
mic.on('message', (d) => {
  const m = JSON.parse(d.toString())
  if (m.type === 'tray') lensState.tray = m.items
  if (m.type === 'check') lensState.check = m.check
  if (m.type === 'poll_live') lensState.poll = m.poll
  if (m.type === 'recap') lensState.recap = m.recap
  notify()
})
const notify = () => { for (const w of watchers) w() }
await new Promise((r, j) => { mic.on('open', r); mic.on('error', j) })
mic.send(JSON.stringify({ type: 'hello', role: 'speaker', deviceToken: token }))
const waitFor = (pred, ms, what) => new Promise((resolve) => {
  if (pred()) return resolve(true)
  const w = () => { if (pred()) { watchers.delete(w); clearTimeout(t); resolve(true) } }
  const t = setTimeout(() => { watchers.delete(w); log(`waited ${ms / 1000} s for ${what}, going on`); resolve(false) }, ms)
  watchers.add(w)
})

const FRAME = 16_000
const SILENCE = Buffer.alloc(FRAME)
const voiceTrack = []
let queue = []
let micOn = false
setInterval(() => {
  if (!micOn || mic.readyState !== WebSocket.OPEN) return
  const item = queue.shift()
  if (!item) return mic.send(SILENCE)
  item.before?.()
  mic.send(item.frame)
  item.after?.()
}, 500)
/** Queues one line and resolves when its last audio frame (plus a short pause) has been sent. */
function speak(k, pauseFrames = 2) {
  return new Promise((resolve) => {
    const c = clips[k]
    const frames = []
    for (let i = 0; i < c.pcm.length; i += FRAME) frames.push(c.pcm.subarray(i, i + FRAME))
    queue.push(...frames.map((frame, i) => ({
      frame,
      before: i === 0 ? () => { voiceTrack.push({ file: c.file, at: Date.now() / 1000 }); void ev(`stage.subtitle(${JSON.stringify(c.text)})`) } : undefined,
    })))
    for (let i = 0; i < pauseFrames; i++) queue.push({ frame: SILENCE, after: i === pauseFrames - 1 ? resolve : undefined })
    if (!pauseFrames) queue[queue.length - 1].after = resolve
  })
}

// ---- 3. the room: 21 attendees on WebSockets (signed initData) -----------------------------------------
const crowd = []
for (let i = 0; i < people - 2; i++) {
  const s = { ws: new WebSocket(`${wsBase}/ws?talk=${talkId}&role=attendee`), on: [], last: {} }
  s.ws.on('open', () => s.ws.send(JSON.stringify({ type: 'hello', role: 'attendee', initData: initDataFor(970_000_000 + randomInt(9_000_000), `A${i}`, talkId) })))
  s.ws.on('message', (d) => { const m = JSON.parse(d.toString()); s.last[m.type] = m; for (const f of s.on) f(m) })
  if (i === 0) s.on.push((m) => { if (m.type === 'caption') { lensState.captions.push(m.sentence.text); notify() } })
  s.ws.on('error', () => {})
  s.send = (m) => s.ws.readyState === WebSocket.OPEN && s.ws.send(JSON.stringify(m))
  crowd.push(s)
}
const lostOnes = crowd.slice(0, 5)
const clarity = ['clearer', 'clearer', 'clearer', 'clearer', 'still_lost']
lostOnes.forEach((s, i) => s.on.push((m) => {
  if (m.type === 'ask_clarity') setTimeout(() => s.send({ type: 'clarity', checkId: m.checkId, answer: clarity[i] }), 1500 + i * 700)
}))
await sleep(1500)

// ---- 4. the stage in headless Chrome --------------------------------------------------------------
const theme = { bg_color: '#ffffff', secondary_bg_color: '#efeff4', text_color: '#000000', hint_color: '#8e8e93', link_color: '#007aff',
  button_color: '#007aff', button_text_color: '#ffffff', header_bg_color: '#f8f8f8', accent_text_color: '#007aff', section_bg_color: '#ffffff',
  section_header_text_color: '#6d6d72', subtitle_text_color: '#8e8e93', destructive_text_color: '#ff3b30', bottom_bar_bg_color: '#f2f2f2' }
const phoneUrl = (id, name) => `${appBase}?talk=${talkId}#${new URLSearchParams({
  tgWebAppData: initDataFor(id, name, talkId), tgWebAppVersion: '8.0', tgWebAppPlatform: 'ios', tgWebAppThemeParams: JSON.stringify(theme),
})}`
const config = { phones: [
  { id: 'mina', name: 'Mina', color: '#e2725b', theme: 'light', url: phoneUrl(960_000_000 + randomInt(9_000_000), 'Mina') },
  { id: 'leo', name: 'Leo', color: '#4f8cc9', theme: 'light', url: phoneUrl(960_000_000 + randomInt(9_000_000), 'Leo') },
] }
const stageServer = createServer(async (req, res) => {
  const path = req.url.split('?')[0]
  if (path === '/config.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(config)) }
  if (path === '/glasses.png') {
    try {
      const png = Buffer.from(await (await simFetch('/api/screenshot/glasses')).arrayBuffer())
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' })
      return res.end(png)
    } catch { res.writeHead(502); return res.end() }
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(readFileSync(join(here, 'stage.html')))
})
await new Promise((r) => stageServer.listen(0, '127.0.0.1', r))
const stageUrl = `http://127.0.0.1:${stageServer.address().port}/`

const port = 9300 + randomInt(500)
const chrome = spawn(chromePath, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${join(work, 'chrome')}`, '--window-size=1920,1080',
  '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check',
  // In-process iframes, so the director can find buttons inside the Mini App (it runs on another origin).
  '--disable-site-isolation-trials', '--disable-features=site-per-process,IsolateOrigins', 'about:blank',
], { stdio: 'ignore' })
let target = null
for (let i = 0; i < 40 && !target; i++) {
  await sleep(250)
  target = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null)
}
if (!target) throw new Error('Chrome did not start')
const cdp = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 512 * 1024 * 1024 })
await new Promise((r, j) => { cdp.on('open', r); cdp.on('error', j) })
let seq = 0
const pending = new Map()
const contexts = new Map() // frameId → execution context id
const frames = []
cdp.on('message', (d) => {
  const m = JSON.parse(d.toString())
  if (m.id) {
    const p = pending.get(m.id)
    pending.delete(m.id)
    return m.error ? p.reject(new Error(`${p.method}: ${m.error.message}`)) : p.resolve(m.result)
  }
  if (m.method === 'Runtime.executionContextCreated') {
    const c = m.params.context
    if (c.auxData?.isDefault) contexts.set(c.auxData.frameId, c.id)
  }
  if (m.method === 'Page.screencastFrame') {
    const { data, metadata, sessionId } = m.params
    const f = `${String(frames.length).padStart(6, '0')}.jpg`
    writeFileSync(join(work, 'frames', f), Buffer.from(data, 'base64'))
    frames.push({ f, t: metadata.timestamp ?? Date.now() / 1000 })
    void send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  }
})
function send(method, params = {}) {
  const id = ++seq
  cdp.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject, method }))
}
async function ev(expression, contextId) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...(contextId ? { contextId } : {}) })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: stageUrl })
for (let i = 0; i < 40 && !(await ev('!!window.stage').catch(() => false)); i++) await sleep(250)

async function frameContext(name) {
  const { frameTree } = await send('Page.getFrameTree')
  const f = frameTree.childFrames?.find((c) => c.frame.name === name)
  return f ? contexts.get(f.frame.id) : null
}
const inPhone = async (phone, expr) => ev(expr, await frameContext(phone))
const has = (phone, sel) => inPhone(phone, `!!document.querySelector(${JSON.stringify(sel)})`).catch(() => false)
async function until(fn, ms, what) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return true; await sleep(200) }
  log(`gave up waiting for ${what}`)
  return false
}
async function click(x, y) {
  await ev(`stage.tap(${x}, ${y})`)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await sleep(70)
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
}
/** A real click on an element inside a phone's Mini App, with a tap ripple on the stage. */
async function tap(phone, sel, note) {
  const r = await inPhone(phone, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null;
    el.scrollIntoView({ block: 'nearest' }); const b = el.getBoundingClientRect(); if (!b.width || !b.height) return null;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })()`)
  if (!r) { log(`(${phone}: nothing matches ${sel})`); return false }
  const f = await ev(`stage.frameRect(${JSON.stringify(phone)})`)
  if (note) await ev(`stage.note(${JSON.stringify(phone)}, ${JSON.stringify(note)})`)
  // The Mini App is drawn at 390 CSS px and scaled up to the phone's screen.
  await click(Math.round(f.x + r.x * (f.s ?? 1)), Math.round(f.y + r.y * (f.s ?? 1)))
  return true
}
async function tapMainButton(phone, note) {
  const p = await ev(`stage.mainButton(${JSON.stringify(phone)})`)
  if (!p) return tap(phone, '#join', note)
  if (note) await ev(`stage.note(${JSON.stringify(phone)}, ${JSON.stringify(note)})`)
  return click(Math.round(p.x), Math.round(p.y))
}
async function type(text) {
  for (const ch of text) { await send('Input.insertText', { text: ch }); await sleep(55) }
}
/** A gesture on the glasses: shown on the stage, sent to the simulator. */
async function lens(action, label) {
  await ev(`stage.gesture(${JSON.stringify(label)})`)
  await simFetch('/api/input', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) })
  await sleep(350)
}
let stepNo = 0
const chapters = []
async function step(title, sub = '') {
  stepNo++
  chapters.push({ at: Date.now() / 1000, title })
  log(`STEP ${stepNo}: ${title}`)
  await ev(`stage.step(${JSON.stringify(String(stepNo).padStart(2, '0'))}, ${JSON.stringify(title)}, ${JSON.stringify(sub)})`)
}
const stills = join(outDir, `stills-${stamp}`)
mkdirSync(stills, { recursive: true })
/** A still of the stage and a clean lens image, for the README and the video thumbnail. */
async function snap(name) {
  try {
    const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 90 })
    writeFileSync(join(stills, `${name}.jpg`), Buffer.from(data, 'base64'))
    const png = await ev("document.querySelector('#lens').toDataURL('image/png')")
    writeFileSync(join(stills, `lens-${name}.png`), Buffer.from(png.split(',')[1], 'base64'))
  } catch (e) { log(`(still ${name}: ${e.message})`) }
}
const note = (phone, text) => ev(`stage.note(${JSON.stringify(phone)}, ${JSON.stringify(text)})`)
const subtitle = (text = '') => ev(`stage.subtitle(${JSON.stringify(text)})`)

await until(async () => (await ev('stage.mainButton("mina")')) && (await ev('stage.mainButton("leo")')), 15_000, 'the Join buttons')
await until(async () => {
  const c = await simFetch('/api/console').then((r) => r.json()).catch(() => ({ entries: [] }))
  return c.entries.some((e) => e.message.includes(`talk ${talkId}`))
}, 15_000, 'the glasses to open the talk')
await sleep(1500)

// ---- 5. record --------------------------------------------------------------------------------------
await send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 })
const recStart = Date.now() / 1000
t0 = Date.now()
log('recording')
try {
  await step('Attendees join from Telegram', 'A QR on the slides or a link in a group opens the Mini App. No install, no account.')
  await sleep(2500)
  await tapMainButton('mina', 'Taps Join')
  await sleep(1300)
  await tapMainButton('leo', 'Taps Join')
  await sleep(2500)

  await step('One tap on the glasses starts the talk', 'Nothing is recorded before this tap.')
  await note('mina', ''); await note('leo', '')
  await sleep(1200)
  await lens('click', 'TAP')
  micOn = true
  await sleep(2500)

  await step('Captions follow the speaker on every phone')
  await speak('s1'); await speak('s2'); await speak('s3')
  const peak = waitFor(() => lensState.captions.some((t) => /peak|cycle|eight dollars/i.test(t)), 25_000, 'the "peak seat" caption')
  await speak('s4', 0)
  await Promise.race([peak, sleep(2500)])
  // Hold the next sentence until the room has reacted (people tap right after they hear it).
  const hold = queue.length === 0 ? (queue.push(...Array.from({ length: 6 }, () => ({ frame: SILENCE }))), true) : false
  await step('Mina didn’t get it. She taps once.', 'Five others tap too. Nobody raises a hand, nobody interrupts.')
  await tap('mina', '#lost', 'Taps “Didn’t get that”')
  lostOnes.forEach((s, i) => setTimeout(() => s.send({ type: 'lost' }), 150 + i * 220))
  await sleep(hold ? 1500 : 0)
  await speak('s5')
  await subtitle()
  await step('The lens shows a quiet signal in the corner', 'Six people got lost at the same moment. The speaker keeps talking.')
  await waitFor(() => lensState.tray.some((t) => t.kind === 'lost'), 25_000, 'the confusion signal')
  await sleep(2500)

  await step('One tap: who is lost, and where', 'How many people, of how many, a short topic, and the sentence they marked.')
  await lens('click', 'TAP')
  await note('mina', '')
  await sleep(1500)
  await snap('lost-card')
  await sleep(3000)

  await step('The speaker explains it again')
  await speak('s6'); await speak('s7')
  await subtitle()
  await step('Another tap asks only those six', '“Is that clearer now?” appears on their phones. Everyone else is left alone.')
  await lens('click', 'TAP')
  await until(() => has('mina', '[data-answer="clearer"]'), 8000, 'the clarity sheet')
  await sleep(1600)
  await tap('mina', '[data-answer="clearer"]', 'Taps “Clearer”')
  await sleep(1200)
  await snap('checking')
  await waitFor(() => (lensState.check?.clearer ?? 0) + (lensState.check?.stillLost ?? 0) >= 6, 12_000, 'six answers')
  await sleep(1500)
  await step('Done: the result, and the signal leaves the tray', 'Five of six say it is clearer now. One is still lost; the speaker knows.')
  await lens('click', 'TAP')
  await note('mina', '')
  await sleep(1000)
  await snap('result')
  await sleep(3000)

  await step('Leo looked away. “Catch me up”', 'The last few minutes in three lines, only for him.')
  await tap('leo', '[data-catchup]', 'Taps “Catch me up”')
  await until(async () => (await inPhone('leo', "document.querySelectorAll('#sheet li').length").catch(() => 0)) >= 2, 12_000, 'the catch-up lines')
  await sleep(1500)
  await snap('catch-up')
  await sleep(3500)
  await tap('leo', '#sheet:not([hidden]) [data-close]', '')
  await sleep(1200)

  await step('The speaker asks the room a question, out loud')
  await speak('s8')
  const pollSeen = waitFor(() => lensState.tray.some((t) => t.kind === 'poll'), 20_000, 'the poll suggestion')
  await speak('s9', 1)
  await pollSeen
  await subtitle()
  await step('AI hears a poll and suggests it on the lens', 'Nothing goes out until the speaker taps.')
  await sleep(2500)
  await lens('click', 'TAP')
  await sleep(1000)
  await snap('poll-suggestion')
  await sleep(2000)
  await step('Tap to start. Phones get the poll.', 'Results stay hidden while people vote.')
  await lens('click', 'TAP')
  const sheetOpen = '#sheet:not([hidden])'
  await until(() => has('mina', `${sheetOpen} [data-vote]`), 8000, 'the poll sheet on the phones')
  const pollId = lensState.poll?.id
  crowd.slice(0, 12).forEach((s, i) => setTimeout(() => s.send({ type: 'vote', pollId, option: i % 3 === 2 ? 1 : 0 }), 600 + i * 350))
  await sleep(1800)
  await tap('mina', `${sheetOpen} [data-vote="0"]`, 'Votes “Per seat”')
  await sleep(1200)
  await tap('leo', `${sheetOpen} [data-vote="1"]`, 'Votes “Per team”')
  await sleep(2000)
  await snap('poll-live')
  await sleep(1500)
  await step('The speaker sees the count live and closes it', 'Now everyone sees the result.')
  await lens('click', 'TAP')
  await sleep(1500)
  await snap('poll-results')
  await sleep(3000)
  await tap('mina', `${sheetOpen} [data-close]`, '')
  await tap('leo', `${sheetOpen} [data-close]`, '')
  await note('mina', ''); await note('leo', '')
  await sleep(800)

  await step('Leo asks a question, anonymously', 'Others upvote it. The speaker picks it up when it suits.')
  await tap('leo', '.askbtn', 'Asks a question')
  await sleep(900)
  await type('Is there a discount for nonprofits?')
  await sleep(500)
  await tap('leo', '#askSend', 'Sends it')
  crowd.slice(5, 9).forEach((s, i) => setTimeout(() => {
    const q = s.last.questions?.items?.find((x) => !x.mine)
    if (q) s.send({ type: 'upvote', qid: q.id })
  }, 1500 + i * 500))
  await sleep(1500)
  await tap('mina', '#tab-questions', 'Sees it')
  await sleep(1200)
  await tap('mina', '.vote:not([disabled])', 'Upvotes it')
  await waitFor(() => lensState.tray.some((t) => t.kind === 'questions' && t.list[0]?.votes >= 4), 20_000, 'the question on the lens')
  await sleep(2000)
  await step('Tap to read the top question', 'Leo’s phone shows “Seen by the speaker”.')
  await lens('click', 'TAP')
  await sleep(1500)
  await snap('question')
  await sleep(2000)
  await step('“Answering now” shows on every phone')
  await lens('click', 'TAP')
  await note('mina', ''); await note('leo', '')
  await tap('mina', '#tab-live', '')
  await sleep(1000)
  await snap('answering')
  await speak('s10')
  await subtitle()
  await lens('click', 'TAP')
  await sleep(2000)

  await step('The speaker ends the talk', 'The transcript is deleted. The speaker gets a recap, each attendee their own notes.')
  await speak('s11')
  await subtitle()
  await lens('double_click', 'DOUBLE TAP')
  await sleep(1200)
  await lens('down', 'SWIPE')
  await sleep(900)
  await lens('click', 'TAP')
  micOn = false
  await waitFor(() => (lensState.recap?.summary?.length ?? 0) > 0, 30_000, 'the recap')
  await sleep(2500)
  await snap('recap')
  await step('Mina’s notes: where she got lost, and how it was explained again', 'Also sent to her in Telegram if she said yes when joining.')
  await sleep(7000)
} catch (e) {
  log(`stopped: ${e.message}`)
}
const recEnd = Date.now() / 1000
await send('Page.stopScreencast').catch(() => {})
await sleep(500)

// ---- 6. tidy up and encode ------------------------------------------------------------------------
mic.close()
for (const s of crowd) s.ws.close()
cdp.close()
chrome.kill()
stageServer.close()
const out = join(outDir, `attune-demo-${stamp}.mp4`)
writeFileSync(join(work, 'meta.json'), JSON.stringify({ width: 1920, height: 1080, start: recStart, end: recEnd, frames, audio: voiceTrack }))
const chapterText = chapters.map((c) => {
  const s = Math.max(0, Math.round(c.at - recStart))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}  ${c.title}`
}).join('\n')
writeFileSync(out.replace(/\.mp4$/, '.chapters.txt'), `${chapterText}\n`)
log(`${frames.length} frames, ${(recEnd - recStart).toFixed(0)} s; encoding…`)
execFileSync('swift', [join(here, 'encode.swift'), work, out], { stdio: 'inherit' })
if (!flag('keep-frames')) rmSync(work, { recursive: true, force: true })
console.log(`\n${out}\nstills: ${stills}\n${chapterText}`)
process.exit(0)
