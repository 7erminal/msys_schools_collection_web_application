// All backend calls live here. If an endpoint, field name or mapping differs
// from the backend, this is the only file to touch.
import { backendFetch, type BackendResponse } from './http'
import { mockRequest } from './mock'
import type {
  AgentDepositRequest,
  AgentTransactionsResponse,
  Collection,
  DepositResponse,
  NameInquiryResponse,
  PaymentMethod,
  RegisterUserRequest,
  Session,
  Telco,
  TokenResponseDTO,
  Tokens,
  TxnResp,
  TxnStatus,
  UserGateway,
  UserGatewayResponseDTO,
  UserLoginResponse,
} from './types'
import { withTrace, type Trace } from './trace'
import { log } from './logger'
import { rotateSession } from './session'

const env = import.meta.env
export const MOCK = env.VITE_MOCK_API === 'true'

// Dev uses the Vite proxy (same origin) unless a base URL is given explicitly.
const BASE: string = (env.VITE_API_BASE_URL || (env.DEV ? '' : 'https://app.msysconsultgh.com')).replace(/\/$/, '')

export const ENDPOINTS = {
  login: '/v1/auth/user/login',
  register: '/v1/auth/register-user',
  refresh: '/v1/auth/refresh-user-access-token',
  userDetails: '/v1/agent/api/get-user-details',
  nameInquiry: '/v1/api/name-inquiry',
  deposit: '/v1/agent/api/deposit',
  transactions: '/v1/agent/api/get-agent-transactions',
} as const

export const TELCOS: Telco[] = [
  { id: 'MTN', label: 'MTN', sub: 'MoMo', code: env.VITE_BILLER_MTN || 'MTN' },
  { id: 'TELECEL', label: 'Telecel', sub: 'Cash', code: env.VITE_BILLER_TELECEL || 'TELECEL' },
  { id: 'AT', label: 'AT', sub: 'Money', code: env.VITE_BILLER_AT || 'AT' },
]

/** Extra request context, attached additively. All fields are optional. */
export interface ErrorRefs {
  requestId?: string
  traceId?: string
  /** Upstream error code from a standard `{ error: { code } }` body. */
  code?: string
}

export class ApiError extends Error {
  status: number
  requestId?: string
  traceId?: string
  code?: string
  constructor(message: string, status: number, refs?: ErrorRefs) {
    super(message)
    this.status = status
    if (refs?.requestId) this.requestId = refs.requestId
    if (refs?.traceId) this.traceId = refs.traceId
    if (refs?.code) this.code = refs.code
  }
}

export const errorMessage = (err: unknown, fallback: string): string =>
  err instanceof Error && err.message ? err.message : fallback

let onUnauthorized: () => void = () => {}
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn
}

/** Role sent when an agent registers. */
const REGISTER_ROLE = 'AGENT'

// The tokens of the signed-in session. Kept here (not only in React state) so a
// refreshed token is used immediately by every request, including in-flight retries.
let live: Tokens | null = null
export const setLiveTokens = (t: Tokens | null) => {
  live = t ? { token: t.token, tokenType: t.tokenType, refreshToken: t.refreshToken } : null
}

let onTokensRefreshed: (t: Tokens) => void = () => {}
export const setTokensRefreshedHandler = (fn: (t: Tokens) => void) => {
  onTokensRefreshed = fn
}

const toTokens = (t: TokenResponseDTO, previous?: Tokens): Tokens => ({
  token: t.AccessToken,
  tokenType: t.TokenType || previous?.tokenType || 'Bearer',
  refreshToken: t.RefreshToken || previous?.refreshToken || '',
})

// One refresh at a time: concurrent 401s all wait for the same call.
let refreshing: Promise<Tokens> | null = null
function refreshTokens(current: Tokens): Promise<Tokens> {
  refreshing ??= (async () => {
    try {
      const res = await request<UserLoginResponse>('POST', ENDPOINTS.refresh, { token: current.refreshToken })
      const dto = res.Result?.Token
      if (!dto?.AccessToken) throw new ApiError('Token refresh returned no access token.', 200)
      const next = toTokens(dto, current)
      live = next
      onTokensRefreshed(next)
      return next
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}
type Envelope = Record<string, unknown>

const messageOf = (data: unknown): string => {
  if (!data || typeof data !== 'object') return ''
  const d = data as Envelope
  for (const key of ['StatusMessage', 'StatusDesc', 'message', 'Message', 'error', 'Error']) {
    if (typeof d[key] === 'string' && d[key]) return d[key] as string
  }
  return ''
}

/**
 * Standard gateway error body: `{ "error": { "code", "message", "request_id" } }`.
 * Returns undefined for anything else, so legacy shapes are left alone.
 */
function standardError(data: unknown): { code?: string; requestId?: string } | undefined {
  if (!data || typeof data !== 'object') return undefined
  const e = (data as { error?: unknown }).error
  if (!e || typeof e !== 'object' || Array.isArray(e)) return undefined
  const body = e as Record<string, unknown>
  const out: { code?: string; requestId?: string } = {}
  if (typeof body.code === 'string' && body.code) out.code = body.code
  if (typeof body.request_id === 'string' && body.request_id) out.requestId = body.request_id
  return out.code || out.requestId ? out : undefined
}

/** Server `X-Request-Id` header, if the gateway exposed it to JS (CORS). */
const headerRequestId = (res: Response): string | undefined => {
  try {
    return res.headers.get('X-Request-Id') || undefined
  } catch {
    return undefined
  }
}

// The API reports failures inside the body (Success / StatusCode = false), often with HTTP 200.
const bodySaysFailed = (data: unknown): boolean => {
  if (!data || typeof data !== 'object') return false
  const d = data as Envelope
  return d.Success === false || d.StatusCode === false
}

/**
 * `auth`: pass the session (or fresh login tokens) for authenticated calls.
 * The live tokens are preferred over the ones passed in, as those may be stale after a refresh.
 */
export interface CallOptions {
  /** Trace from `withTrace`; omit to use the implicit per-action trace. */
  trace?: Trace
  /** Extra request headers (e.g. phoneNumber, sourceSystem, network). */
  headers?: Record<string, string>
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: object, auth?: Tokens, isRetry = false, opts: CallOptions = {}): Promise<T> {
  if (MOCK) return mockRequest(path, body) as Promise<T>
  const sent = auth ? (live ?? auth) : undefined

  let call: BackendResponse
  try {
    call = await backendFetch(BASE + path, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(sent ? { Authorization: `${sent.tokenType || 'Bearer'} ${sent.token}` } : {}),
        ...opts.headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      trace: opts.trace,
    })
  } catch {
    // Aborts (navigation, unmount) are not failures; the wrapper already logged them as such.
    throw new ApiError('Could not reach the server. Check your internet connection and try again.', 0)
  }
  const { res, ids, finish } = call

  let data: unknown = null
  try {
    const text = await res.text()
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      /* not JSON */
    }
  } catch (err) {
    finish((err as { name?: string } | null)?.name === 'AbortError' ? 'aborted' : 'network_error')
    throw new ApiError('Could not reach the server. Check your internet connection and try again.', 0)
  }

  const outcome = (): 'success' | 'http_error' => (res.ok && !bodySaysFailed(data) ? 'success' : 'http_error')
  // Request ID: response header, then the standard nested body, then the ID we generated.
  const standard = standardError(data)
  const refs: ErrorRefs = {
    requestId: headerRequestId(res) ?? standard?.requestId ?? ids.requestId,
    traceId: ids.traceId,
  }
  if (standard?.code) refs.code = standard.code

  if (res.status === 401 && sent) {
    finish('http_error')
    // Access token expired: refresh once and replay the request (a new attempt, new request ID).
    if (!isRetry && live?.refreshToken) {
      // Another request may already have refreshed while this one was in flight.
      const fresh =
        live.token !== sent.token
          ? live
          : await refreshTokens(live).catch((err: unknown) => {
              // Offline is not the same as an invalid session: keep the agent signed in.
              if (err instanceof ApiError && err.status === 0) throw err
              return null
            })
      if (fresh) return request<T>(method, path, body, fresh, true, opts)
    }
    onUnauthorized()
    throw new ApiError('Your session has expired. Please sign in again.', 401, refs)
  }
  finish(outcome())
  if (!res.ok || bodySaysFailed(data)) {
    throw new ApiError(messageOf(data) || `Request failed (${res.status} ${res.statusText || 'error'}).`, res.status, refs)
  }
  if (data === null) throw new ApiError('The server returned an unexpected response.', res.status, refs)
  return data as T
}

// ------------------------------------------------------------------ auth

/** Signs in and returns the session. Both API calls share one trace ("sign-in"). */
export async function login(username: string, password: string, clientId: string): Promise<Session> {
  try {
    return await withTrace('sign-in', async (trace) => {
      const res = await request<UserLoginResponse>(
        'POST',
        ENDPOINTS.login,
        { Username: username, Password: password, ClientId: clientId },
        undefined,
        false,
        { trace },
      )
      const token = res.Result?.Token
      if (!token?.AccessToken) throw new ApiError(res.StatusMessage || 'Login failed: no access token was returned.', 200)

      const auth = toTokens(token)
      // The refreshed token must be used by the very next call.
      live = auth
      const user = await getUserDetails(auth, { trace })

      rotateSession('login')
      log.info('login_success')
      return {
        ...auth,
        clientId,
        schoolName: schoolNameFor(user, clientId),
        username: user.Username || username,
        fullName: user.FullName || user.Username || username,
        agentCode: user.Username || username,
        phoneNumber: user.PhoneNumber || '',
      }
    })
  } catch (err) {
    log.warn('login_failed', { status: err instanceof ApiError ? err.status : undefined })
    throw err
  }
}

/**
 * Clears local tokens and rotates the session ID.
 * There is no logout endpoint in the API contract; if one is added, send it from
 * here BEFORE rotating so it carries the old session ID, then rotate regardless.
 */
export function logout(): void {
  live = null
  rotateSession('logout')
}

export async function getUserDetails(auth: Tokens, opts: CallOptions = {}): Promise<UserGateway> {
  const res = await request<UserGatewayResponseDTO>('POST', ENDPOINTS.userDetails, undefined, auth, false, opts)
  if (!res.Result) throw new ApiError(res.StatusDesc || 'Could not load your user details.', 200)
  return res.Result
}

/** The school the agent signed in for: the corporative matching the client ID, else their default one. */
function schoolNameFor(user: UserGateway, clientId: string): string {
  const corps = (user.Corporatives ?? []).filter((c) => c.CorpId)
  const id = clientId.toLowerCase()
  const match =
    corps.find((c) =>
      [c.CorpId!.ClientCorpId, c.CorpId!.ClientCode, String(c.CorpId!.Id)].some((v) => v?.toLowerCase() === id),
    ) ??
    corps.find((c) => c.Default === 1) ??
    (corps.length === 1 ? corps[0] : undefined)
  return match?.CorpId?.ClientName || clientId
}

export interface RegisterInput {
  name: string
  username: string
  gender: string
  dob: string
  mobileNumber: string
  email: string
  password: string
  /** Numeric client ID of the school. */
  clientId: number
}

export async function registerUser(input: RegisterInput, opts: CallOptions = {}): Promise<UserGateway | null> {
  const body: RegisterUserRequest = {
    RequestId: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    ClientId: input.clientId,
    Name: input.name,
    Email: input.email,
    Gender: input.gender,
    MobileNumber: input.mobileNumber,
    Password: input.password,
    Dob: input.dob,
    Username: input.username,
    Role: REGISTER_ROLE,
  }
  const res = await request<UserGatewayResponseDTO>('POST', ENDPOINTS.register, body, undefined, false, opts)
  return res.Result
}

// --------------------------------------------------------------- deposit

export async function nameInquiry(mobileNumber: string, session: Session, opts: CallOptions = {}): Promise<string> {
  const res = await request<NameInquiryResponse>(
    'POST',
    ENDPOINTS.nameInquiry,
    {
      MobileNumber: mobileNumber,
      ClientId: session.clientId,
    },
    session,
    false,
    {
      ...opts,
      headers: {
        phoneNumber: session.phoneNumber,
        sourceSystem: 'SCHOOL_COLLECTION_WEB',
        ...opts.headers,
      },
    },
  )
  const name = (res.Result ?? '').trim()
  if (!name) throw new ApiError(res.StatusMessage || 'No name was found for this number.', 200)
  return name
}

export interface DepositInput {
  method: PaymentMethod
  telco?: Telco
  customerName: string
  customerNumber: string
  amount: number
}

/**
 * Assumed mapping (adjust here if the backend expects otherwise):
 *   destination = the school's client ID
 *   source      = telco code for MoMo, 'CASH' for cash
 */
export async function deposit(input: DepositInput, session: Session, opts: CallOptions = {}): Promise<Collection> {
  const isMomo = input.method === 'MOMO'
  const networkCode = isMomo && input.telco ? input.telco.code : 'CASH'
  const body: AgentDepositRequest = {
    customerName: input.customerName,
    customerNumber: session.phoneNumber,
    amount: input.amount,
    destination: input.customerNumber,
    source: networkCode,
    payment_method: input.method,
    client_id: session.clientId,
  }
  const res = await request<DepositResponse>('POST', ENDPOINTS.deposit, body, session, false, {
    ...opts,
    headers: {
      phoneNumber: session.phoneNumber,
      sourceSystem: 'SCHOOL_COLLECTION_WEB',
      network: networkCode,
      ...opts.headers,
    },
  })
  return {
    reference: res.Result?.TransactionReference || '—',
    date: new Date().toISOString(),
    customerName: input.customerName,
    customerNumber: session.phoneNumber,
    amount: res.Result?.Amount || input.amount,
    currency: res.Result?.Currency || 'GHS',
    channel: isMomo ? `Mobile Money · ${input.telco?.label ?? ''}` : 'Cash',
    badge: isMomo ? (input.telco?.label ?? 'MoMo') : 'Cash',
    status: 'success',
    statusText: res.StatusMessage || 'Successful',
    school: session.schoolName,
    agent: session.fullName,
  }
}

// ---------------------------------------------------------- transactions

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function classifyStatus(status: string): TxnStatus {
  if (/fail|declin|revers|reject|error|cancel/i.test(status)) return 'failed'
  if (/success|complet|approv|paid|done/i.test(status)) return 'success'
  return 'pending'
}

function toCollection(t: TxnResp, session: Session): Collection {
  const date = t.TransactionDate && !t.TransactionDate.startsWith('0001-') ? t.TransactionDate : null
  return {
    reference: t.TransactionRefNumber || t.ExternalReferenceNumber || '—',
    date,
    customerName: t.CustomerName,
    customerNumber: t.CustomerNumber,
    amount: t.Amount,
    currency: t.TransactingCurrency || 'GHS',
    channel: [t.Service, t.BillerCode].filter(Boolean).join(' · ') || t.SourceChannel || '—',
    badge: t.BillerCode || t.SourceChannel || t.Service || 'Txn',
    status: classifyStatus(t.Status),
    statusText: t.Status || 'Pending',
    school: session.schoolName,
    agent: t.OfficerName || session.fullName,
  }
}

/** Collections by this agent over the last `days` days (1 = today only), newest first. */
export async function getTransactions(session: Session, days: number, opts: CallOptions = {}): Promise<Collection[]> {
  const to = new Date()
  const from = new Date()
  from.setDate(to.getDate() - (days - 1))
  const res = await request<AgentTransactionsResponse>(
    'POST',
    ENDPOINTS.transactions,
    { AgentCode: session.agentCode, FromDate: ymd(from), ToDate: ymd(to) },
    session,
    false,
    opts,
  )
  return (res.Result ?? [])
    .map((t) => toCollection(t, session))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
}
