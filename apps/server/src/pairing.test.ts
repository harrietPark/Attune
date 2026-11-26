import { describe, expect, it } from 'vitest'
import { newCode, newSecret, newTalkId, parseCode } from './ids'
import { qrModules, qrPng } from './qr'

describe('ids and codes', () => {
  it('makes short talk ids that are safe in links', () => {
    const id = newTalkId()
    expect(id).toMatch(/^[a-z2-9]{10}$/)
    expect(newTalkId()).not.toBe(id)
  })

  it('makes 6-digit codes and url-safe secrets', () => {
    for (let i = 0; i < 50; i++) expect(newCode()).toMatch(/^\d{6}$/)
    expect(newSecret(16)).toMatch(/^[A-Za-z0-9_-]{20,24}$/)
  })

  it('reads a code typed with or without a space', () => {
    expect(parseCode('482 913')).toBe('482913')
    expect(parseCode(' 482913 ')).toBe('482913')
    expect(parseCode('48291')).toBeNull()
    expect(parseCode('hello')).toBeNull()
  })
})

describe('QR PNG', () => {
  it('encodes the join link as a valid greyscale PNG', async () => {
    const link = 'https://t.me/attune_dev_even_g2_bot?startapp=k7m2qxr9ta'
    const n = qrModules(link).length
    const png = await qrPng(link, 4)
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const view = new DataView(png.buffer, png.byteOffset)
    const size = (n + 8) * 4
    expect(view.getUint32(16)).toBe(size)
    expect(view.getUint32(20)).toBe(size)
    // IDAT inflates to one filter byte + one byte per pixel on every row.
    const idatLen = view.getUint32(33)
    const stream = new Blob([png.subarray(41, 41 + idatLen)]).stream().pipeThrough(new DecompressionStream('deflate'))
    const raw = new Uint8Array(await new Response(stream).arrayBuffer())
    expect(raw.length).toBe(size * (size + 1))
    // Top-left finder pattern: dark at module (0,0) → pixel (16,16); quiet zone is white.
    expect(raw[16 * (size + 1) + 1 + 16]).toBe(0)
    expect(raw[1]).toBe(255)
  })
})
