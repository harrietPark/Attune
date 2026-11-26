import type { TalkRoom } from './talk-room'

/** Bindings and secrets available to the Worker and the Durable Object. */
export interface Env {
  TALK: DurableObjectNamespace<TalkRoom>
  /** Static files of the Mini App (deployed environments only). */
  ASSETS?: Fetcher
  /** Secret. Local: apps/server/.dev.vars · Cloudflare: `wrangler secret put OPENAI_API_KEY`. */
  OPENAI_API_KEY?: string
  /** Secret: verifies Mini App `initData` and sends bot messages. */
  TELEGRAM_BOT_TOKEN?: string
  /** Secret: Telegram sends it in `X-Telegram-Bot-Api-Secret-Token` on every webhook call. */
  TELEGRAM_WEBHOOK_SECRET?: string
  /** Secret: also derives the anonymous per-talk attendee keys. */
  PAIRING_SECRET?: string
  /** Plain vars from wrangler.toml. */
  STT_MODEL: string
  STT_DELAY: string
  STT_LANGUAGE: string
  AI_MODEL: string
  /** "1" only in local wrangler dev. */
  DEV_RESET?: string
  /** "1" lets a browser outside Telegram join as a guest (local and dev, never prod). */
  ALLOW_GUESTS?: string
}
