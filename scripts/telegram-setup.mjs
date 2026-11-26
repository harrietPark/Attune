// Points the bot at a deployed Worker: webhook (with the secret header), menu button, commands.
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
await tg('setWebhook', { url: `${base}/telegram/webhook`, secret_token: secret, allowed_updates: ['message'], drop_pending_updates: true })
await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Join', web_app: { url: `${base}/app/?talk=demo` } } })
await tg('setMyCommands', { commands: [{ command: 'start', description: 'Join the talk' }] })
const info = await tg('getWebhookInfo')
if (info.result?.last_error_message) console.log(`last webhook error: ${info.result.last_error_message}`)
console.log(`\nOpen https://t.me/${me.result?.username} and send /start, or tap the Join menu button.`)
