// Session identity for logging: one UUID per tab per login session.
//
// - Created lazily on first use (so login itself carries an ID).
// - Rotated after a successful login and on logout.
// - Rotated lazily after 30 minutes without activity: the next request or the
//   next user gesture checks the timestamp. No background timer.
// - Kept in sessionStorage: survives a refresh, isolated per tab, never a cookie.
// - Listeners are passive and cheap; they only record a timestamp.
import { tabStore, uuid } from './ids'
import { log } from './logger'

const KEY = 'msys.session-id'
const LAST_KEY = 'msys.last-activity'
/** Contract value: rotate after 30 minutes of user inactivity. */
export const IDLE_MS = 30 * 60 * 1000
/** Persist activity at most once a minute; the in-memory value is always exact. */
const WRITE_THROTTLE_MS = 60 * 1000

let current: string | null = null
let last = 0
let lastWrite = 0
const listeners = new Set<(id: string) => void>()

const now = (): number => Date.now()

function broadcast(id: string): void {
  for (const fn of listeners) {
    try {
      fn(id)
    } catch {
      /* a listener must not break the others */
    }
  }
}

function rotate(reason: string, at = now()): string {
  const oldId = current
  current = uuid()
  last = at
  tabStore.set(KEY, current)
  tabStore.set(LAST_KEY, String(at))
  lastWrite = at
  log.info('session_rotated', { reason, oldId, newId: current })
  broadcast(current)
  return current
}

function applyInactivity(t: number): void {
  if (!current) return
  if (t - last > IDLE_MS) rotate('inactivity', t)
  else last = t
}

/** Marks activity and rotates the session ID if the tab has been idle too long. */
export function touch(): void {
  const t = now()
  if (!current) {
    current = tabStore.get(KEY) || uuid()
    tabStore.set(KEY, current)
    if (!last) last = t
  }
  applyInactivity(t)
  if (t - lastWrite > WRITE_THROTTLE_MS) {
    tabStore.set(LAST_KEY, String(t))
    lastWrite = t
  }
}

/** The session ID, created on first use and rotated if the tab sat idle. */
export function getSessionId(): string {
  if (!current) {
    current = tabStore.get(KEY) || uuid()
    tabStore.set(KEY, current)
  }
  // Only trust the stored timestamp when this tab has no in-memory one yet.
  if (!last) last = Number(tabStore.get(LAST_KEY)) || now()
  applyInactivity(now())
  return current
}

/** Explicit rotation: after login and on logout. */
export function rotateSession(reason: 'login' | 'logout' | 'manual'): string {
  return rotate(reason)
}

export function onSessionChange(fn: (id: string) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

let stopTracking: (() => void) | null = null

/**
 * Records user activity (pointer, key, scroll, tab focus) and route changes.
 * Idempotent: calling twice does not double-bind.
 */
export function startSessionTracking(): () => void {
  if (stopTracking) return stopTracking
  if (typeof window === 'undefined') return () => {}
  getSessionId()
  const onActivity = () => touch()
  const events = ['pointerdown', 'keydown', 'wheel', 'scroll', 'visibilitychange'] as const
  for (const e of events) window.addEventListener(e, onActivity, { passive: true, capture: true })
  /** Route changes: call from the router/app when the screen changes (none in this app yet). */
  const cleanup = () => {
    for (const e of events) window.removeEventListener(e, onActivity, { capture: true })
    stopTracking = null
  }
  stopTracking = cleanup
  return cleanup
}

/** Test-only: forget in-memory state (storage is left alone). */
export const __resetSessionForTests = (): void => {
  current = null
  last = 0
  lastWrite = 0
  listeners.clear()
  stopTracking?.()
  stopTracking = null
}
