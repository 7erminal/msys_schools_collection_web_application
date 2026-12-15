import { useState } from 'react'
import { shortId } from '../lib/ids'

/** Copies the FULL request ID; the screen only shows its short form. */
export function copyText(text: string): Promise<boolean> {
  const nav = globalThis.navigator as Navigator | undefined
  if (nav?.clipboard?.writeText) return nav.clipboard.writeText(text).then(() => true, () => fallbackCopy(text))
  return Promise.resolve(fallbackCopy(text))
}

function fallbackCopy(text: string): boolean {
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    return ok
  } catch {
    return false
  }
}

interface Props {
  requestId?: string
  traceId?: string
}

/**
 * "Reference: <short id>" with a copy button that copies the full request ID.
 * Rendered under existing error alerts; renders nothing when there is no ID.
 */
export default function ErrorRef({ requestId, traceId }: Props) {
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle')
  if (!requestId) return null
  const copy = async () => {
    setCopied((await copyText(requestId)) ? 'ok' : 'fail')
    setTimeout(() => setCopied('idle'), 2000)
  }
  return (
    <p className="error-ref">
      <span>
        Reference: <code>{shortId(requestId)}</code>
        {traceId && <span className="muted"> · trace {shortId(traceId)}</span>}
      </span>
      <button type="button" className="link" onClick={copy} aria-label="Copy full reference ID">
        {copied === 'ok' ? 'Copied' : copied === 'fail' ? 'Copy failed' : 'Copy'}
      </button>
    </p>
  )
}

/** Pulls the IDs off any error thrown by the API layer, without assuming its type. */
export function errorRefs(err: unknown): { requestId?: string; traceId?: string } {
  if (!err || typeof err !== 'object') return {}
  const e = err as { requestId?: unknown; traceId?: unknown }
  return {
    requestId: typeof e.requestId === 'string' ? e.requestId : undefined,
    traceId: typeof e.traceId === 'string' ? e.traceId : undefined,
  }
}
