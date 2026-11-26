// Normalizes Even Hub events into a few gestures.
// Text container capturing input: tap → sysEvent type 0/undefined, double tap → sysEvent 3,
// swipe → textEvent 1 (up) / 2 (down). List container: tap → listEvent with the selected index.
import { OsEventTypeList, type EvenHubEvent } from '@evenrealities/even_hub_sdk'

export type Gesture =
  | { kind: 'tap' }
  | { kind: 'double' }
  | { kind: 'swipe'; dir: 'up' | 'down' }
  | { kind: 'list'; index: number }
  | { kind: 'foreground' }
  | { kind: 'background' }
  | { kind: 'exit' }
  | { kind: 'audio'; pcm: Uint8Array }

export function toGesture(ev: EvenHubEvent): Gesture | null {
  if (ev.audioEvent?.audioPcm) {
    const raw = ev.audioEvent.audioPcm as unknown
    const pcm = raw instanceof Uint8Array ? raw : Uint8Array.from(raw as ArrayLike<number>)
    return { kind: 'audio', pcm }
  }
  if (ev.listEvent) {
    const t = ev.listEvent.eventType ?? OsEventTypeList.CLICK_EVENT
    if (t === OsEventTypeList.DOUBLE_CLICK_EVENT) return { kind: 'double' }
    if (t === OsEventTypeList.CLICK_EVENT) return { kind: 'list', index: ev.listEvent.currentSelectItemIndex ?? 0 }
    return null
  }
  if (ev.textEvent) {
    const t = ev.textEvent.eventType
    // The official first-app guide routes taps through textEvent (CLICK_EVENT, or undefined when
    // the SDK normalizes 0); the simulator sends them as sysEvent. Accept both.
    if (t === undefined || t === OsEventTypeList.CLICK_EVENT) return { kind: 'tap' }
    if (t === OsEventTypeList.SCROLL_TOP_EVENT) return { kind: 'swipe', dir: 'up' }
    if (t === OsEventTypeList.SCROLL_BOTTOM_EVENT) return { kind: 'swipe', dir: 'down' }
    if (t === OsEventTypeList.DOUBLE_CLICK_EVENT) return { kind: 'double' }
    return null
  }
  if (ev.sysEvent) {
    const t = ev.sysEvent.eventType ?? OsEventTypeList.CLICK_EVENT
    switch (t) {
      case OsEventTypeList.CLICK_EVENT: return { kind: 'tap' }
      case OsEventTypeList.DOUBLE_CLICK_EVENT: return { kind: 'double' }
      case OsEventTypeList.FOREGROUND_ENTER_EVENT: return { kind: 'foreground' }
      case OsEventTypeList.FOREGROUND_EXIT_EVENT: return { kind: 'background' }
      case OsEventTypeList.ABNORMAL_EXIT_EVENT:
      case OsEventTypeList.SYSTEM_EXIT_EVENT: return { kind: 'exit' }
      default: return null
    }
  }
  return null
}
