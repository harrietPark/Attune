import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { Env } from './env'
import { qrPng } from './qr'
import { TALK_ID, handleUpdate, joinLink, type Update } from './telegram/bot'

export { Directory } from './directory'
export { TalkRoom } from './talk-room'

const app = new Hono<{ Bindings: Env }>()
const directory = (env: Env) => env.DIRECTORY.get(env.DIRECTORY.idFromName('main'))

// The Even app WebView enforces CORS even for whitelisted hosts.
app.use('*', cors())

app.get('/health', (c) =>
  c.json({
    ok: true,
    service: 'attune',
    sttModel: c.env.STT_MODEL,
    aiModel: c.env.AI_MODEL,
    bot: c.env.BOT_USERNAME,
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

// QR for the slides: the join link of a talk, as a PNG (Telegram fetches it for the talk card).
app.get('/qr/:file', async (c) => {
  const m = /^([a-zA-Z0-9_-]{1,40})\.png$/.exec(c.req.param('file'))
  if (!m) return c.text('Not found', 404)
  const png = await qrPng(joinLink(c.env, m[1]))
  return new Response(png, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' } })
})

// ---- glasses pairing: the lens shows a 6-digit code, the speaker sends it to the bot ---------

app.post('/pair/start', async (c) => {
  const p = await directory(c.env).pairStart()
  return c.json({ code: p.code, nonce: p.nonce, expiresAt: p.expiresAt, bot: c.env.BOT_USERNAME, link: `https://t.me/${c.env.BOT_USERNAME}?start=pair_${p.link}` })
})

app.get('/pair/status', async (c) => {
  const nonce = c.req.query('nonce') ?? ''
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(nonce)) return c.json({ state: 'expired' })
  return c.json(await directory(c.env).pairStatus(nonce))
})

/** The talk the paired glasses should open: the speaker's newest talk that has not ended. */
app.get('/speaker/talk', async (c) => {
  const token = /^Bearer (.+)$/.exec(c.req.header('Authorization') ?? '')?.[1] ?? ''
  const dir = directory(c.env)
  const uid = await dir.speakerOf(token)
  if (!uid) return c.json({ error: 'not paired' }, 401)
  const talk = await dir.nextTalk(uid)
  return c.json({ talk: talk ? { id: talk.id, title: talk.title } : null, bot: c.env.BOT_USERNAME })
})

// Telegram bot webhook. Telegram sends our secret in a header; anything else is rejected.
app.post('/telegram/webhook', async (c) => {
  const secret = c.env.TELEGRAM_WEBHOOK_SECRET
  if (!secret || c.req.header('X-Telegram-Bot-Api-Secret-Token') !== secret) return c.text('Forbidden', 403)
  const update = (await c.req.json().catch(() => null)) as Update | null
  if (update) c.executionCtx.waitUntil(handleUpdate(update, c.env, new URL(c.req.url).origin))
  return c.text('ok')
})

// The Mini App's files are static assets under /app/ (deployed environments).
app.get('/', (c) => (c.env.ASSETS ? c.redirect('/app/') : c.text('Attune server: try /health')))

app.notFound((c) => c.text('Not found', 404))

export default app
