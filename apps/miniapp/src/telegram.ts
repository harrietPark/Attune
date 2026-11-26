// Thin, typed wrapper over Telegram's Mini App API (https://core.telegram.org/bots/webapps).
// Everything degrades to a no-op in a plain browser, where Attune joins as a guest (dev only).

interface TgWebApp {
  initData: string
  initDataUnsafe: { start_param?: string }
  version: string
  platform: string
  ready(): void
  expand(): void
  isVersionAtLeast(v: string): boolean
  disableVerticalSwipes?(): void
  setHeaderColor?(color: string): void
  setBackgroundColor?(color: string): void
  HapticFeedback?: {
    impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void
    notificationOccurred(type: 'error' | 'success' | 'warning'): void
  }
  onEvent?(event: string, cb: () => void): void
  MainButton?: {
    setParams(p: { text?: string; is_visible?: boolean; is_active?: boolean }): void
    onClick(cb: () => void): void
    offClick(cb: () => void): void
    show(): void
    hide(): void
  }
}

const app: TgWebApp | undefined = (window as unknown as { Telegram?: { WebApp?: TgWebApp } }).Telegram?.WebApp

/** True inside Telegram (signed initData present). */
export const inTelegram = !!app?.initData

export function initTelegram(): void {
  if (!app) return
  app.ready()
  app.expand()
  if (app.isVersionAtLeast('7.7')) app.disableVerticalSwipes?.()
  if (app.isVersionAtLeast('6.1')) {
    app.setHeaderColor?.('secondary_bg_color')
    app.setBackgroundColor?.('secondary_bg_color')
  }
}

export const initData = (): string => app?.initData ?? ''

/** Telegram tells the Mini App when it comes back from minimized / background (Bot API 8.0+). */
export function onActivated(cb: () => void): void {
  if (app?.isVersionAtLeast('8.0')) app.onEvent?.('activated', cb)
}

export function startParam(): string | null {
  return app?.initDataUnsafe?.start_param ?? null
}

const haptics = () => (app?.isVersionAtLeast('6.1') ? app.HapticFeedback : undefined)
export const tapFeel = (): void => haptics()?.impactOccurred('light')
export const attentionFeel = (): void => haptics()?.notificationOccurred('warning')
export const doneFeel = (): void => haptics()?.notificationOccurred('success')

/** Telegram's own bottom button when available; returns false in a plain browser. */
export function mainButton(text: string, onClick: () => void): (() => void) | false {
  const mb = app?.MainButton
  if (!inTelegram || !mb) return false
  mb.setParams({ text, is_visible: true, is_active: true })
  mb.onClick(onClick)
  return () => {
    mb.offClick(onClick)
    mb.hide()
  }
}
