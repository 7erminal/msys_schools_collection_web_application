import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUFFER_SIZE, __resetLogBufferForTests, log, recentLogs, scrub } from './logger'

afterEach(() => {
  vi.restoreAllMocks()
  __resetLogBufferForTests()
})

describe('log scrubbing', () => {
  it('redacts credentials and PII fields', () => {
    const out = scrub({
      Authorization: 'Bearer abc',
      cookie: 'sid=1',
      password: 'pw',
      token: 't',
      refreshToken: 'r',
      email: 'a@b.c',
      phoneNumber: '0244000000',
      fullName: 'Ama Boateng',
      requestId: 'fine',
      status: 500,
    })
    expect(out.Authorization).toBe('[redacted]')
    expect(out.cookie).toBe('[redacted]')
    expect(out.password).toBe('[redacted]')
    expect(out.token).toBe('[redacted]')
    expect(out.refreshToken).toBe('[redacted]')
    expect(out.email).toBe('[redacted]')
    expect(out.phoneNumber).toBe('[redacted]')
    expect(out.fullName).toBe('[redacted]')
    expect(out.requestId).toBe('fine')
    expect(out.status).toBe(500)
  })

  it('drops null and undefined fields instead of logging them', () => {
    expect(scrub({ a: null, b: undefined, c: 1 })).toEqual({ c: 1 })
  })
})

describe('ring buffer', () => {
  it('keeps the most recent lines and is capped', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const total = BUFFER_SIZE + 25
    for (let i = 0; i < total; i++) log.info('line', { i })
    const lines = recentLogs()
    expect(lines).toHaveLength(BUFFER_SIZE)
    expect(lines[lines.length - 1].i).toBe(total - 1)
    expect(lines[0].i).toBe(25)
  })

  it('is structured and carries no undefined values', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    log.info('probe', { a: 1, b: undefined })
    const line = recentLogs().at(-1)
    expect(line).toMatchObject({ level: 'info', msg: 'probe', a: 1 })
    expect(line?.t).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(Object.values(line ?? {}).includes(undefined)).toBe(false)
  })
})
