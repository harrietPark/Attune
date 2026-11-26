import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { Env } from './env'
import { TALK_ID, handleUpdate } from './telegram/bot'

export { TalkRoom } from './talk-room'

const app = new Hono<{ Bindings: Env }>()

// The Even app WebView enforces CORS even for whitelisted hosts.
app.use('*', cors())

app.get('/health', (c) =>
  c.json({
    ok: true,
    service: 'attune',
    sttModel: c.env.STT_MODEL,
    aiModel: c.env.AI_MODEL,
    openaiKey: c.env.OPENAI_API_KEY ? 'set' : 'missing',
    telegramBot: c.env.TELEGRAM_BOT_TOKEN ? 'set' : 'missing',
    guests: c.env.ALLOW_GUESTS === '1',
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

// Telegram bot webhook. Telegram sends our secret in a header; anything else is rejected.
app.post('/telegram/webhook', async (c) => {
  const secret = c.env.TELEGRAM_WEBHOOK_SECRET
  if (!secret || c.req.header('X-Telegram-Bot-Api-Secret-Token') !== secret) return c.text('Forbidden', 403)
  const update = await c.req.json().catch(() => null)
  if (update) c.executionCtx.waitUntil(handleUpdate(update, c.env, new URL(c.req.url).origin))
  return c.text('ok')
})

// The Mini App's files are static assets under /app/ (deployed environments).
app.get('/', (c) => (c.env.ASSETS ? c.redirect('/app/') : c.text('Attune server: try /health')))

app.notFound((c) => c.text('Not found', 404))

export default app
