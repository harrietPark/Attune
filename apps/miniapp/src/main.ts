// Phase 0 dev view: joins the demo talk as an attendee and shows live captions.
// The real Mini App (Telegram WebApp, join, Didn't get that, questions) arrives in step 5.
import { formatClock, type ServerMessage } from '@attune/protocol'

const talkId = new URLSearchParams(location.search).get('talk') ?? 'demo'
const $ = (id: string) => document.getElementById(id)!
const proto = location.protocol === 'https:' ? 'wss' : 'ws'

function connect(): void {
  const ws = new WebSocket(`${proto}://${location.host}/ws?talk=${encodeURIComponent(talkId)}&role=attendee`)
  ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', role: 'attendee' }))
  ws.onclose = () => { $('status').textContent = 'Reconnecting…'; setTimeout(connect, 2000) }
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data as string) as ServerMessage
    if (m.type === 'talk') {
      $('title').textContent = m.talk.title
      $('status').textContent = `${m.talk.status} · ${m.talk.people} here`
    } else if (m.type === 'caption_partial') {
      $('partial').textContent = m.text
    } else if (m.type === 'caption') {
      $('partial').textContent = ''
      const p = document.createElement('p')
      const t = document.createElement('time')
      t.textContent = formatClock(m.sentence.t0)
      p.append(t, m.sentence.text)
      $('caps').append(p)
      p.scrollIntoView({ block: 'end' })
    }
  }
}
connect()
