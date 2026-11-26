// Simulated attendees for rehearsing the Understanding Loop without a room full of phones.
//
//   npm run fake -- --people 23                       (local server)
//   npm run fake -- --people 23 --url wss://attune-dev.<account>.workers.dev
//
// Keys while it runs:  l = 3 people tap "Didn't get that"   L = 8 people   u = one takes it back   q = quit
// Clarity checks are answered on their own after 2–8 s (about 75% Clearer, 15% Still lost, 10% no answer).
//
// Options:
//   --talk demo          talk id
//   --lost 8@25          8 people tap 25 s after the talk goes live (repeatable)
//   --on "peak seat:6"   6 people tap as soon as the speaker says these words (repeatable, for the demo)
//   --clearer 0.75       share of Clearer answers
//   --guests             join as browser guests even when a bot token is available
// With TELEGRAM_BOT_TOKEN in apps/server/.dev.vars, each fake person joins with Telegram initData signed
// by that token (exactly like a real phone); otherwise as a guest (needs ALLOW_GUESTS=1 on the server).
import WebSocket from 'ws'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const arg = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt }
const args = (name) => argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : []))
const base = arg('url', 'ws://localhost:8787').replace(/^http/, 'ws').replace(/\/$/, '')
const talk = arg('talk', 'demo')
const people = Number(arg('people', '23'))
const clearerShare = Number(arg('clearer', '0.75'))
const onCaption = args('on').map((c) => { const i = c.lastIndexOf(':'); return { text: c.slice(0, i).toLowerCase(), n: Number(c.slice(i + 1)), done: false } })
const cues = args('lost').map((c) => { const [n, s] = c.split('@').map(Number); return { n, at: s * 1000, done: false } })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rand = (a, b) => a + Math.random() * (b - a)

function devVar(name) {
  try {
    const line = readFileSync(new URL('../apps/server/.dev.vars', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith(`${name}=`))
    return line ? line.slice(name.length + 1).trim() : ''
  } catch { return '' }
}
const token = argv.includes('--guests') ? '' : devVar('TELEGRAM_BOT_TOKEN')

/** Telegram initData for a fake user, signed like Telegram does it. */
function initDataFor(userId) {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: `fake${userId}`,
    user: JSON.stringify({ id: userId, first_name: `Guest ${userId % 1000}`, language_code: 'en' }),
    start_param: talk,
  }
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = createHmac('sha256', secret).update(check).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}

let liveSince = null
let status = 'unknown'
const crowd = []
const stats = { taps: 0, clearer: 0, still: 0, silent: 0 }

function join(i) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${base}/ws?talk=${encodeURIComponent(talk)}&role=attendee`)
    const p = { i, ws, tappedAt: 0, ready: false }
    ws.on('open', () => {
      const id = 900_000_000 + i
      ws.send(JSON.stringify(token ? { type: 'hello', role: 'attendee', initData: initDataFor(id) } : { type: 'hello', role: 'attendee', guestId: `fake-person-${String(i).padStart(3, '0')}` }))
    })
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString())
      if (m.type === 'welcome') { p.ready = true; resolve(p) }
      if (m.type === 'talk' && i === 0) onTalk(m.talk)
      // Cue on live partial captions: people react while they hear it, not after the caption lands.
      if ((m.type === 'caption' || m.type === 'caption_partial') && i === 0) {
        const text = m.type === 'caption' ? m.sentence.text : m.text
        for (const c of onCaption) {
          if (!c.done && text.toLowerCase().includes(c.text)) { c.done = true; console.log(`heard "${c.text}"`); tap(c.n, 150, 600) }
        }
      }
      if (m.type === 'ask_clarity') answerLater(p, m.checkId)
      if (m.type === 'error' && i === 0) console.log(`server: ${m.message}`)
    })
    ws.on('close', (code) => { if (!p.ready) { console.log(`person ${i} was refused (${code})`); resolve(null) } })
    ws.on('error', (e) => { console.log(`person ${i}: ${e.message}`); resolve(null) })
  })
}

function onTalk(t) {
  if (t.status !== status) console.log(`talk ${t.status} · ${t.people} here`)
  if (t.status === 'live' && status !== 'live' && liveSince === null) liveSince = Date.now()
  status = t.status
}

function tap(n, minGap = 300, maxGap = 1400) {
  const now = Date.now()
  const free = crowd.filter((p) => now - p.tappedAt > 60_000).sort(() => Math.random() - 0.5).slice(0, n)
  free.forEach((p, k) => setTimeout(() => {
    p.tappedAt = Date.now()
    p.ws.send(JSON.stringify({ type: 'lost' }))
    stats.taps++
  }, k * rand(minGap, maxGap)))
  console.log(`${free.length} people tap "Didn't get that"${free.length < n ? ` (only ${free.length} had not tapped in the last minute)` : ''}`)
}

function undoOne() {
  const p = crowd.filter((x) => x.tappedAt).sort((a, b) => b.tappedAt - a.tappedAt)[0]
  if (!p) return console.log('nobody to take back')
  p.ws.send(JSON.stringify({ type: 'undo_lost' }))
  p.tappedAt = 0
  console.log('one person took it back')
}

function answerLater(p, checkId) {
  const r = Math.random()
  if (r > 0.9) { stats.silent++; return }
  const answer = r < clearerShare ? 'clearer' : 'still_lost'
  setTimeout(() => {
    p.ws.send(JSON.stringify({ type: 'clarity', checkId, answer }))
    if (answer === 'clearer') stats.clearer++
    else stats.still++
    console.log(`  answer: ${answer === 'clearer' ? 'Clearer' : 'Still lost'}`)
  }, rand(2000, 8000))
}

console.log(`Joining ${people} people to "${talk}" at ${base} as ${token ? 'Telegram users (signed initData)' : 'guests'}…`)
for (let i = 0; i < people; i++) {
  const p = await join(i)
  if (p) crowd.push(p)
  await sleep(40)
}
console.log(`${crowd.length} joined. Keys: l = 3 tap · L = 8 tap · u = undo one · q = quit`)

setInterval(() => {
  for (const c of cues) {
    if (!c.done && liveSince !== null && Date.now() - liveSince >= c.at) { c.done = true; tap(c.n) }
  }
  for (const p of crowd) if (p.ws.readyState === WebSocket.OPEN) p.ws.send('{"type":"ping"}')
}, 1000)

function quit() {
  console.log(`taps ${stats.taps} · clearer ${stats.clearer} · still lost ${stats.still} · no answer ${stats.silent}`)
  for (const p of crowd) p.ws.close()
  process.exit(0)
}
process.on('SIGINT', quit)

if (process.stdin.isTTY) {
  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.on('data', (b) => {
    const k = b.toString()
    if (k === 'l') tap(3)
    else if (k === 'L') tap(8)
    else if (k === 'u') undoOne()
    else if (k === 'q' || k === '\u0003') quit()
  })
}
const runFor = Number(arg('seconds', '0'))
if (runFor > 0) setTimeout(quit, runFor * 1000)
