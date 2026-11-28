import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allowedOrigins, backendFetch, ID_HEADERS, isBackendUrl, logPath } from './http'
import { __resetSessionForTests, getSessionId, rotateSession } from './session'
import { headerOf, installFakeFetch } from './test-helpers'

const API = 'https://app.msysconsultgh.com'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  __resetSessionForTests()
})

afterEach(() => vi.unstubAllGlobals())

describe('origin allowlist', () => {
  it('defaults to the API origin after resolving the base URL', () => {
    expect(allowedOrigins()).toEqual([API])
  })

  it('accepts the API origin', () => {
    expect(isBackendUrl(`${API}/v1/agent/api/deposit`)).toBe(true)
  })

  it('rejects look-alike hosts', () => {
    expect(isBackendUrl(`https://${API.replace('https://', '')}.evil.example/v1/x`)).toBe(false)
    expect(isBackendUrl('https://evil.example/app.msysconsultgh.com/v1/x')).toBe(false)
    expect(isBackendUrl('http://app.msysconsultgh.com/v1/x')).toBe(false) // scheme differs
    expect(isBackendUrl('https://app.msysconsultgh.com:8443/v1/x')).toBe(false) // port differs
  })

  it('rejects files, data and third-party URLs', () => {
    for (const url of ['/v1/local', 'data:text/plain,x', 'https://cdn.example/x.js', '//evil.example/x']) {
      expect(isBackendUrl(url), url).toBe(false)
    }
  })
})

describe('traced requests', () => {
  it('attaches all three headers to backend origins', async () => {
    const { calls } = installFakeFetch()
    await backendFetch(`${API}/v1/a`)
    const [call] = calls
    expect(headerOf(call, ID_HEADERS.session)).toMatch(/^[0-9a-f-]{36}$/)
    expect(headerOf(call, ID_HEADERS.trace)).toMatch(/^[0-9a-f-]{36}$/)
    expect(headerOf(call, ID_HEADERS.request)).toMatch(/^[0-9a-f-]{36}$/)
    expect(Object.keys(call.headers).filter((k) => /^x-/.test(k)).sort()).toEqual(['x-request-id', 'x-session-id', 'x-trace-id'])
  })

  it('attaches nothing to other origins', async () => {
    const { calls } = installFakeFetch()
    await backendFetch('https://analytics.example/collect')
    expect(headerOf(calls[0], ID_HEADERS.request)).toBeUndefined()
    expect(headerOf(calls[0], ID_HEADERS.session)).toBeUndefined()
    expect(headerOf(calls[0], ID_HEADERS.trace)).toBeUndefined()
  })

  it('keeps the session ID stable across requests', async () => {
    const { calls } = installFakeFetch()
    await backendFetch(`${API}/v1/a`)
    await backendFetch(`${API}/v1/b`)
    expect(headerOf(calls[0], ID_HEADERS.session)).toBe(headerOf(calls[1], ID_HEADERS.session))
    expect(headerOf(calls[0], ID_HEADERS.request)).not.toBe(headerOf(calls[1], ID_HEADERS.request))
  })

  it('uses a supplied trace ID when given', async () => {
    const { calls } = installFakeFetch()
    await backendFetch(`${API}/v1/a`, { trace: { id: 'trace-1', name: 'pay' } })
    expect(headerOf(calls[0], ID_HEADERS.trace)).toBe('trace-1')
  })

  it('never touches the response body', async () => {
    installFakeFetch({ body: '{"Success":true}' })
    const { res } = await backendFetch(`${API}/v1/a`)
    expect(res.bodyUsed).toBe(false)
    expect(await res.text()).toBe('{"Success":true}')
  })
})

describe('session ID', () => {
  it('survives a refresh: a new module state reuses the stored value', async () => {
    const { calls } = installFakeFetch()
    await backendFetch(`${API}/v1/a`)
    const first = headerOf(calls[0], ID_HEADERS.session)

    __resetSessionForTests() // simulate a page reload: memory gone, sessionStorage kept
    await backendFetch(`${API}/v1/b`)
    expect(headerOf(calls[1], ID_HEADERS.session)).toBe(first)
  })

  it('rotates on logout and login, keeping the ID in sessionStorage only', () => {
    const a = getSessionId()
    const b = rotateSession('logout')
    const c = rotateSession('login')
    expect(new Set([a, b, c]).size).toBe(3)
    expect(sessionStorage.getItem('msys.session-id')).toBe(c)
    expect(localStorage.length).toBe(0)
  })

  it('rotates lazily after 30 minutes of inactivity', async () => {
    const { calls } = installFakeFetch()
    await backendFetch(`${API}/v1/a`)
    const before = headerOf(calls[0], ID_HEADERS.session)

    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 31 * 60 * 1000)
    await backendFetch(`${API}/v1/b`)
    vi.useRealTimers()

    const after = headerOf(calls[1], ID_HEADERS.session)
    expect(after).not.toBe(before)
  })

  it('does not rotate before 30 minutes, and activity postpones it', async () => {
    const { calls } = installFakeFetch()
    await backendFetch(`${API}/v1/a`)
    const first = headerOf(calls[0], ID_HEADERS.session)

    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 20 * 60 * 1000)
    await backendFetch(`${API}/v1/b`) // activity at +20
    vi.setSystemTime(Date.now() + 20 * 60 * 1000) // +40 total, but only 20 since last activity
    await backendFetch(`${API}/v1/c`)
    vi.useRealTimers()

    expect(headerOf(calls[1], ID_HEADERS.session)).toBe(first)
    expect(headerOf(calls[2], ID_HEADERS.session)).toBe(first)
  })
})

describe('path logging', () => {
  it('hides ID-like segments, query strings and user references', () => {
    expect(logPath(`${API}/v1/agent/12345/transactions`)).toBe('/v1/agent/:param/transactions')
    expect(logPath(`${API}/v1/agent/9f1c2b3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d/x`)).toBe('/v1/agent/:param/x')
    expect(logPath(`${API}/v1/user/ama.boateng@example.com/fees`)).toBe('/v1/user/:param/fees')
    expect(logPath(`${API}/v1/tx/ABCDEFGHIJKLMNOPQRSTUVWXYZ123456`)).toBe('/v1/tx/:param')
    expect(logPath(`${API}/v1/search?q=ama`)).toBe('/v1/search')
    expect(logPath(`${API}/v1/agent/api/deposit`)).toBe('/v1/agent/api/deposit')
  })
})
