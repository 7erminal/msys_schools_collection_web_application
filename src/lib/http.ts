// The single place that talks to the network for backend calls.
//
// Adds the three tracing headers - and only for origins in the allowlist:
//   X-Session-Id  tab session (rotated on login / logout / 30 min idle)
//   X-Trace-Id    one user action, shared by its requests and their retries
//   X-Request-Id  one HTTP attempt, new on every retry
// Logs start / headers / end with outcome, duration, method and a normalised path.
// Never reads, clones or consumes the response body, so streaming is untouched.
import { uuid } from './ids'
import { log } from './logger'
import { getSessionId, touch } from './session'
import { currentTrace, type Trace } from './trace'

const env = import.meta.env

/** Warn when a request has not even received headers after this long. No abort. */
export const SLOW_REQUEST_MS = 30_000

export const tracingEnabled = (): boolean => env.VITE_TRACING_ENABLED !== 'false'

/** Production default matches api.ts: the deployed API domain. */
const API_BASE: string = env.VITE_API_BASE_URL || (env.DEV ? '' : 'https://app.msysconsultgh.com')

let allowedCache: string[] | null = null

/**
 * Parsed origins (scheme + host + port) that may receive tracing headers.
 * Default: the API origin, plus same-origin only when the API base is relative.
 */
export function allowedOrigins(): string[] {
  if (allowedCache) return allowedCache
  const configured = (env.VITE_TRACE_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean)
  const origins: string[] = []
  for (const item of configured) {
    try {
      origins.push(new URL(item).origin)
    } catch {
      log.warn('tracing_origin_invalid', { value: item })
    }
  }
  if (origins.length === 0) {
    if (!API_BASE) {
      // Relative URLs: the app is calling the backend on its own origin.
      try {
        origins.push(new URL(globalThis.location?.href ?? 'http://localhost').origin)
      } catch {
        /* no location (SSR) */
      }
    } else {
      try {
        origins.push(new URL(API_BASE).origin)
      } catch {
        log.warn('tracing_api_base_invalid', { value: API_BASE })
      }
    }
  }
  allowedCache = origins
  return origins
}

/** Resolve a request URL against the current document and test its parsed origin. */
export function isBackendUrl(url: string): boolean {
  const base = globalThis.location?.href ?? 'http://localhost/'
  let target: URL
  try {
    target = new URL(url, base)
  } catch {
    return false
  }
  return allowedOrigins().includes(target.origin)
}

/** Replace ID-like path segments so logs never carry customer references. */
const ID_SEGMENT = /^(\d+|[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}|(?=[A-Za-z0-9_-]{24,}$)(?=.*[0-9A-Z])[A-Za-z0-9_-]+|[^/]*@[^/]*)$/

export function logPath(url: string): string {
  const base = globalThis.location?.href ?? 'http://localhost/'
  try {
    const path = new URL(url, base).pathname || '/'
    return (
      path
        .split('/')
        .map((seg) => (seg && ID_SEGMENT.test(seg) ? ':param' : seg))
        .join('/') || '/'
    )
  } catch {
    return '/'
  }
}

export type Outcome = 'success' | 'http_error' | 'network_error' | 'timeout' | 'aborted'

export interface RequestIds {
  requestId: string
  traceId: string
  sessionId: string
}

export interface BackendResponse {
  res: Response
  ids: RequestIds
  /** Call once when the body has been read (or on abort): logs the end line. */
  finish: (outcome: Outcome) => void
}

export interface BackendInit extends RequestInit {
  /** Optional trace from `withTrace`; otherwise the implicit trace is used. */
  trace?: Trace
}

// Error reporting hook (Sentry etc. can register here). Receives IDs only, never messages or payloads.
export interface RequestFailure {
  ids: RequestIds
  outcome: Outcome
  method: string
  path: string
  durationMs: number
  status?: number
}
let onFailure: (f: RequestFailure) => void = () => {}
export const setRequestErrorReporter = (fn: (f: RequestFailure) => void) => {
  onFailure = fn
}
export const reportToReporter = (f: RequestFailure) => {
  try {
    onFailure(f)
  } catch {
    /* reporting must never break a request */
  }
}

// Most recent attempt, for error screens and the error boundary.
let last: (RequestIds & { path: string; at: number }) | null = null
export const lastRequest = (): (RequestIds & { path: string; at: number }) | null => last

/** Test-only: forget the cached allowlist. */
export const __resetHttpForTests = (): void => {
  allowedCache = null
}

export const ID_HEADERS = {
  session: 'X-Session-Id',
  trace: 'X-Trace-Id',
  request: 'X-Request-Id',
} as const

/** fetch with tracing headers, IDs and one structured log line per phase. */
export async function backendFetch(url: string, init: BackendInit = {}): Promise<BackendResponse> {
  const { trace, ...rest } = init
  touch()
  const traced = tracingEnabled() && isBackendUrl(url)
  const sessionId = getSessionId()
  const traceId = (trace ?? currentTrace()).id
  const requestId = uuid()
  const headers = new Headers(rest.headers)
  if (traced) {
    headers.set(ID_HEADERS.session, sessionId)
    headers.set(ID_HEADERS.trace, traceId)
    headers.set(ID_HEADERS.request, requestId)
  }

  const method = (rest.method ?? 'GET').toUpperCase()
  const path = logPath(url)
  const ids: RequestIds = { requestId, traceId, sessionId }
  const started = Date.now()
  let ended = false

  last = { ...ids, path, at: started }
  log.debug('request_start', { ...ids, method, path })

  const slow = setTimeout(() => {
    log.warn('slow_request', { ...ids, method, path, elapsedMs: Date.now() - started })
  }, SLOW_REQUEST_MS)

  const finish = (outcome: Outcome): void => {
    if (ended) return
    ended = true
    clearTimeout(slow)
    const durationMs = Date.now() - started
    const fields = { ...ids, method, path, durationMs }
    if (outcome !== 'success' && outcome !== 'aborted') {
      reportToReporter({ ids, outcome, method, path, durationMs })
    }
    if (outcome === 'aborted') log.info('request_end', { ...fields, outcome })
    else if (outcome === 'network_error' || outcome === 'timeout') log.error('request_end', { ...fields, outcome })
    else log.info('request_end', { ...fields, outcome })
  }

  let res: Response
  try {
    res = await fetch(url, { ...rest, headers })
  } catch (err) {
    const aborted = (err as { name?: string } | null)?.name === 'AbortError' || rest.signal?.aborted === true
    const timedOut = (rest.signal?.reason as { name?: string } | undefined)?.name === 'TimeoutError'
    finish(aborted ? (timedOut ? 'timeout' : 'aborted') : 'network_error')
    throw err
  }

  log.debug('response_headers', { ...ids, method, path, status: res.status, durationMs: Date.now() - started })
  return { res, ids, finish }
}
