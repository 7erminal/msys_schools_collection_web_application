// UUIDs and storage-safe helpers. Everything here must work without a window
// (SSR), without crypto.randomUUID (non-secure contexts) and with sessionStorage
// disabled (private mode, quota). These IDs are logging labels only - never auth.

const uuidV4 = (): string | null => {
  try {
    const c = globalThis.crypto
    if (!c?.getRandomValues) return null
    const b = new Uint8Array(16)
    c.getRandomValues(b)
    b[6] = (b[6] & 0x0f) | 0x40
    b[8] = (b[8] & 0x3f) | 0x80
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
  } catch {
    return null
  }
}

/** Random UUID. Prefers crypto.randomUUID, then getRandomValues, then Math.random (last resort). */
export function uuid(): string {
  try {
    const c = globalThis.crypto
    if (typeof c?.randomUUID === 'function') return c.randomUUID()
  } catch {
    /* not available */
  }
  const v4 = uuidV4()
  if (v4) return v4
  return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (ch) => {
    const n = Number(ch)
    const r = (Math.random() * 16) | 0
    return (n ^ (r & (15 >> (n / 4)))).toString(16)
  })
}

/** Short label for error screens; never a stand-in for the full ID in logs. */
export const shortId = (id: string): string => id.replace(/-/g, '').slice(0, 8)

const memory = new Map<string, string>()

/** sessionStorage that never throws (no SSR, no private-mode crashes). Falls back to memory. */
export const tabStore = {
  get(key: string): string | null {
    try {
      return globalThis.sessionStorage?.getItem(key) ?? memory.get(key) ?? null
    } catch {
      return memory.get(key) ?? null
    }
  },
  set(key: string, value: string): void {
    memory.set(key, value)
    try {
      globalThis.sessionStorage?.setItem(key, value)
    } catch {
      /* private mode: keep the in-memory copy */
    }
  },
  remove(key: string): void {
    memory.delete(key)
    try {
      globalThis.sessionStorage?.removeItem(key)
    } catch {
      /* ignore */
    }
  },
}
