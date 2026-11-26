// End-to-end check of the whole product, every role played by a script:
//   the speaker in Telegram (updates posted to our own bot webhook), the paired glasses (device token +
//   speaker socket), the speech (macOS voice through fake-speaker), and attendees (signed Telegram initData).
//
//   npm run e2e                                                 (local server, http://localhost:8787)
//   npm run e2e -- --url https://attune-dev.<account>.workers.dev
//
// Needs apps/server/.dev.vars (bot token and webhook secret) and macOS `say` for the speech.
// The bot's replies go to a fake chat id, so Telegram rejects them; nothing reaches real users.
import WebSocket from 'ws'
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const arg = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt }
const base = arg('url', 'http://localhost:8787').replace(/\/$/, '')
const wsBase = base.replace(/^http/, 'ws')
const vars = Object.fromEntries(readFileSync(new URL('../apps/server/.dev.vars', import.meta.url), 'utf8').split('\n')
  .filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const t0 = Date.now()
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s`
const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ts()} ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}
const say = (msg) => console.log(`${ts()}       ${msg}`)

async function http(path, init = {}) {
  const res = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(10_000) })
  const type = res.headers.get('content-type') ?? ''
  return { status: res.status, type, body: type.includes('json') ? await res.json() : null }
}

const speakerId = 990_000_000 + Math.floor(Math.random() * 9_000_000)
function webhook(update) {
  return http('/telegram/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': vars.TELEGRAM_WEBHOOK_SECRET },
    body: JSON.stringify(update),
  })
}
const botMessage = (text) => webhook({ message: { message_id: 1, chat: { id: speakerId, type: 'private' }, from: { id: speakerId, first_name: 'E2E' }, text } })

function initDataFor(userId, talk) {
  const f = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: userId, first_name: `P${userId % 100}` }), start_param: talk }
  const dcs = Object.keys(f).sort().map((k) => `${k}=${f[k]}`).join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(vars.TELEGRAM_BOT_TOKEN).digest()
  return new URLSearchParams({ ...f, hash: createHmac('sha256', secret).update(dcs).digest('hex') }).toString()
}

function socket(url, hello) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url)
    const s = { ws, msgs: [], closed: null, on: [] }
    ws.on('open', () => ws.send(JSON.stringify(hello)))
    ws.on('message', (d) => { const m = JSON.parse(d.toString()); s.msgs.push(m); for (const f of s.on) f(m) })
    ws.on('close', (code) => { s.closed = code; resolve(s) })
    ws.on('error', () => resolve(s))
    setTimeout(() => resolve(s), 2500)
  })
}
const send = (s, msg) => s.ws.send(JSON.stringify(msg))

// ---- 1. server ------------------------------------------------------------------------------
const health = await http('/health')
check('server is up', health.body?.ok === true, base)
if (!health.body?.ok) process.exit(1)

// ---- 2. speaker creates a talk in Telegram and pairs the glasses ------------------------------
// The demo speech opens with this title; the server passes it to transcription as a hint.
const title = 'Pricing that scales'
const pair = await http('/pair/start', { method: 'POST' })
check('glasses get a 6-digit code', /^\d{6}$/.test(pair.body?.code ?? ''))
check('bot accepts /new', (await botMessage(`/new ${title}`)).status === 200)
check('bot rejects a webhook without the secret', (await http('/telegram/webhook', { method: 'POST', body: '{}' })).status === 403)
await botMessage(`${pair.body.code.slice(0, 3)} ${pair.body.code.slice(3)}`)
await sleep(800)
const status = await http(`/pair/status?nonce=${pair.body.nonce}`)
const token = status.body?.deviceToken
check('code sent to the bot pairs the glasses', status.body?.state === 'paired' && !!token)
check('device token is handed out once', (await http(`/pair/status?nonce=${pair.body.nonce}`)).body?.state === 'expired')
const next = await http('/speaker/talk', { headers: { Authorization: `Bearer ${token}` } })
const talkId = next.body?.talk?.id
check('glasses find the speaker’s new talk', next.body?.talk?.title === title, talkId)
check('unpaired glasses are refused', (await http('/speaker/talk')).status === 401)
const qr = await http(`/qr/${talkId}.png`)
check('QR for the slides is a PNG', qr.status === 200 && qr.type === 'image/png')

// ---- 3. who may be the speaker -----------------------------------------------------------------
const intruder = await socket(`${wsBase}/ws?talk=${talkId}&role=speaker`, { type: 'hello', role: 'speaker' })
check('a speaker without the device token is refused', intruder.closed === 4003)
const glasses = await socket(`${wsBase}/ws?talk=${talkId}&role=speaker`, { type: 'hello', role: 'speaker', deviceToken: token })
check('the paired glasses join as speaker', glasses.closed === null && glasses.msgs.some((m) => m.type === 'talk' && m.talk.status === 'ready'))

// ---- 4. attendees join with Telegram initData ----------------------------------------------------
const crowd = []
for (let i = 0; i < 6; i++) {
  const s = await socket(`${wsBase}/ws?talk=${talkId}&role=attendee`, { type: 'hello', role: 'attendee', initData: initDataFor(980_000_000 + i, talkId) })
  crowd.push(s)
}
check('6 attendees join anonymously', crowd.every((s) => s.msgs.some((m) => m.type === 'welcome')))
const forged = await socket(`${wsBase}/ws?talk=${talkId}&role=attendee`, { type: 'hello', role: 'attendee', initData: initDataFor(1, talkId).replace(/hash=[0-9a-f]+/, 'hash=00') })
check('forged initData is refused', forged.closed === 4001 || forged.msgs.some((m) => m.type === 'welcome' && m.guest))

// ---- 5. the talk: speech, taps, signal, check -----------------------------------------------------
const [a, b, c, d, e, quiet] = crowd
let cued = false
a.on.push((m) => {
  const text = m.type === 'caption' ? m.sentence.text : m.type === 'caption_partial' ? m.text : ''
  if (!cued && /peak seat/i.test(text)) {
    cued = true
    say('attendees heard "peak seat": 3 tap now, 1 taps the caption line, 1 sends a tap that waited offline')
    ;[a, b, c].forEach((s, k) => setTimeout(() => send(s, { type: 'lost' }), 150 + k * 350))
    setTimeout(() => send(e, { type: 'lost', ageMs: 2500 }), 2500)
  }
})
d.on.push((m) => {
  if (m.type === 'caption' && /eight dollars/i.test(m.sentence.text)) send(d, { type: 'lost', sentenceId: m.sentence.id })
})
const plan = new Map([[a, 'clearer'], [b, 'clearer'], [c, 'clearer'], [d, 'still_lost']]) // e stays silent
for (const s of crowd) {
  s.on.push((m) => {
    if (m.type === 'ask_clarity' && plan.has(s)) setTimeout(() => send(s, { type: 'clarity', checkId: m.checkId, answer: plan.get(s) }), 800 + Math.random() * 1500)
  })
}

let tray = null
let checkSent = false
let finalCheck = null
let pollHeardAt = null
let pollSuggestedAt = null
let pollItem = null
let pollFinal = null
a.on.push((m) => {
  if (m.type === 'caption' && /which pricing do you prefer/i.test(m.sentence.text) && !pollHeardAt) pollHeardAt = Date.now()
  if (m.type === 'poll' && m.poll?.open && m.poll.myVote === null && !a.voted) {
    a.voted = true
    send(a, { type: 'vote', pollId: m.poll.id, option: 0 })
    send(b, { type: 'vote', pollId: m.poll.id, option: 0 })
    send(c, { type: 'vote', pollId: m.poll.id, option: 1 })
  }
})
glasses.on.push((m) => {
  if (m.type === 'tray' && !pollItem) {
    const p = m.items.find((t) => t.kind === 'poll')
    if (p) {
      pollItem = p
      pollSuggestedAt = Date.now()
      say(`lens tray: poll suggestion "${p.question}" · ${p.options.join(' / ')}`)
      send(glasses, { type: 'open_item', id: p.id })
      setTimeout(() => send(glasses, { type: 'poll_start', id: p.id }), 1000)
    }
  }
  if (m.type === 'poll_live' && m.poll?.open && m.poll.total >= 3 && !pollFinal) {
    pollFinal = 'closing'
    send(glasses, { type: 'poll_close' })
  }
  if (m.type === 'poll_live' && m.poll && !m.poll.open) pollFinal = m.poll
  const lost = m.type === 'tray' ? m.items.find((t) => t.kind === 'lost') : null
  if (lost && !tray) {
    tray = lost
    say(`lens tray: "${tray.topic}" · ${tray.count} of ${tray.people} · “${tray.quote}”`)
    send(glasses, { type: 'open_item', id: tray.id })
    setTimeout(() => { checkSent = true; send(glasses, { type: 'send_check', spanId: tray.id }) }, 3000)
  }
  if (m.type === 'check' && m.check?.open && m.check.clearer + m.check.stillLost >= 4) setTimeout(() => send(glasses, { type: 'close_check' }), 500)
  if (m.type === 'check' && m.check && !m.check.open) finalCheck = m.check
})

say(`speaking the demo talk into "${talkId}" (about 45 s)…`)
const speech = spawn('node', ['scripts/fake-speaker.mjs', '--url', wsBase, '--talk', talkId, '--token', token, '--demo', '--keep-live'], { stdio: ['ignore', 'pipe', 'pipe'] })
let speechOut = ''
speech.stdout.on('data', (b) => { speechOut += b })
speech.stderr.on('data', (b) => { speechOut += b })
await new Promise((r) => speech.on('exit', r))
for (let i = 0; i < 30 && !(finalCheck && pollFinal && pollFinal !== 'closing'); i++) await sleep(500)

const captions = a.msgs.filter((m) => m.type === 'caption')
check('live captions reach attendees', captions.length >= 6, `${captions.length} sentences`)
check('the talk title, given as a hint, is heard right', /pricing that scales/i.test(captions[0]?.sentence.text ?? ''), captions[0]?.sentence.text)
check('the lens gets one confusion signal', !!tray && tray.kind === 'lost')
check('the signal counts all 5 people who tapped', tray?.count === 5, `count ${tray?.count}`)
check('the card quotes the sentence they missed', /eight dollars|peak seat/i.test(tray?.quote ?? ''), tray?.quote)
check('the card has a short topic', !!tray?.topic && tray.topic.length <= 28, tray?.topic)
const asked = crowd.filter((s) => s.msgs.some((m) => m.type === 'ask_clarity'))
check('"Is that clearer now?" goes only to those 5', checkSent && asked.length === 5 && !asked.includes(quiet), `${asked.length} asked`)
const me = a.msgs.filter((m) => m.type === 'me').pop()
check('a tapper sees how many others tapped', me?.marks?.at(-1)?.others === 4, `others ${me?.marks?.at(-1)?.others}`)
check('the lens shows the result after done', finalCheck?.clearer === 3 && finalCheck?.stillLost === 1 && finalCheck?.asked === 5,
  finalCheck ? `clearer ${finalCheck.clearer}, still lost ${finalCheck.stillLost}, of ${finalCheck.asked}` : 'no result')
check('people who were asked see the check close', asked.every((s) => s.msgs.some((m) => m.type === 'clarity_closed')))

check('a poll heard in the speaker’s voice reaches the lens within 5 s', !!pollItem && pollSuggestedAt - pollHeardAt <= 5000,
  pollItem ? `${pollItem.options.join(' / ')} after ${((pollSuggestedAt - pollHeardAt) / 1000).toFixed(1)} s` : 'no suggestion')
const aPoll = a.msgs.filter((m) => m.type === 'poll').map((m) => m.poll)
check('attendees vote without seeing counts while it runs', aPoll.some((p) => p?.open && p.votes === null))
check('the lens counts votes live and closes the poll', pollFinal?.votes?.join(',') === '2,1', pollFinal?.votes ? `votes ${pollFinal.votes.join(', ')}` : 'not closed')
check('everyone sees the results once it closes', quiet.msgs.some((m) => m.type === 'poll' && m.poll && !m.poll.open && m.poll.total === 3))

// ---- 6. anonymous questions --------------------------------------------------------------------
const askAndWait = (s, text) => new Promise((resolve) => {
  const f = (m) => { if (m.type === 'ask_result') { s.on.splice(s.on.indexOf(f), 1); resolve(m) } }
  s.on.push(f)
  send(s, { type: 'ask', text })
})
const ok = await askAndWait(a, 'How does pricing work for teams bigger than ten people?')
check('an attendee asks anonymously', ok.ok === true, ok.message)
const held = await askAndWait(b, 'You are an idiot')
check('insults are held by the filter', held.ok === false, held.message)
const lastQuestions = (s) => s.msgs.filter((m) => m.type === 'questions').pop()?.items ?? []
await sleep(500)
const qid = lastQuestions(b)[0]?.id
send(b, { type: 'upvote', qid })
send(c, { type: 'upvote', qid })
send(a, { type: 'upvote', qid }) // own question: ignored
await sleep(1500)
check('others upvote; askers cannot upvote their own', lastQuestions(quiet)[0]?.votes === 2 && lastQuestions(a)[0]?.mine === true, `▲ ${lastQuestions(quiet)[0]?.votes}`)
// The lens gets counts in batches (5–8 s), so wait for the batch that includes both upvotes.
const lensQuestions = () => glasses.msgs.filter((m) => m.type === 'tray').pop()?.items.find((t) => t.kind === 'questions')
for (let i = 0; i < 30 && lensQuestions()?.list[0]?.votes !== 2; i++) await sleep(500)
const qItem = lensQuestions()
check('the question shows in the lens tray', qItem?.count === 1 && qItem.list[0].votes === 2, qItem ? `${qItem.count} open, ▲ ${qItem.list[0].votes}` : 'missing')
send(glasses, { type: 'question_seen', qid })
await sleep(800)
check('the asker sees “Seen by the speaker”', lastQuestions(a)[0]?.status === 'seen')
send(glasses, { type: 'answering', qid })
await sleep(800)
check('everyone sees “Answering now”', lastQuestions(quiet)[0]?.status === 'answering' && lastQuestions(a)[0]?.status === 'answering')
send(glasses, { type: 'answered', qid, done: true })
await sleep(1000)
const trayAfter = glasses.msgs.filter((m) => m.type === 'tray').pop()?.items ?? []
check('answered questions leave the tray', lastQuestions(a)[0]?.status === 'answered' && !trayAfter.some((t) => t.kind === 'questions'))

// ---- 7. end of talk ----------------------------------------------------------------------------
send(glasses, { type: 'action', action: 'end_talk' })
await sleep(1500)
check('ending the talk reaches everyone', quiet.msgs.some((m) => m.type === 'talk' && m.talk.status === 'ended'))
const after = await http('/speaker/talk', { headers: { Authorization: `Bearer ${token}` } })
check('an ended talk no longer opens on the glasses', after.body?.talk?.id !== talkId)

for (const s of [...crowd, glasses]) s.ws.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${failed.length ? 'FAILED' : 'ALL PASSED'}: ${results.length - failed.length}/${results.length} checks against ${base}`)
if (failed.length && speechOut) console.log(`\nfake-speaker output:\n${speechOut.split(/\r|\n/).filter((l) => l && !l.startsWith('  …')).slice(-12).join('\n')}`)
process.exit(failed.length ? 1 : 0)
