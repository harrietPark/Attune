// Plays speech into a talk as if it came from the G2 mic, to test transcription without glasses.
// Usage:
//   npm run fake-speaker -- --say "Which pricing do you prefer, per seat or per team?"   (macOS voices)
//   npm run fake-speaker -- --file my-recording.wav        (16 kHz mono 16-bit WAV)
//   npm run fake-speaker -- --demo                          (a one-minute pricing talk, for the Understanding Loop)
// Options: --talk demo  --url ws://localhost:8787  --keep-live (do not pause at the end)
//          --token <device token> (talks made with /new accept only their owner's paired device)
import WebSocket from 'ws'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt }
const base = arg('url', 'ws://localhost:8787')
const talk = arg('talk', 'demo')
const FRAME = 16_000 // 500 ms of 16 kHz PCM16, same as the glasses app
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function wavFromSay(text) {
  const dir = join(process.cwd(), 'scripts', 'audio')
  mkdirSync(dir, { recursive: true })
  const aiff = join(dir, 'say.aiff')
  const wav = join(dir, 'say.wav')
  execFileSync('say', ['-o', aiff, text])
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav])
  return wav
}

function readPcm(path) {
  const buf = readFileSync(path)
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('Not a WAV file')
  let off = 12
  let fmt = null
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) }
    if (id === 'data') {
      if (!fmt || fmt.channels !== 1 || fmt.rate !== 16000 || fmt.bits !== 16) throw new Error(`Need 16 kHz mono 16-bit, got ${JSON.stringify(fmt)}`)
      return buf.subarray(off + 8, off + 8 + size)
    }
    off += 8 + size + (size % 2)
  }
  throw new Error('No data chunk')
}

// Sentences of the demo talk; [[slnc]] adds the pause that ends a sentence for transcription.
const DEMO = [
  'Thanks for coming. Today is about pricing that scales.',
  'Most teams start small, three or four people.',
  'So we price per seat, not per room.',
  'Teams under ten seats are free.',
  'Above that, it is eight dollars a seat each month, billed on the peak seat count of the cycle.',
  'Seats are counted once a month, not every day.',
  'Let me put that another way.',
  'A team of twelve pays twelve times eight: ninety six dollars a month.',
  'Okay, quick question for you.',
  'Which pricing do you prefer, per seat or per team?',
].join(' [[slnc 1100]] ')

const flag = (name) => process.argv.includes(`--${name}`)
const say = flag('demo') ? DEMO : arg('say')
const file = arg('file')
if (!say && !file) { console.error('Give --say "text", --demo or --file speech.wav'); process.exit(1) }
const pcm = readPcm(say ? wavFromSay(say) : file)
console.log(`Audio: ${(pcm.length / 32000).toFixed(1)} s`)

const attendee = new WebSocket(`${base}/ws?talk=${talk}&role=attendee`)
const speaker = new WebSocket(`${base}/ws?talk=${talk}&role=speaker`)
let talkState = null
let captions = 0
attendee.on('message', (d) => {
  const m = JSON.parse(d.toString())
  if (m.type === 'caption') { captions++; console.log(`CAPTION  ${m.sentence.text}`) }
  if (m.type === 'caption_partial') process.stdout.write(`  … ${m.text}\r`)
})
speaker.on('message', (d) => {
  const m = JSON.parse(d.toString())
  if (m.type === 'talk') talkState = m.talk
  if (m.type === 'stt') console.log(`transcription: ${m.state}${m.detail ? ` (${m.detail})` : ''}`)
  if (m.type === 'error') console.log(`server error: ${m.message}`)
})
await Promise.all([attendee, speaker].map((ws) => new Promise((r, j) => { ws.on('open', r); ws.on('error', j) })))
attendee.send(JSON.stringify({ type: 'hello', role: 'attendee', guestId: 'fake-speaker-listener' }))
speaker.send(JSON.stringify({ type: 'hello', role: 'speaker', ...(arg('token') ? { deviceToken: arg('token') } : {}) }))
await sleep(500)
if (talkState?.status === 'ended') { speaker.send(JSON.stringify({ type: 'action', action: 'reset_talk' })); await sleep(300) }
const action = talkState?.status === 'paused' ? 'resume' : 'start_talk'
speaker.send(JSON.stringify({ type: 'action', action }))
await sleep(1500)

const silence = Buffer.alloc(FRAME)
const frames = []
for (let i = 0; i < pcm.length; i += FRAME) frames.push(pcm.subarray(i, i + FRAME))
frames.push(silence, silence, silence)
for (const f of frames) { speaker.send(f); await sleep(500) }

for (let i = 0; i < 16 && captions === 0; i++) await sleep(500)
if (!flag('keep-live')) speaker.send(JSON.stringify({ type: 'action', action: 'pause' }))
await sleep(300)
console.log(captions ? `\nOK: ${captions} caption(s) received.` : '\nNo captions. Check the server log (missing OPENAI_API_KEY?).')
attendee.close(); speaker.close()
process.exit(0)
