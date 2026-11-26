// Draws the tray (top right of the lens) as a small greyscale PNG for an image container.
// Selected item: full brightness inside a rounded box; others dimmer. The host converts it to 4-bit grey.
import type { TrayItem } from '@attune/protocol'
import { TRAY } from './screens'

// 32 × 32 pixel icons in the Even design style.
const ICON = {
  lost: '<svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg"><path d="M26 28H6V26H26V28ZM6 26H4V6H6V26ZM28 26H26V6H28V26ZM17 24H15V22H17V24ZM17 21H15V16H17V21ZM19 16H17V14H19V16ZM13 14H11V10H13V14ZM21 14H19V10H21V14ZM19 10H13V8H19V10ZM26 6H6V4H26V6Z" fill="currentColor"/></svg>',
  questions: '<svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg"><path d="M5 31H3V29H5V31ZM7 29H5V27H7V29ZM5 27H3V5H5V27ZM9 27H7V25H9V27ZM27 25H9V23H27V25ZM29 5V23H27V5H29ZM23 18H9V16H23V18ZM23 12H9V10H23V12ZM27 5H5V3H27V5Z" fill="currentColor"/></svg>',
  poll: '<svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg"><path d="M6 27H4V25H6V27ZM4 25H2V23H4V25ZM8 25H6V23H8V25ZM30 24H12V22H30V24ZM10 23H8V21H10V23ZM12 21H10V19H12V21ZM8 13H4V11H8V13ZM4 11H2V7H4V11ZM10 11H8V7H10V11ZM30 10H12V8H30V10ZM8 7H4V5H8V7Z" fill="currentColor"/></svg>',
} as const

const grey = (level: number) => {
  const g = Math.round((level / 15) * 255)
  return `rgb(${g},${g},${g})`
}

const iconCache = new Map<string, HTMLImageElement>()

async function icon(name: keyof typeof ICON, level: number): Promise<HTMLImageElement> {
  const key = `${name}:${level}`
  const have = iconCache.get(key)
  if (have) return have
  const el = new Image()
  el.src = `data:image/svg+xml;base64,${btoa(ICON[name].replace(/currentColor/g, grey(level)))}`
  await el.decode()
  iconCache.set(key, el)
  return el
}

/** What each item shows next to its icon: people lost, open questions; a poll suggestion has no number. */
export function trayLabel(item: TrayItem): string {
  return item.kind === 'poll' ? '' : String(item.count)
}

export async function renderTray(items: TrayItem[], sel: number): Promise<number[]> {
  const c = document.createElement('canvas')
  c.width = TRAY.w
  c.height = TRAY.h
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingEnabled = false
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.font = 'bold 20px "Helvetica Neue", Arial, sans-serif'
  ctx.textBaseline = 'middle'

  // Items start at the left of the tray so the "Tap open" hint below lines up with the first one.
  const widths = items.map((it) => (trayLabel(it) ? 32 + 8 + Math.ceil(ctx.measureText(trayLabel(it)).width) : 32))
  const gap = 26
  let x = 10
  for (let i = 0; i < items.length; i++) {
    const on = i === sel
    const level = on ? 15 : 8
    const w = widths[i]
    if (x + w > c.width - 4) break
    if (on && items.length > 0) {
      ctx.strokeStyle = grey(15)
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.roundRect(x - 7, 2, w + 14, c.height - 4, 8)
      ctx.stroke()
    }
    ctx.drawImage(await icon(items[i].kind, level), x, Math.round((c.height - 32) / 2), 32, 32)
    ctx.fillStyle = grey(level)
    ctx.fillText(trayLabel(items[i]), x + 38, c.height / 2 + 1)
    x += w + gap
  }
  const blob: Blob = await new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'))
  return Array.from(new Uint8Array(await blob.arrayBuffer()))
}
