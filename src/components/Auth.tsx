import { useState, type ChangeEvent, type FormEvent } from 'react'
import { errorMessage, login, registerUser } from '../lib/api'
import type { Session } from '../lib/types'
import ErrorRef, { errorRefs } from './ErrorRef'
import { Alert, Button, Field, Icon, Logo, Stamp } from './ui'

const EMPTY = { name: '', username: '', gender: '', dob: '', phone: '', email: '', password: '', confirm: '', clientId: '' }
const today = new Date().toISOString().slice(0, 10)

type Mode = 'login' | 'register'
type Form = typeof EMPTY

export default function Auth({ onLogin, notice }: { onLogin: (s: Session) => void; notice: string }) {
  const [mode, setMode] = useState<Mode>('login')
  const [form, setForm] = useState(EMPTY)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refs, setRefs] = useState<{ requestId?: string; traceId?: string }>({})
  const [success, setSuccess] = useState('')
  const isRegister = mode === 'register'

  const set = (key: keyof Form) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [key]: e.target.value }))
  const switchMode = (m: Mode) => {
    setMode(m)
    setError('')
    setRefs({})
    setSuccess('')
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (loading) return
    setError('')
    setSuccess('')
    const username = form.username.trim()
    const clientId = form.clientId.trim()

    if (!username || !form.password || !clientId) return setError('Username, password and school client ID are required.')
    if (isRegister) {
      if (!form.name.trim() || !form.gender || !form.dob || !form.phone)
        return setError('Full name, gender, date of birth and mobile number are required.')
      if (!/^0\d{9}$/.test(form.phone)) return setError('Enter a valid 10-digit mobile number starting with 0.')
      if (!/^\d+$/.test(clientId)) return setError('School client ID must be a number.')
      if (form.password !== form.confirm) return setError('The two passwords do not match.')
    }

    setLoading(true)
    try {
      if (isRegister) {
        await registerUser({
          name: form.name.trim(),
          username,
          gender: form.gender,
          dob: form.dob,
          mobileNumber: form.phone,
          email: form.email.trim(),
          password: form.password,
          clientId: Number(clientId),
        })
        setForm({ ...EMPTY, username, clientId })
        setMode('login')
        setSuccess('Account created. Sign in to start collecting.')
      } else {
        onLogin(await login(username, form.password, clientId))
      }
    } catch (err) {
      setError(errorMessage(err, 'Something went wrong. Please try again.'))
      setRefs(errorRefs(err))
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="auth">
      <section className="auth-hero texture">
        <div className="wordmark">
          <Logo size={40} />
          <span>School Fees Collection</span>
        </div>
        <h1>School fees, collected in seconds.</h1>
        <p>Take Mobile Money or cash at the school gate. The money lands in the school’s account and the parent leaves with a receipt.</p>

        <ul className="perks">
          <li><Icon name="check" />MTN, Telecel and AT MoMo</li>
          <li><Icon name="check" />Cash, with a receipt</li>
          <li><Icon name="check" />Paid into the school’s account</li>
        </ul>

        <figure className="slip" aria-hidden="true">
          <div className="slip-head">
            <strong>Fees receipt</strong>
            <span>Today, 08:14</span>
          </div>
          <dl>
            <div><dt>Paid by</dt><dd>Kwame Mensah</dd></div>
            <div><dt>For</dt><dd>Term 2 fees</dd></div>
            <div><dt>Channel</dt><dd>MTN MoMo</dd></div>
          </dl>
          <div className="slip-total">
            <b>GHS 1,250.00</b>
            <Stamp status="success">Paid</Stamp>
          </div>
        </figure>
      </section>

      <section className="auth-panel">
        <div className="auth-card">
        <h2 className="auth-title">{isRegister ? 'Create your agent account' : 'Sign in to start collecting'}</h2>
        <p className="muted">{isRegister ? 'Your school gives you its client ID.' : 'Use the client ID your school gave you.'}</p>
        <div className="tabs" role="tablist" aria-label="Account">
          <button role="tab" aria-selected={!isRegister} className={!isRegister ? 'active' : ''} onClick={() => switchMode('login')} type="button">
            Sign in
          </button>
          <button role="tab" aria-selected={isRegister} className={isRegister ? 'active' : ''} onClick={() => switchMode('register')} type="button">
            Register
          </button>
        </div>

        <form onSubmit={submit} noValidate>
          <Alert>{error}</Alert>
          {error && <ErrorRef {...refs} />}
          <Alert kind="success">{success}</Alert>
          {!error && !success && notice && <Alert>{notice}</Alert>}

          {isRegister && (
            <Field label="Full name">
              <input value={form.name} onChange={set('name')} autoComplete="name" placeholder="e.g. Ama Boateng" required />
            </Field>
          )}
          <Field label="Username">
            <input value={form.username} onChange={set('username')} autoComplete="username" autoCapitalize="none" required />
          </Field>
          {isRegister && (
            <>
              <div className="row">
                <Field label="Gender">
                  <select value={form.gender} onChange={set('gender')} required>
                    <option value="" disabled>Select…</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                  </select>
                </Field>
                <Field label="Date of birth">
                  <input value={form.dob} onChange={set('dob')} type="date" max={today} autoComplete="bday" required />
                </Field>
              </div>
              <div className="row">
                <Field label="Mobile number">
                  <input value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value.replace(/\D/g, '').slice(0, 10) }))}
                    inputMode="numeric" autoComplete="tel" placeholder="0241234567" required />
                </Field>
                <Field label="Email" hint="optional">
                  <input value={form.email} onChange={set('email')} type="email" autoComplete="email" />
                </Field>
              </div>
            </>
          )}
          <Field label="Password">
            <input value={form.password} onChange={set('password')} type="password" autoComplete={isRegister ? 'new-password' : 'current-password'} required />
          </Field>
          {isRegister && (
            <Field label="Confirm password">
              <input value={form.confirm} onChange={set('confirm')} type="password" autoComplete="new-password" required />
            </Field>
          )}
          <Field label="School client ID">
            <input value={form.clientId} onChange={set('clientId')} autoCapitalize="none" autoComplete="organization" inputMode={isRegister ? 'numeric' : 'text'} required />
          </Field>

          <Button type="submit" className="btn-primary btn-block" loading={loading}>
            {isRegister ? 'Create account' : 'Sign in'}
          </Button>
        </form>
        </div>
      </section>
    </main>
  )
}
