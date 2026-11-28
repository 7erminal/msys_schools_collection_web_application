import { Component, type ErrorInfo, type ReactNode } from 'react'
import { shortId } from '../lib/ids'
import { log } from '../lib/logger'
import { getSessionId } from '../lib/session'
import { lastRequest } from '../lib/http'

interface State {
  error: Error | null
}

/**
 * Catches render errors. The fallback shows the session ID and the last request ID
 * only - never the error message or a stack trace (those can contain PII).
 */
export default class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // The component stack contains component names only, no props or values.
    log.error('render_error', {
      sessionId: getSessionId(),
      requestId: lastRequest()?.requestId,
      traceId: lastRequest()?.traceId,
      component: info.componentStack?.split('\n')[1]?.trim().slice(0, 80),
      errorName: error.name,
    })
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    const last = lastRequest()
    return (
      <main className="auth">
        <section className="card auth-card" role="alert">
          <h2>Something went wrong</h2>
          <p className="muted">The page could not finish loading. Reload to try again.</p>
          <p className="error-ref">
            <span>
              Session: <code>{shortId(getSessionId())}</code>
              {last?.requestId && (
                <>
                  {' '}
                  · Last request: <code>{shortId(last.requestId)}</code>
                </>
              )}
            </span>
          </p>
          <button type="button" className="btn btn-primary btn-block" onClick={() => window.location.reload()}>
            Reload
          </button>
        </section>
      </main>
    )
  }
}
