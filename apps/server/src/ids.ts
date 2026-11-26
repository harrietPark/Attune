// Random ids and codes for talks and glasses pairing (Web Crypto; same in Workers and Node).

const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n))

const TALK_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'

/** Short talk id for links and QR codes, e.g. "k7m2qxr9ta". */
export function newTalkId(len = 10): string {
  return [...randomBytes(len)].map((b) => TALK_ALPHABET[b % TALK_ALPHABET.length]).join('')
}

export function newCode(): string {
  const n = new DataView(randomBytes(4).buffer).getUint32(0) % 1_000_000
  return String(n).padStart(6, '0')
}

export function newSecret(bytes = 24): string {
  return btoa(String.fromCharCode(...randomBytes(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** "482 913" or "482913" → "482913"; anything else → null. */
export function parseCode(text: string): string | null {
  const m = /^\s*(\d{3})\s?(\d{3})\s*$/.exec(text)
  return m ? m[1] + m[2] : null
}
