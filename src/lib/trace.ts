// Trace IDs group the requests of one user action (e.g. "pay").
//
// There is no AsyncLocalStorage in the browser, so a trace is an explicit value:
//
//   await withTrace('pay', async (trace) => {
//     await api.deposit(input, session, { trace })
//   })
//
// Calls made without `withTrace` still work: each request gets its own trace, and
// all calls inside the same tick (e.g. Promise.all) share it.
import { uuid } from './ids'

export interface Trace {
  readonly id: string
  readonly name: string
}

let current: Trace | null = null
let lastTick: Trace | null = null

/** Trace for an implicit call: reuse the one just created in the same tick, else create one. */
export function currentTrace(): Trace {
  if (current) return current
  const t = lastTick ?? { id: uuid(), name: 'request' }
  lastTick = t
  queueMicrotask(() => {
    if (lastTick === t) lastTick = null
  })
  return t
}

/** Run `fn` so every API call inside it (and inside awaits) reuses `trace.id`. */
export async function withTrace<T>(name: string, fn: (trace: Trace) => Promise<T> | T): Promise<T> {
  const previous = current
  const trace: Trace = { id: uuid(), name }
  current = trace
  try {
    return await fn(trace)
  } finally {
    current = previous
  }
}

/** Test-only. */
export const __resetTraceForTests = (): void => {
  current = null
  lastTick = null
}
