import type { ReactNode } from 'react'
import { Link } from './router.tsx'

type Action = { href: string; label: string } | { label: string; onClick: () => void } | { label: string; to: string }

export function Alert(props: { action?: Action | undefined; children?: ReactNode; title: string; tone: 'bad' | 'good' | 'warn' }) {
  const action = props.action
  return (
    <div className="alert" data-tone={props.tone} role={props.tone === 'bad' ? 'alert' : 'status'}>
      <div className="alert-text">
        <b>{props.title}</b>
        {props.children && <span>{props.children}</span>}
      </div>
      {action &&
        ('to' in action ? (
          <Link className="alert-go" to={action.to}>
            {action.label} →
          </Link>
        ) : 'href' in action ? (
          <a className="alert-go" href={action.href} rel="noreferrer" target="_blank">
            {action.label} ↗
          </a>
        ) : (
          <button className="alert-go" onClick={action.onClick} type="button">
            {action.label} →
          </button>
        ))}
    </div>
  )
}

export type Why = 'broke' | 'cancelled' | 'offline' | 'other'

export function explain(error: string): { detail: string; title: string; why: Why } {
  const text = error.split('\n')[0]?.trim() ?? error
  const unsent = /Nothing was sent or charged: (.+)$/.exec(text)?.[1]
  if (unsent) return { detail: unsent.charAt(0).toUpperCase() + unsent.slice(1), title: 'Nothing was sent or charged.', why: 'other' }
  if (/declined|rejected|denied|cancel|closed the/i.test(text)) return { detail: '', title: 'Cancelled. Nothing was charged.', why: 'cancelled' }
  if (/less than|insufficient|too little|balance/i.test(text)) return { detail: '', title: 'Not enough in your balance.', why: 'broke' }
  if (/fetch|network|unavailable|not answering|timeout/i.test(text)) return { detail: '', title: "Couldn't reach Swarms. Try again.", why: 'offline' }
  return { detail: text, title: 'That did not go through.', why: 'other' }
}
