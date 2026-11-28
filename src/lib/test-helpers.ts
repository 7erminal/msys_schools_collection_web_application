// Browser APIs the modules touch that jsdom does not implement.
import { vi } from 'vitest'

export interface FakeFetchCall {
  url: string
  init: RequestInit
  /** Header names lowercased, as the Headers API does. */
  headers: Record<string, string>
}

/** Case-insensitive header lookup on a recorded call. */
export const headerOf = (call: FakeFetchCall, name: string): string | undefined => call.headers[name.toLowerCase()]

export interface FakeFetchOptions {
  /** HTTP status to answer with. Default 200. */
  status?: number
  /** Body string to answer with. Default `{"Success":true}`. */
  body?: string
  /** Response headers (e.g. X-Request-Id). */
  headers?: Record<string, string>
  /** Reject instead of answering (network error / abort). */
  reject?: Error
}

export function installFakeFetch(options: FakeFetchOptions | ((call: FakeFetchCall) => FakeFetchOptions) = {}) {
  const calls: FakeFetchCall[] = []
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    const asObject: Record<string, string> = {}
    headers.forEach((v, k) => (asObject[k] = v))
    const call = { url: String(input), init, headers: asObject }
    calls.push(call)
    const o = typeof options === 'function' ? options(call) : options
    if (o.reject) throw o.reject
    return new Response(o.body ?? '{"Success":true}', { status: o.status ?? 200, headers: o.headers })
  })
  vi.stubGlobal('fetch', fn)
  return { calls, fetch: fn }
}

export function abortError(): Error {
  const err = new Error('The operation was aborted.')
  err.name = 'AbortError'
  return err
}
