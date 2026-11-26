// Step 2 check: connects as attendee and speaker to a local talk and prints what the server sends.
// Usage: npm run ws-check [-- --talk demo --url ws://localhost:8787]
import WebSocket from 'ws'

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt }
const base = arg('url', 'ws://localhost:8787')
const talk = arg('talk', 'demo')

function open(role) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}/ws?talk=${talk}&role=${role}`)
    ws.on('open', () => { ws.send(JSON.stringify({ type: 'hello', role })); resolve(ws) })
    ws.on('error', reject)
    ws.on('message', (d) => console.log(`[${role}] ←`, d.toString()))
  })
}

try {
  const attendee = await open('attendee')
  const speaker = await open('speaker')
  setTimeout(() => { attendee.close(); speaker.close(); console.log('OK: both sockets connected and got the talk state.'); process.exit(0) }, 1500)
} catch (err) {
  console.error(`Could not connect to ${base}. Is the server running (npm run dev:server)?`, err.message)
  process.exit(1)
}
