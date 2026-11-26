import type { TalkRoom } from './talk-room'

/** Bindings and secrets available to the Worker and the Durable Object. */
export interface Env {
  TALK: DurableObjectNamespace<TalkRoom>
  /** Secret. Local: apps/server/.dev.vars · Cloudflare: `wrangler secret put OPENAI_API_KEY`. */
  OPENAI_API_KEY?: string
  /** Secret, used from Phase 1. */
  TELEGRAM_BOT_TOKEN?: string
  TELEGRAM_WEBHOOK_SECRET?: string
  PAIRING_SECRET?: string
  /** Plain vars from wrangler.toml. */
  STT_MODEL: string
  STT_DELAY: string
  STT_LANGUAGE: string
  /** "1" only in local wrangler dev. */
  DEV_RESET?: string
}
