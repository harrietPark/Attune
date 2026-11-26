import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { Env } from './env'

export { TalkRoom } from './talk-room'

const TALK_ID = /^[a-zA-Z0-9_-]{1,40}$/

const app = new Hono<{ Bindings: Env }>()

// The Even app WebView enforces CORS even for whitelisted hosts.
app.use('*', cors())

app.get('/health', (c) =>
  c.json({
    ok: true,
    service: 'attune',
    sttModel: c.env.STT_MODEL,
    openaiKey: c.env.OPENAI_API_KEY ? 'set' : 'missing',
  }),
)

// /ws?talk=<id>&role=<speaker|attendee> → that talk's Durable Object.
app.get('/ws', (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') return c.text('Expected a WebSocket upgrade', 426)
  const talk = c.req.query('talk') ?? 'demo'
  if (!TALK_ID.test(talk)) return c.text('Bad talk id', 400)
  const stub = c.env.TALK.get(c.env.TALK.idFromName(talk))
  return stub.fetch(c.req.raw)
})

app.notFound((c) => c.text('Attune server: try /health', 404))

export default app
