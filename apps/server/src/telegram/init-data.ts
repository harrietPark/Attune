// Telegram Mini App identity: verify `initData` and turn the user into an anonymous per-talk key.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app

const enc = new TextEncoder()

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', k, enc.encode(data))
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export interface TelegramUser {
  id: string
  startParam: string | null
  authDate: number
}

/** The data-check-string: every field except `hash`, sorted by key, as `key=value` lines. */
export function dataCheckString(params: URLSearchParams): string {
  return [...params.entries()]
    .filter(([k]) => k !== 'hash')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
}

export async function signInitData(fields: Record<string, string>, botToken: string): Promise<string> {
  const params = new URLSearchParams(fields)
  const secret = await hmac(enc.encode('WebAppData'), botToken)
  params.set('hash', hex(await hmac(secret, dataCheckString(params))))
  return params.toString()
}

/**
 * Returns the Telegram user when `initData` is signed with this bot's token and is younger than
 * `maxAgeS`, otherwise null.
 */
export async function verifyInitData(
  initData: string,
  botToken: string,
  maxAgeS = 24 * 3600,
  nowS = Math.floor(Date.now() / 1000),
): Promise<TelegramUser | null> {
  const params = new URLSearchParams(initData)
  const hash = params.get('hash')
  if (!hash || !botToken) return null
  const secret = await hmac(enc.encode('WebAppData'), botToken)
  const calc = hex(await hmac(secret, dataCheckString(params)))
  if (!sameHex(calc, hash.toLowerCase())) return null
  const authDate = Number(params.get('auth_date'))
  if (!Number.isFinite(authDate) || nowS - authDate > maxAgeS) return null
  try {
    const user = JSON.parse(params.get('user') ?? 'null') as { id?: number } | null
    if (!user?.id) return null
    return { id: String(user.id), startParam: params.get('start_param'), authDate }
  } catch {
    return null
  }
}

/**
 * Anonymous key for one person in one talk. The same person gets the same key on every device and
 * reconnect, but keys cannot be linked across talks or back to a Telegram account without the secret.
 */
export async function attendeeKey(talkId: string, who: string, secret: string): Promise<string> {
  return hex(await hmac(enc.encode(secret), `${talkId}:${who}`)).slice(0, 16)
}

export const GUEST_ID = /^[A-Za-z0-9_-]{8,64}$/
