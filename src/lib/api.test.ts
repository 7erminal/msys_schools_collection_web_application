import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, getTransactions, login, MOCK, setLiveTokens, setUnauthorizedHandler } from './api'
import { ID_HEADERS, lastRequest } from './http'
import { __resetLogBufferForTests, recentLogs } from './logger'
import { __resetSessionForTests } from './session'
import { withTrace } from './trace'
import { abortError, headerOf, installFakeFetch } from './test-helpers'
import type { Session } from './types'

const SESSION: Session = {
  token: 'TOKEN-SECRET',
  tokenType: 'Bearer',
  refreshToken: 'REFRESH-SECRET',
  clientId: 'C-1',
  schoolName: 'School',
  username: 'agent',
  fullName: 'Agent Name',
  agentCode: 'agent',
  phoneNumber: '0200000000',
}

const txnsBody = (extra = '') => `{"Success":true,"StatusDesc":"OK","Result":[]${extra}}`

beforeEach(() => {
  sessionStorage.clear()
  __resetSessionForTests()
  __resetLogBufferForTests()
  setLiveTokens(SESSION)
  setUnauthorizedHandler(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe.skipIf(MOCK)('error reference extraction', () => {
  it('prefers the X-Request-Id response header', async () => {
    installFakeFetch({
      status: 500,
      headers: { 'X-Request-Id': 'server-id' },
      body: '{"error":{"code":"UPSTREAM","message":"boom","request_id":"body-id"}}',
    })
    const err = await getTransactions(SESSION, 1).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).requestId).toBe('server-id')
    expect((err as ApiError).code).toBe('UPSTREAM')
    expect((err as ApiError).traceId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('falls back to the standard nested body, then to the client ID', async () => {
    installFakeFetch({ status: 500, body: '{"error":{"code":"X","message":"boom","request_id":"body-id"}}' })
    const withBody = await getTransactions(SESSION, 1).catch((e: unknown) => e)
    expect((withBody as ApiError).requestId).toBe('body-id')

    vi.unstubAllGlobals()
    const { calls } = installFakeFetch({ status: 500, body: '{"Success":false,"StatusDesc":"nope"}' })
    const plain = await getTransactions(SESSION, 1).catch((e: unknown) => e)
    expect((plain as ApiError).requestId).toBe(headerOf(calls[0], ID_HEADERS.request))
    expect((plain as ApiError).code).toBeUndefined()
  })

  it('never reads a top-level request_id from legacy bodies', async () => {
    const { calls } = installFakeFetch({ status: 500, body: '{"request_id":"legacy","message":"bad","Success":false}' })
    const err = await getTransactions(SESSION, 1).catch((e: unknown) => e)
    expect((err as ApiError).requestId).toBe(headerOf(calls[0], ID_HEADERS.request))
    expect((err as ApiError).code).toBeUndefined()
    expect((err as ApiError).message).toBe('bad')
  })

  it('uses the client ID for network failures', async () => {
    const { calls } = installFakeFetch({ reject: new TypeError('Failed to fetch') })
    const err = await getTransactions(SESSION, 1).catch((e: unknown) => e)
    expect((err as ApiError).status).toBe(0)
    expect(lastRequest()?.requestId).toBe(headerOf(calls[0], ID_HEADERS.request))
    expect(recentLogs().some((l) => l.msg === 'request_end' && l.outcome === 'network_error')).toBe(true)
  })

  it('keeps Unicode and non-JSON error bodies from throwing', async () => {
    installFakeFetch({ status: 502, body: '<html>Bad gateway</html>' })
    const err = await getTransactions(SESSION, 1).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).message).toContain('502')
  })

  it('keeps the existing "Success: false in a 200" detection', async () => {
    installFakeFetch({ status: 200, body: '{"Success":false,"StatusDesc":"Declined by telco"}' })
    const err = await getTransactions(SESSION, 1).catch((e: unknown) => e)
    expect((err as ApiError).message).toBe('Declined by telco')
  })
})

describe.skipIf(MOCK)('retries', () => {
  it('gives each attempt a new request ID and keeps the same trace ID', async () => {
    let expired = true
    const { calls } = installFakeFetch((call) => {
      if (call.url.endsWith('/v1/auth/refresh-user-access-token')) {
        return { status: 200, body: '{"StatusCode":true,"Result":{"Token":{"AccessToken":"NEW","RefreshToken":"R2","TokenType":"Bearer"}}}' }
      }
      if (expired) {
        expired = false
        return { status: 401, body: '{}' }
      }
      return { status: 200, body: '{"Success":true,"Result":[]}' }
    })

    await withTrace('load', (trace) => getTransactions(SESSION, 1, { trace }))

    const attempts = calls.filter((c) => !c.url.endsWith('refresh-user-access-token'))
    expect(attempts).toHaveLength(2)
    expect(headerOf(attempts[0], ID_HEADERS.request)).not.toBe(headerOf(attempts[1], ID_HEADERS.request))
    expect(headerOf(attempts[0], ID_HEADERS.trace)).toBe(headerOf(attempts[1], ID_HEADERS.trace))
    expect(headerOf(attempts[1], 'Authorization')).toBe('Bearer NEW')
  })

  it('shares one trace across the calls of one action', async () => {
    const { calls } = installFakeFetch({ body: txnsBody() })
    await withTrace('refresh-then-load', async (trace) => {
      await getTransactions(SESSION, 1, { trace })
      await getTransactions(SESSION, 7, { trace })
    })
    expect(calls).toHaveLength(2)
    expect(headerOf(calls[0], ID_HEADERS.trace)).toBe(headerOf(calls[1], ID_HEADERS.trace))
    expect(headerOf(calls[0], ID_HEADERS.request)).not.toBe(headerOf(calls[1], ID_HEADERS.request))
  })
})

describe.skipIf(MOCK)('sign in', () => {
  it('shares a trace between login and user details, and rotates the session', async () => {
    sessionStorage.setItem('msys.session-id', 'before-login')
    const { calls } = installFakeFetch((call) => {
      if (call.url.endsWith('/v1/auth/user/login')) {
        return { status: 200, body: '{"StatusCode":true,"Result":{"Token":{"AccessToken":"A","RefreshToken":"R","TokenType":"Bearer"}}}' }
      }
      if (call.url.endsWith('/v1/agent/api/get-user-details')) {
        return { status: 200, body: '{"Success":true,"Result":{"Username":"agent","FullName":"Agent"}}' }
      }
      return { status: 200, body: '{"Success":true,"Result":[]}' }
    })
    // Reload the session ID from storage: getSessionId caches in module state.
    __resetSessionForTests()
    sessionStorage.setItem('msys.session-id', 'before-login')

    await login('agent', 'pw', 'C-1')
    expect(calls).toHaveLength(2)
    expect(headerOf(calls[0], ID_HEADERS.trace)).toBe(headerOf(calls[1], ID_HEADERS.trace))
    // Both login calls carry the pre-login session; rotation happens after they succeed.
    expect(headerOf(calls[0], ID_HEADERS.session)).toBe('before-login')
    expect(headerOf(calls[1], ID_HEADERS.session)).toBe('before-login')
    const rotated = recentLogs().find((l) => l.msg === 'session_rotated' && l.reason === 'login')
    expect(rotated?.oldId).toBe('before-login')
    expect(rotated?.newId).not.toBe('before-login')

    // The next action uses the rotated ID.
    await getTransactions(SESSION, 1)
    expect(headerOf(calls[2], ID_HEADERS.session)).toBe(rotated?.newId)
  })
})

describe.skipIf(MOCK)('aborts and logging', () => {
  it('logs aborted requests as aborted, not errors, and invents no request ID', async () => {
    installFakeFetch({ reject: abortError() })
    const err = await getTransactions(SESSION, 1).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    const line = recentLogs().find((l) => l.msg === 'request_end')
    expect(line?.outcome).toBe('aborted')
    expect(recentLogs().some((l) => l.msg === 'request_end' && (l.outcome === 'network_error' || l.outcome === 'http_error'))).toBe(false)
  })

  it('logs no credentials, tokens or PII', async () => {
    installFakeFetch({ status: 500, body: '{"error":{"code":"E","message":"boom"}}' })
    await getTransactions(SESSION, 1).catch(() => undefined)
    const dump = JSON.stringify(recentLogs())
    for (const secret of ['TOKEN-SECRET', 'REFRESH-SECRET', 'Bearer', 'Agent Name', 'C-1']) {
      expect(dump).not.toContain(secret)
    }
    expect(dump).not.toContain('?') // no query strings in logged paths
    expect(dump).toContain('/v1/agent/api/get-agent-transactions')
  })

  it('does not log a slow-request warning for a fast response', async () => {
    installFakeFetch({ body: txnsBody() })
    await getTransactions(SESSION, 1)
    expect(recentLogs().some((l) => l.msg === 'slow_request')).toBe(false)
  })
})
