// Draws the tray (top right of the lens) as a small greyscale PNG for an image container.
// Selected item: full brightness inside a rounded box; others dimmer. The host converts it to 4-bit grey.
import type { TrayItem } from '@attune/protocol'
import { TRAY } from './screens'

// 32 × 32 pixel icons in the Even design style.
const ICON = {
  lost: '<svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg"><path d="M26 28H6V26H26V28ZM6 26H4V6H6V26ZM28 26H26V6H28V26ZM17 24H15V22H17V24ZM17 21H15V16H17V21ZM19 16H17V14H19V16ZM13 14H11V10H13V14ZM21 14H19V10H21V14ZM19 10H13V8H19V10ZM26 6H6V4H26V6Z" fill="currentColor"/></svg>',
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

/** What each item shows next to its icon: the number of people. */
export function trayLabel(item: TrayItem): string {
  return String(item.count)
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
  const widths = items.map((it) => 32 + 8 + Math.ceil(ctx.measureText(trayLabel(it)).width))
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
    ctx.drawImage(await icon('lost', level), x, Math.round((c.height - 32) / 2), 32, 32)
    ctx.fillStyle = grey(level)
    ctx.fillText(trayLabel(items[i]), x + 38, c.height / 2 + 1)
    x += w + gap
  }
  const blob: Blob = await new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'))
  return Array.from(new Uint8Array(await blob.arrayBuffer()))
}
