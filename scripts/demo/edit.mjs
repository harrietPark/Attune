// Cuts the submission video from a stage recording (npm run demo:record) and two stock clips:
// opening and payoff seen through the speaker's eyes with the real lens frames on top, the stage
// recording in between, title and end cards. Writes recordings/attune-video-<time>.mp4 and a cue sheet
// with the time of every voice-over line.
//
//   node scripts/demo/edit.mjs [--take recordings/attune-demo-<time>.mp4] [--vo <folder of vo1.m4a … vo9b.m4a>]
//
// Needs in recordings/: stock/pexels-8717005-speaker-view.mp4, stock/pexels-8716442-room.mp4
// (free Pexels clips, see docs/DEMO_VIDEO.md), lens-overlays/*.png, and the take's .chapters.txt.
// Needs macOS (swift) and Google Chrome.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const rec = join(root, 'recordings')
const argv = process.argv.slice(2)
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d }
const chrome = arg('chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
const take = arg('take', join(rec, readdirSync(rec).filter((f) => /^attune-demo-\d+\.mp4$/.test(f)).sort().at(-1) ?? ''))
const speakerView = join(rec, 'stock/pexels-8717005-speaker-view.mp4') // 2160×3840, 13.5 s
const room = join(rec, 'stock/pexels-8716442-room.mp4') // 1920×1080, 19.9 s
const lens = (n) => join(rec, 'lens-overlays', readdirSync(join(rec, 'lens-overlays')).find((f) => f.includes(n)))
const logo = join(root, 'docs/media/logo/attune-logo.svg')
for (const f of [take, speakerView, room]) if (!existsSync(f)) throw new Error(`missing ${f}`)

// ---- the stage take: chapter times by step ------------------------------------------------------------
const chapters = readFileSync(take.replace(/\.mp4$/, '.chapters.txt'), 'utf8').trim().split('\n').map((l) => {
  const [, m, s, label] = l.match(/^(\d+):(\d+)\s+(.*)$/)
  return { t: Number(m) * 60 + Number(s), label }
})
const at = (text) => {
  const c = chapters.find((x) => x.label.includes(text))
  if (!c) throw new Error(`no chapter "${text}" in the take`)
  return c.t
}
const T = {
  join: at('Attendees join'), start: at('starts the talk'), mina: at('She taps once'), signal: at('quiet signal'),
  card: at('who is lost'), explain: at('explains it again'), ask6: at('asks only those six'), result: at('Done: the result'),
  askRoom: at('asks the room'), leo: at('asks a question, anonymously'), readQ: at('top question'), end: at('ends the talk'),
  notes: at('notes'),
}

// ---- layers: HTML rendered by Chrome into transparent 1920×1080 PNGs --------------------------------
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
const work = join(rec, `edit-${stamp}`)
mkdirSync(work, { recursive: true })
const page = (body, bg = 'transparent') => `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box} html,body{margin:0;width:1920px;height:1080px;background:${bg};overflow:hidden;
font-family:-apple-system,"SF Pro Display","Helvetica Neue",sans-serif;color:#fff;-webkit-font-smoothing:antialiased}
</style></head><body>${body}</body></html>`
const made = {}
function layer(name, body, bg) {
  if (made[name]) return made[name]
  const html = join(work, `${name}.html`)
  const png = join(work, `${name}.png`)
  writeFileSync(html, page(body, bg))
  execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files',
    '--default-background-color=00000000', '--window-size=1920,1080', `--screenshot=${png}`, `file://${html}`], { stdio: 'ignore' })
  return (made[name] = png)
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const subtitle = (name, text) => layer(name, `<div style="position:absolute;left:50%;bottom:64px;transform:translateX(-50%);width:max-content;
  max-width:1600px;text-align:center;font-size:46px;line-height:1.3;font-weight:600;padding:14px 30px;background:rgba(0,0,0,.64);border-radius:12px">${esc(text)}</div>`)
const LABEL = layer('label', `<div style="position:absolute;left:40px;top:32px;font-size:27px;font-weight:500;color:rgba(255,255,255,.9);
  text-shadow:0 1px 4px rgba(0,0,0,.8)">Simulated view through G2 · lens content is the real app</div>`)
const GLASS = layer('glass', `<div style="position:absolute;inset:0;background:linear-gradient(rgba(0,0,0,.62),rgba(0,0,0,.3) 40%,rgba(0,0,0,0) 70%)"></div>`)
const hud = (name, png, top) => layer(name, `<img src="file://${png}" style="position:absolute;left:50%;top:${top}px;width:1130px;transform:translateX(-50%);
  filter:drop-shadow(0 0 2px rgba(60,255,122,.85)) drop-shadow(0 0 14px rgba(60,255,122,.35))">`)
const badge = (name, x, y) => layer(name, `<div style="position:absolute;left:${x - 40}px;top:${y - 40}px;width:80px;height:80px;border-radius:50%;
  background:#ffb547;box-shadow:0 0 0 8px rgba(255,181,71,.3),0 4px 18px rgba(0,0,0,.5);display:grid;place-items:center;color:#2b1d10;font-weight:800;font-size:54px">?</div>`)
const PIP = [1567, 407, 312, 632]
const PIP_FRAME = layer('pip-frame', `<div style="position:absolute;left:${PIP[0]}px;top:${PIP[1]}px;width:${PIP[2]}px;height:${PIP[3]}px;border-radius:30px;
  box-shadow:0 0 0 4px rgba(255,255,255,.92),0 12px 40px rgba(0,0,0,.55)"></div><div style="position:absolute;left:${PIP[0]}px;top:${PIP[1] - 54}px;width:${PIP[2]}px;text-align:center">
  <span style="background:rgba(0,0,0,.7);padding:6px 14px;border-radius:8px;font-size:24px;font-weight:600">Mina · Telegram</span></div>`)
const TAP = layer('tap', `<div style="position:absolute;left:1290px;top:610px;padding:8px 18px;border-radius:999px;border:2.5px solid #3cff7a;color:#3cff7a;
  background:rgba(0,0,0,.62);font-weight:700;font-size:30px">● Tap</div>`)
const speed = (r) => layer(`speed-${r}`, `<div style="position:absolute;left:760px;top:24px;padding:5px 16px;border-radius:999px;border:2px solid #3cff7a;
  color:#3cff7a;background:rgba(0,0,0,.7);font-weight:700;font-size:26px">×${r}</div>`)
const TITLE = layer('title', `<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px">
  <img src="file://${logo}" style="width:230px;height:230px"><div style="font-size:132px;font-weight:800;letter-spacing:-.01em">Attune</div>
  <div style="font-size:44px;color:#b9bec7">Know when your audience is lost, while you’re still talking.</div></div>`, '#0d0e10')
const PLACEHOLDER = layer('placeholder', `<div style="position:absolute;inset:64px;border:4px dashed #4a4f58;border-radius:30px"></div>
  <div style="position:absolute;left:0;right:0;top:230px;text-align:center">
  <span style="display:inline-block;padding:10px 24px;border-radius:10px;background:#fde9d9;color:#8a3b07;font-weight:800;font-size:34px">PLACEHOLDER · replace with your phone recording (P1 · P2)</span>
  <div style="margin-top:70px;font-size:70px;font-weight:700">Before the talk: <span style="color:#3cff7a">/new</span> in Telegram</div>
  <div style="margin-top:28px;font-size:42px;color:#b9bec7">QR on your slide · Copy link · Share to a group → people tap Join</div></div>`, '#121418')
const END = layer('end', `<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">
  <div style="display:flex;align-items:center;gap:30px"><img src="file://${logo}" style="width:170px;height:170px"><span style="font-size:120px;font-weight:800">Attune</span></div>
  <div style="margin-top:18px;font-size:44px;color:#e6e8eb">Know when your audience is lost, while you’re still talking.</div>
  <div style="margin-top:46px;font-size:36px;color:#3cff7a;font-weight:600">Free for the audience. Speakers and event teams pay.</div>
  <div style="margin-top:40px;font-size:32px;color:#b9bec7">Track 01 Messaging &amp; News · Best Telegram · github.com/harrietPark/Attune</div>
  <div style="margin-top:56px;font-size:24px;color:#8d929b">Lens: Even Hub simulator. Transcription, AI and Telegram are real. Opening and closing: Pexels footage with a simulated G2 view.</div></div>`, '#0d0e10')

// ---- the timeline ---------------------------------------------------------------------------------------
const segments = [], layers = [], pips = [], audio = [], cues = []
let now = 0
const seg = (dur, s = {}) => { segments.push({ dur, ...s }); const start = now; now += dur; return start }
const lay = (png, a, b, fade = 0.3, rect) => layers.push({ png, at: a, to: b, fade, ...(rect ? { rect } : {}) })
const stage = (from, to, rate = 1, withAudio = rate === 1) => {
  const start = seg((to - from) / rate, { src: take, from, rate })
  if (withAudio) audio.push({ src: take, from, dur: to - from, at: start })
  if (rate !== 1) lay(speed(rate), start, now, 0.15)
  return start
}
// A voice-over line starts at `a`; with `b` it is also burned in as a subtitle until then.
const vo = (n, text, a, b) => { cues.push({ n, text, at: a }); if (b) lay(subtitle(`vo${n}`, text), a - 0.2, b, 0.25) }
const SPEAKER_CROP = [0, 1312, 2160, 1215] // the middle 16:9 band of the portrait clip

// 1. Problem: the speaker's view
let s = seg(12, { src: speakerView, from: 0.3, crop: SPEAKER_CROP })
vo('1', 'When I give a talk, I always ask: does that make sense? And nobody ever says no.', s + 1.0, s + 11.6)
// 2. Problem: why nobody says so
s = seg(14, { src: room, from: 0 })
vo('2', 'Nobody wants to be the one who raises a hand. I can’t stop mid-sentence to check a laptop. And a form after the talk is too late.', s + 1.5, s + 13.6)
lay(badge('q1', 420, 250), s + 4.0, s + 13.6, 0.4)
lay(badge('q2', 960, 300), s + 5.0, s + 13.6, 0.4)
lay(badge('q3', 1350, 150), s + 6.0, s + 13.6, 0.4)
// 3. Fix: the same view through G2, Mina's phone in the corner
s = seg(11, { src: speakerView, from: 1.4, crop: SPEAKER_CROP })
const pipFrom = T.mina - 0.5, pipRate = 2, pipAt = s + 0.4, pipTo = s + 7.2
pips.push({ at: pipAt, to: pipTo, src: take, from: pipFrom, rate: pipRate, crop: [888, 128, 470, 952], rect: PIP, radius: 30 })
lay(PIP_FRAME, pipAt, pipTo, 0.3)
lay(LABEL, s, s + 11, 0.3)
lay(GLASS, s + 0.2, s + 11, 0.5)
const signalAt = pipAt + (T.signal + 3 - pipFrom) / pipRate // the corner signal lands ~3 s after the chapter starts
lay(hud('hud-signal', lens('signal'), 50), signalAt, s + 7.6, 0.3)
lay(TAP, s + 7.2, s + 8.2, 0.15)
lay(hud('hud-lost', lens('lost-card'), 50), s + 7.6, s + 11, 0.25)
vo('3', 'So now, anyone who’s lost taps once in Telegram. And I see it on my glasses, while I’m still talking.', s + 1.5, s + 10.6)
// title
s = seg(3, { fill: '#0d0e10' })
lay(TITLE, s, s + 3, 0.35)
// 4. Setup in Telegram (placeholder for the phone shots) + the real join
s = seg(6, { fill: '#121418' })
lay(PLACEHOLDER, s, s + 6, 0.2)
vo('4', 'Before the talk, I send /new to the bot and put the QR on my slide. People join in one tap. No app to install.', s + 0.6, s + 5.9)
stage(T.join, T.start, 1, false) // nobody speaks yet
// 5. Tap 1
s = stage(T.start, T.mina, 3)
s = stage(T.mina, T.explain)
vo('5', 'Six people tapped at the same sentence. One tap shows me how many, and exactly which sentence lost them. So I know what to explain again.', s + 6.1) // after “We count seats…”
// 6. Tap 2 and 3
s = stage(T.explain, T.result + 4)
vo('6', 'I explain it with an example. One more tap asks only those six if it’s clearer now. Nobody else is interrupted. Five of six got it.', s + 9.6) // after the explanation
// 7. Poll and questions
s = stage(T.askRoom, T.leo)
vo('7a', 'If I ask the room a question out loud, it becomes a poll. Nothing goes out until I tap.', s + 7.3) // after the question
s = stage(T.leo, T.readQ, 3)
vo('7b', 'Questions come in anonymously, for when I’m ready.', s + 0.3)
stage(T.readQ, T.end - 1)
// 8. After the talk
s = stage(T.end, T.end + 12)
vo('8', 'When the talk ends, the transcript is deleted. I get a recap, and everyone who got lost gets their own notes in Telegram.', s + 2.6) // after “Thank you!”
stage(T.notes, T.notes + 6)
// 9. Payoff: the room again, through G2
s = seg(9, { src: room, from: 5 })
lay(LABEL, s, s + 9, 0.3)
lay(GLASS, s, s + 9, 0.4)
lay(hud('hud-result', lens('result'), -150), s + 0.6, s + 9, 0.4)
vo('9', 'Six people got lost, and nobody had to raise a hand. I knew in seconds, and I never looked away from the room.', s + 0.9, s + 8.8)
// end card
s = seg(7, { fill: '#0d0e10' })
lay(END, s, s + 7, 0.4)
vo('9b', 'This is Attune, for Even G2.', s + 0.9)

if (now > 180) throw new Error(`too long: ${now.toFixed(1)} s`)
// Voice-over: vo1.m4a … vo9b.m4a (or .wav/.mp3/.aiff) from --vo <folder>, placed at the cue times.
const voDir = arg('vo')
const voice = []
if (voDir) for (const c of cues) {
  const f = ['m4a', 'wav', 'mp3', 'aiff'].map((x) => join(voDir, `vo${c.n}.${x}`)).find(existsSync)
  if (f) voice.push({ src: f, from: 0, dur: 30, at: c.at })
  else console.log(`no voice-over file for VO ${c.n} in ${voDir}`)
}
const edit = { width: 1920, height: 1080, fps: 30, segments, pips, layers, audio, voice }
writeFileSync(join(work, 'edit.json'), JSON.stringify(edit, null, 1))
const out = join(rec, `attune-video-${stamp}.mp4`)
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`
writeFileSync(out.replace(/\.mp4$/, '.cues.txt'), `Voice-over cues for ${out.split('/').at(-1)} (${clock(now)} long)\n\n` +
  cues.sort((a, b) => a.at - b.at).map((c) => `${clock(c.at)}  VO ${c.n}  ${c.text}`).join('\n') + '\n')
console.log(`timeline ${now.toFixed(1)} s, ${segments.length} segments, ${layers.length} layers → composing`)
execFileSync('swift', [join(here, 'compose.swift'), join(work, 'edit.json'), out], { stdio: 'inherit' })
console.log(`cues: ${out.replace(/\.mp4$/, '.cues.txt')}`)
