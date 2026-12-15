import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage, getTransactions, MOCK } from '../lib/api'
import { dateTime, isToday, money } from '../lib/store'
import type { Collection, Session } from '../lib/types'
import DepositForm from './DepositForm'
import Receipt from './Receipt'
import ErrorRef, { errorRefs } from './ErrorRef'
import { Alert, Icon, Logo } from './ui'

const RANGES = [
  { days: 1, label: 'Today' },
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
]

export default function Dashboard({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const [days, setDays] = useState(7)
  const [items, setItems] = useState<Collection[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refs, setRefs] = useState<{ requestId?: string; traceId?: string }>({})
  const [receipt, setReceipt] = useState<Collection | null>(null)
  const seq = useRef(0)

  const load = useCallback(async () => {
    const mine = ++seq.current
    setLoading(true)
    setError('')
    try {
      const list = await getTransactions(session, days)
      if (mine === seq.current) setItems(list)
    } catch (err) {
      if (mine === seq.current) {
        setError(errorMessage(err, 'Could not load collections.'))
        setRefs(errorRefs(err))
      }
    } finally {
      if (mine === seq.current) setLoading(false)
    }
  }, [session, days])

  useEffect(() => {
    load()
  }, [load])

  const today = items.filter((c) => isToday(c.date) && c.status === 'success')
  const todayTotal = today.reduce((sum, c) => sum + c.amount, 0)

  return (
    <div className="app">
      <header className="topbar texture no-print">
        <div className="brand">
          <Logo size={40} />
          <div>
            <strong>{session.schoolName}</strong>
            <span>Signed in as {session.fullName}</span>
          </div>
        </div>
        {MOCK && <span className="demo" title="Demo mode: no real money moves">Demo</span>}
        <button className="btn btn-on-dark" onClick={onLogout} type="button">
          <Icon name="out" />
          <span>Sign out</span>
        </button>
      </header>

      <main className="grid no-print">
        <DepositForm session={session} onCollected={load} onViewReceipt={setReceipt} />

        <aside>
          <section className="stat" aria-label="Collected today">
            <h2>Collected today</h2>
            <p className="stat-total">{loading && items.length === 0 ? '…' : money(todayTotal)}</p>
            <p className="stat-note">{today.length} successful deposit{today.length === 1 ? '' : 's'}</p>
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Recent collections</h2>
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Date range">
                {RANGES.map((r) => (
                  <option key={r.days} value={r.days}>{r.label}</option>
                ))}
              </select>
              <button className="icon-btn" onClick={load} disabled={loading} type="button" title="Refresh" aria-label="Refresh">
                <Icon name="refresh" className={loading ? 'spin' : ''} />
              </button>
            </div>

            {error && (
              <Alert>
                {error}{' '}
                <ErrorRef {...refs} />
                <button type="button" className="link" onClick={load}>Try again</button>
              </Alert>
            )}

            {!error && items.length === 0 && (
              <p className="empty">{loading ? 'Loading collections…' : 'No collections in this period.'}</p>
            )}

            {items.length > 0 && (
              <ul className={`history ${loading ? 'is-loading' : ''}`}>
                {items.map((c, i) => (
                  <li key={c.reference + i}>
                    <button type="button" onClick={() => setReceipt(c)}>
                      <span className="badge" data-kind={c.badge}>{c.badge}</span>
                      <span className="who">
                        <strong>{c.customerName || c.customerNumber || 'Customer'}</strong>
                        <small>{dateTime(c.date)}</small>
                      </span>
                      <span className="amt">
                        <b>{money(c.amount, c.currency)}</b>
                        <small className={`status is-${c.status}`}>{c.statusText}</small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </main>

      {receipt && <Receipt item={receipt} onClose={() => setReceipt(null)} />}
    </div>
  )
}
