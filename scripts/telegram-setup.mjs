// Points the bot at a deployed Worker: webhook (with the secret header), commands, menu button.
// Two settings only BotFather can change (see "Keys and accounts" in the README): inline mode (/setinline) and the
// Main Mini App (Bot Settings → Configure Mini App), which t.me/<bot>?startapp=<talk> links open.
//   npm run telegram:dev -- https://attune-dev.<account>.workers.dev
// Reads TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET from apps/server/.dev.vars and never prints them.
import { readFileSync } from 'node:fs'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
if (!/^https:\/\//.test(base)) { console.error('Give the Worker URL, e.g. https://attune-dev.<account>.workers.dev'); process.exit(1) }
const vars = Object.fromEntries(readFileSync(new URL('../apps/server/.dev.vars', import.meta.url), 'utf8').split('\n')
  .filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]))
const token = vars.TELEGRAM_BOT_TOKEN
const secret = vars.TELEGRAM_WEBHOOK_SECRET
if (!token || !secret) { console.error('TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET must be set in apps/server/.dev.vars'); process.exit(1) }

async function tg(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
  })
  const j = await res.json()
  console.log(`${method}: ${j.ok ? 'ok' : `failed (${j.description})`}`)
  return j
}

const me = await tg('getMe')
await tg('setWebhook', { url: `${base}/telegram/webhook`, secret_token: secret, allowed_updates: ['message', 'inline_query'], drop_pending_updates: true })
await tg('setChatMenuButton', { menu_button: { type: 'commands' } })
await tg('setMyCommands', {
  commands: [
    { command: 'new', description: 'Create a talk: QR for your slides and a link to share' },
    { command: 'talks', description: 'Your next talk and earlier ones' },
    { command: 'help', description: 'How Attune works' },
  ],
})
await tg('setMyShortDescription', { short_description: 'Tell the speaker “I didn’t get that”, anonymously. Speakers see it on Even G2 glasses.' })
const info = await tg('getWebhookInfo')
if (info.result?.last_error_message) console.log(`last webhook error: ${info.result.last_error_message}`)
console.log(`\nOpen https://t.me/${me.result?.username} and send /new.`)
console.log(`Inline mode (for "Share to a group"): ${me.result?.supports_inline_queries ? 'on' : 'OFF, turn it on in @BotFather with /setinline'}`)
