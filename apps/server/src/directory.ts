import { DurableObject } from 'cloudflare:workers'
import type { Env } from './env'
import { newCode, newSecret, newTalkId } from './ids'

// One Directory for the whole app: which talks a speaker owns, glasses pairing codes, and the
// device tokens of paired glasses. Small, so a single Durable Object (named "main") is enough.

export interface TalkRecord {
  id: string
  title: string
  /** Telegram user id of the speaker. */
  ownerId: string
  createdAt: number
  ended: boolean
}

interface PairRecord {
  /** Secret the glasses poll with; never shown anywhere. */
  nonce: string
  /** For the Telegram deep link t.me/<bot>?start=pair_<link>. */
  link: string
  code: string
  expiresAt: number
  ownerId: string | null
  /** Given to the glasses once, on the first status poll after pairing. */
  token: string | null
}

export type PairResult = 'ok' | 'expired' | 'unknown' | 'too_many'

export const PAIR_TTL_MS = 10 * 60_000
const MAX_TRIES = 6
async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export class Directory extends DurableObject<Env> {
  // ---- talks --------------------------------------------------------------------

  async createTalk(ownerId: string, title: string): Promise<TalkRecord> {
    const talk: TalkRecord = { id: newTalkId(), title: title.trim().slice(0, 80), ownerId, createdAt: Date.now(), ended: false }
    const mine = (await this.ctx.storage.get<string[]>(`owner:${ownerId}`)) ?? []
    await this.ctx.storage.put({ [`talk:${talk.id}`]: talk, [`owner:${ownerId}`]: [...mine, talk.id].slice(-50) })
    return talk
  }

  async talk(id: string): Promise<TalkRecord | null> {
    return (await this.ctx.storage.get<TalkRecord>(`talk:${id}`)) ?? null
  }

  /** Newest first. */
  async talksOf(ownerId: string, limit = 5): Promise<TalkRecord[]> {
    const ids = ((await this.ctx.storage.get<string[]>(`owner:${ownerId}`)) ?? []).slice(-limit).reverse()
    const map = await this.ctx.storage.get<TalkRecord>(ids.map((id) => `talk:${id}`))
    return ids.map((id) => map.get(`talk:${id}`)).filter((t): t is TalkRecord => !!t)
  }

  /** The talk the glasses should open: the newest one that has not ended. */
  async nextTalk(ownerId: string): Promise<TalkRecord | null> {
    return (await this.talksOf(ownerId, 20)).find((t) => !t.ended) ?? null
  }

  async endTalk(id: string): Promise<void> {
    const talk = await this.talk(id)
    if (talk && !talk.ended) await this.ctx.storage.put(`talk:${id}`, { ...talk, ended: true })
  }

  // ---- glasses pairing -------------------------------------------------------------

  /** The glasses ask for a code; only they know the nonce they poll with. */
  async pairStart(): Promise<{ code: string; nonce: string; link: string; expiresAt: number }> {
    let code = newCode()
    for (let i = 0; i < 5 && (await this.ctx.storage.get(`code:${code}`)); i++) code = newCode()
    const rec: PairRecord = { nonce: newSecret(16), link: newSecret(12), code, expiresAt: Date.now() + PAIR_TTL_MS, ownerId: null, token: null }
    await this.ctx.storage.put({ [`pair:${rec.nonce}`]: rec, [`code:${code}`]: rec.nonce, [`link:${rec.link}`]: rec.nonce })
    await this.ctx.storage.setAlarm(Date.now() + PAIR_TTL_MS + 60_000)
    return { code, nonce: rec.nonce, link: rec.link, expiresAt: rec.expiresAt }
  }

  /** The speaker confirms in Telegram, with the 6-digit code or the deep link. */
  async pairConfirm(by: { code?: string; link?: string }, ownerId: string): Promise<PairResult> {
    const triesKey = `tries:${ownerId}`
    const tries = (await this.ctx.storage.get<{ n: number; since: number }>(triesKey)) ?? { n: 0, since: Date.now() }
    if (Date.now() - tries.since > PAIR_TTL_MS) Object.assign(tries, { n: 0, since: Date.now() })
    if (tries.n >= MAX_TRIES) return 'too_many'
    const nonce = by.link
      ? await this.ctx.storage.get<string>(`link:${by.link}`)
      : by.code ? await this.ctx.storage.get<string>(`code:${by.code}`) : undefined
    const rec = nonce ? await this.ctx.storage.get<PairRecord>(`pair:${nonce}`) : undefined
    if (!rec) {
      await this.ctx.storage.put(triesKey, { ...tries, n: tries.n + 1 })
      return 'unknown'
    }
    if (rec.expiresAt < Date.now() || rec.ownerId) return 'expired'
    const token = newSecret(32)
    await this.ctx.storage.put({
      [`pair:${rec.nonce}`]: { ...rec, ownerId, token },
      [`device:${await sha256(token)}`]: ownerId,
    })
    await this.ctx.storage.delete([`code:${rec.code}`, `link:${rec.link}`])
    return 'ok'
  }

  async pairStatus(nonce: string): Promise<{ state: 'waiting' | 'expired' } | { state: 'paired'; deviceToken: string }> {
    const rec = await this.ctx.storage.get<PairRecord>(`pair:${nonce}`)
    if (!rec) return { state: 'expired' }
    if (rec.token) {
      await this.ctx.storage.put(`pair:${nonce}`, { ...rec, token: null, expiresAt: 0 })
      return { state: 'paired', deviceToken: rec.token }
    }
    return rec.expiresAt < Date.now() || rec.ownerId ? { state: 'expired' } : { state: 'waiting' }
  }

  /** Telegram user id of the speaker these glasses belong to, or null. */
  async speakerOf(deviceToken: string): Promise<string | null> {
    if (!deviceToken) return null
    return (await this.ctx.storage.get<string>(`device:${await sha256(deviceToken)}`)) ?? null
  }

  /** Drops expired pairing records. */
  async alarm(): Promise<void> {
    const now = Date.now()
    const pairs = await this.ctx.storage.list<PairRecord>({ prefix: 'pair:' })
    const dead: string[] = []
    for (const [key, rec] of pairs) {
      if (rec.expiresAt < now - 60_000) dead.push(key, `code:${rec.code}`, `link:${rec.link}`)
    }
    if (dead.length) await this.ctx.storage.delete(dead)
    if (pairs.size > dead.length / 3) await this.ctx.storage.setAlarm(now + PAIR_TTL_MS)
  }
}
