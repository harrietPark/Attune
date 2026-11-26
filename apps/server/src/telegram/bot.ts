// Minimal bot for Phase 1: /start answers with a button that opens the Mini App on a talk.
// Phase 2 (step 12) replaces this with grammY: /new, QR for slides, share to a group.
import type { Env } from '../env'

export const TALK_ID = /^[a-zA-Z0-9_-]{1,40}$/

interface Update {
  message?: { chat: { id: number; type: string }; text?: string }
}

async function call(env: Env, method: string, body: object): Promise<void> {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) console.log(`[bot] ${method} failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`)
}

export function miniAppUrl(origin: string, talk: string): string {
  return `${origin}/app/?talk=${encodeURIComponent(talk)}`
}

export async function handleUpdate(update: Update, env: Env, origin: string): Promise<void> {
  const msg = update.message
  if (!msg?.text || msg.chat.type !== 'private' || !env.TELEGRAM_BOT_TOKEN) return
  const [command, payload] = msg.text.trim().split(/\s+/, 2)
  if (command !== '/start' && command !== '/join') return
  const talk = payload && TALK_ID.test(payload) ? payload : 'demo'
  await call(env, 'sendMessage', {
    chat_id: msg.chat.id,
    text:
      'Attune lets you tell the speaker “I didn’t get that” without raising your hand.\n\n' +
      'You stay anonymous: the speaker sees how many people got lost and where, never who.',
    reply_markup: { inline_keyboard: [[{ text: 'Join the talk', web_app: { url: miniAppUrl(origin, talk) } }]] },
  })
}
