import { describe, expect, it } from 'vitest'
import { attendeeKey, dataCheckString, signInitData, verifyInitData } from './init-data'

const TOKEN = '123456:TEST-token'
const NOW = 1_800_000_000

const fields = (over: Record<string, string> = {}) => ({
  auth_date: String(NOW - 60),
  query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
  user: JSON.stringify({ id: 42, first_name: 'Ada' }),
  start_param: 'demo',
  ...over,
})

describe('initData', () => {
  it('sorts fields and leaves out hash', () => {
    expect(dataCheckString(new URLSearchParams('b=2&hash=x&a=1'))).toBe('a=1\nb=2')
  })

  it('accepts data signed with the bot token', async () => {
    const data = await signInitData(fields(), TOKEN)
    expect(await verifyInitData(data, TOKEN, 86400, NOW)).toEqual({ id: '42', startParam: 'demo', authDate: NOW - 60 })
  })

  it('rejects another bot, tampering and old data', async () => {
    const data = await signInitData(fields(), TOKEN)
    expect(await verifyInitData(data, '999:other', 86400, NOW)).toBeNull()
    expect(await verifyInitData(data.replace('demo', 'other'), TOKEN, 86400, NOW)).toBeNull()
    const old = await signInitData(fields({ auth_date: String(NOW - 2 * 86400) }), TOKEN)
    expect(await verifyInitData(old, TOKEN, 86400, NOW)).toBeNull()
    expect(await verifyInitData('user=%7B%7D', TOKEN, 86400, NOW)).toBeNull()
  })

  it('gives one stable key per person per talk', async () => {
    const a = await attendeeKey('demo', '42', 's')
    expect(a).toHaveLength(16)
    expect(await attendeeKey('demo', '42', 's')).toBe(a)
    expect(await attendeeKey('other', '42', 's')).not.toBe(a)
    expect(await attendeeKey('demo', '43', 's')).not.toBe(a)
  })
})
