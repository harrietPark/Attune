// The Attune bot (Telegram Bot API over the webhook, no library needed for this size).
//
// Speakers:  /new → title → talk card: QR for the slides, Copy link, Share to a group (inline mode,
//            the bot never joins the group), preview. Pair the glasses by sending the 6-digit code
//            shown on the lens, or with the deep link t.me/<bot>?start=pair_<id>.
// Attendees: the QR / link opens the Mini App on the talk (t.me/<bot>?startapp=<talk>).
import type { PairResult, TalkRecord } from '../directory'
import type { Env } from '../env'
import { parseCode } from '../ids'

export const TALK_ID = /^[a-zA-Z0-9_-]{1,40}$/
const TITLE_PROMPT = 'What’s your talk called? Reply with the title.'

interface User { id: number; first_name?: string; is_bot?: boolean }
interface Message {
  message_id: number
  chat: { id: number; type: string }
  from?: User
  text?: string
  reply_to_message?: Message
}
interface InlineQuery { id: string; from: User; query: string }
export interface Update { message?: Message; inline_query?: InlineQuery }

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)

async function call(env: Env, method: string, body: object): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = (await res.json().catch(() => null)) as { ok?: boolean; error_code?: number; result?: unknown } | null
  if (!json?.ok) console.log(`[bot] ${method} failed: HTTP ${json?.error_code ?? res.status}`)
  return json?.result
}

/** A message from the bot to someone who has a chat with it (or allowed it to write). True when delivered. */
export async function sendText(env: Env, chatId: string, html: string): Promise<boolean> {
  if (!env.TELEGRAM_BOT_TOKEN) return false
  const result = await call(env, 'sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } })
  return !!result
}

const directory = (env: Env) => env.DIRECTORY.get(env.DIRECTORY.idFromName('main'))

/** What attendees scan or tap: opens the bot's Main Mini App with the talk as start_param. */
export function joinLink(env: Env, talkId: string): string {
  return `https://t.me/${env.BOT_USERNAME}?startapp=${talkId}`
}

export function miniAppUrl(origin: string, talk: string): string {
  return `${origin}/app/?talk=${encodeURIComponent(talk)}`
}

export async function handleUpdate(update: Update, env: Env, origin: string): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) return
  if (update.inline_query) return onInlineQuery(update.inline_query, env)
  const msg = update.message
  if (!msg?.text || !msg.from || msg.chat.type !== 'private') return
  const chat = msg.chat.id
  const uid = String(msg.from.id)
  const text = msg.text.trim()
  const [command, ...rest] = text.split(/\s+/)
  const arg = rest.join(' ')

  if (command === '/start' && arg.startsWith('pair_')) return replyPairing(env, chat, uid, await directory(env).pairConfirm({ link: arg.slice(5) }, uid))
  if (command === '/start' && arg.startsWith('join_')) return sendJoin(env, chat, origin, arg.slice(5))
  if (command === '/start' || command === '/help') return sendWelcome(env, chat)
  if (command === '/new') {
    if (arg) return createTalk(env, chat, uid, origin, arg)
    await call(env, 'sendMessage', {
      chat_id: chat,
      text: TITLE_PROMPT,
      reply_markup: { force_reply: true, input_field_placeholder: 'Pricing that scales' },
    })
    return
  }
  if (msg.reply_to_message?.from?.is_bot && msg.reply_to_message.text === TITLE_PROMPT) return createTalk(env, chat, uid, origin, text)
  if (command === '/talks') return sendTalks(env, chat, uid, origin)
  const code = parseCode(text)
  if (code) return replyPairing(env, chat, uid, await directory(env).pairConfirm({ code }, uid))
  await call(env, 'sendMessage', {
    chat_id: chat,
    text: 'Send /new to create a talk, or the 6-digit code from your glasses to connect them.',
  })
}

async function sendWelcome(env: Env, chat: number): Promise<void> {
  await call(env, 'sendMessage', {
    chat_id: chat,
    parse_mode: 'HTML',
    text:
      '<b>Attune</b> lets a speaker read the room without looking away.\n\n' +
      '<b>Speakers:</b> /new creates a talk and gives you a QR for your slides. ' +
      'To connect your Even G2, open Attune on the glasses and send me the 6-digit code they show.\n\n' +
      '<b>Attendees:</b> scan the QR on the slides or tap the link the speaker shared. ' +
      'You stay anonymous: the speaker sees how many people got lost and where, never who.',
  })
}

async function createTalk(env: Env, chat: number, uid: string, origin: string, title: string): Promise<void> {
  const clean = title.replace(/\s+/g, ' ').trim().slice(0, 80)
  if (clean.length < 2) {
    await call(env, 'sendMessage', { chat_id: chat, text: 'That title is too short. Send /new to try again.' })
    return
  }
  const talk = await directory(env).createTalk(uid, clean)
  await env.TALK.get(env.TALK.idFromName(talk.id)).setup(talk.id, talk.title, uid)
  await sendTalkCard(env, chat, origin, talk)
}

/** The speaker's card for a talk: QR for slides, link, sharing. */
async function sendTalkCard(env: Env, chat: number, origin: string, talk: TalkRecord): Promise<void> {
  const link = joinLink(env, talk.id)
  await call(env, 'sendPhoto', {
    chat_id: chat,
    photo: `${origin}/qr/${talk.id}.png`,
    parse_mode: 'HTML',
    caption:
      `<b>${esc(talk.title)}</b> is ready.\n\n` +
      'Put this QR on your first slide, or share the link. People join in Telegram with one tap, no app or sign-up.\n\n' +
      'On your glasses, open Attune: this talk is waiting there. Recording starts only when you tap Start.\n\n' +
      link,
    reply_markup: {
      inline_keyboard: [
        [{ text: 'Share to a group', switch_inline_query_chosen_chat: { query: `talk ${talk.id}`, allow_group_chats: true, allow_channel_chats: true, allow_user_chats: true } }],
        [{ text: 'Copy link', copy_text: { text: link } }, { text: 'Open as attendee', url: link }],
      ],
    },
  })
}

async function sendTalks(env: Env, chat: number, uid: string, origin: string): Promise<void> {
  const talks = await directory(env).talksOf(uid, 5)
  if (talks.length === 0) {
    await call(env, 'sendMessage', { chat_id: chat, text: 'No talks yet. Send /new to create one.' })
    return
  }
  const next = talks.find((t) => !t.ended)
  if (next) await sendTalkCard(env, chat, origin, next)
  const older = talks.filter((t) => t !== next)
  if (older.length) {
    await call(env, 'sendMessage', {
      chat_id: chat,
      text: `Earlier talks:\n${older.map((t) => `• ${t.title}${t.ended ? ' (ended)' : ''}`).join('\n')}`,
    })
  }
}

async function sendJoin(env: Env, chat: number, origin: string, talkId: string): Promise<void> {
  const talk = TALK_ID.test(talkId) ? await directory(env).talk(talkId) : null
  await call(env, 'sendMessage', {
    chat_id: chat,
    parse_mode: 'HTML',
    text: `${talk ? `<b>${esc(talk.title)}</b>\n\n` : ''}Tap to join. You stay anonymous: the speaker sees counts, never names.`,
    reply_markup: { inline_keyboard: [[{ text: 'Join the talk', web_app: { url: miniAppUrl(origin, talk?.id ?? 'demo') } }]] },
  })
}

async function replyPairing(env: Env, chat: number, uid: string, result: PairResult): Promise<void> {
  let text: string
  if (result === 'ok') {
    const next = await directory(env).nextTalk(uid)
    text = next
      ? `Glasses connected ✓\n\nYour next talk is on the lens: “${next.title}”. Tap the touchpad to start it when you’re ready.`
      : 'Glasses connected ✓\n\nCreate a talk with /new and it shows up on your lens.'
  } else if (result === 'expired') text = 'That code has expired. Your glasses show a new one; send that instead.'
  else if (result === 'too_many') text = 'Too many wrong codes. Wait 10 minutes and try again.'
  else text = 'No glasses are waiting for that code. Check the 6 digits on your lens.'
  await call(env, 'sendMessage', { chat_id: chat, text })
}

/** Inline mode: share a talk into any chat. The message carries a Join link; the bot never joins. */
async function onInlineQuery(q: InlineQuery, env: Env): Promise<void> {
  const dir = directory(env)
  const wanted = /^talk\s+([a-z0-9]{6,40})$/.exec(q.query.trim())
  let talks: TalkRecord[]
  if (wanted) {
    const t = await dir.talk(wanted[1])
    talks = t ? [t] : []
  } else {
    talks = (await dir.talksOf(String(q.from.id), 5)).filter((t) => !t.ended)
  }
  await call(env, 'answerInlineQuery', {
    inline_query_id: q.id,
    cache_time: 0,
    is_personal: true,
    results: talks.map((t) => ({
      type: 'article',
      id: t.id,
      title: `Share “${t.title}”`,
      description: 'Posts a Join button. Attune never joins the chat.',
      input_message_content: {
        parse_mode: 'HTML',
        message_text:
          `<b>${esc(t.title)}</b>\n\n` +
          'Join to follow live captions and tell the speaker, anonymously, when you didn’t get something.',
      },
      reply_markup: { inline_keyboard: [[{ text: 'Join the talk', url: joinLink(env, t.id) }]] },
    })),
    ...(talks.length === 0 ? { button: { text: 'Create a talk first', start_parameter: 'new' } } : {}),
  })
}
