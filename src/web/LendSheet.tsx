import { useEffect, useRef, useState } from 'react'
import { signing, type Config, type Detail } from '../shared/Api.ts'
import * as Api from './api.ts'
import { message, useWallet } from './hooks.ts'
import * as Lend from './lend.ts'
import * as Linking from './linking.ts'
import { Overlay } from './Overlay.tsx'
import * as Wallet from './wallet.ts'
import * as Limits from '../shared/Limits.ts'

function failure(reason: unknown) {
  const known = typeof reason === 'object' && reason !== null ? (reason as { code?: unknown; status?: unknown }) : {}
  return { code: known.code, message: message(reason), status: known.status }
}

export function LendSheet(props: { config: Config | undefined; intent: Lend.Intent; onChange: () => void; onClose: () => void; swarm: Detail }) {
  const plan = Lend.lendable(props.swarm.setup?.harness ?? 'claude')
  return plan ? <Sheet {...props} plan={plan} /> : null
}

function Sheet(props: { config: Config | undefined; intent: Lend.Intent; onChange: () => void; onClose: () => void; plan: Lend.Lendable; swarm: Detail }) {
  const wallet = useWallet()
  const [plan, setPlan] = useState<Lend.Lendable>(props.plan)
  const [now, setNow] = useState<Lend.Lend>(Lend.closed)
  const [code, setCode] = useState('')
  const [copied, setCopied] = useState(false)
  const live = useRef(now)
  const alive = useRef(true)
  const popup = useRef<Window | null>(null)
  const id = props.swarm.id

  const host = async (on: boolean) => {
    try {
      await Api.hostAi(id, on)
      props.onChange()
      move({ type: 'confirmed' })
    } catch (reason) {
      move(Lend.heard(on ? 'lend' : 'unlend', failure(reason)))
    }
  }

  const signIn = async () => {
    try {
      if (!props.config) throw new Error('Swarms is still loading. Try again in a moment.')
      await Wallet.signIn(props.config)
      move({ type: 'signed-in' })
    } catch (reason) {
      move({ error: message(reason), type: 'failed' })
    }
  }

  const open = async () => {
    const opened = window.open('', 'plan-' + plan, Linking.features)
    popup.current = opened
    setCode('')
    setCopied(false)
    try {
      const started = await Api.ownSignIn(plan)
      const url = started.code ? Linking.coded(started.url, started.code) : started.url
      if (opened && !opened.closed) opened.location.href = url
      const until = started.expires_at ?? Date.now() + Limits.OwnAiFlow.signInMs
      if (plan === 'codex' && started.code) {
        void navigator.clipboard
          ?.writeText(started.code)
          .then(() => alive.current && setCopied(true))
          .catch(() => undefined)
        move({
          code: started.code,
          poll: started.poll_after_ms ?? Limits.OwnAiFlow.pollMs,
          type: 'device',
          until,
          url,
        })
      } else move({ type: 'paste', until, url })
    } catch (reason) {
      opened?.close()
      move({ error: message(reason), type: 'failed' })
    }
  }

  const finish = async (text: string) => {
    if (live.current.at !== 'pasting' || !Lend.pasted(plan, text) || !move({ type: 'pasted' })) return
    try {
      await Api.ownSignedIn(plan, text.trim())
      popup.current?.close()
      move({ type: 'linked' })
    } catch (reason) {
      move({ error: message(reason), type: 'failed' })
    }
  }

  function move(event: Lend.Event): boolean {
    if (!alive.current) return false
    const next = Lend.next(live.current, event)
    if (!next) return false
    live.current = next
    setNow(next)
    if (next.at === 'closed') props.onClose()
    if (next.at === 'signing-in') void signIn()
    if (next.at === 'opening') void open()
    if (next.at === 'lending' || next.at === 'taking-back') void host(next.at === 'lending')
    return true
  }

  useEffect(() => {
    alive.current = true
    move({ intent: props.intent, signed: !!wallet.address, type: 'open' })
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    if (wallet.address && (live.current.at === 'sign-in' || live.current.at === 'signing-in')) move({ type: 'signed-in' })
  }, [wallet.address])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), Limits.Client.copiedMs)
    return () => clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (now.at !== 'pasting' && now.at !== 'approving') return
    const timer = setTimeout(() => move({ type: 'expired' }), Math.max(0, now.until - Date.now()))
    return () => clearTimeout(timer)
  }, [now])

  useEffect(() => {
    if (now.at !== 'approving') return
    let gap = now.poll
    let timer: ReturnType<typeof setTimeout> | undefined
    let polling = true
    const tick = async () => {
      const read = await Api.ownAi().catch(() => undefined)
      if (!polling) return
      if (signing(read?.plans.codex, Date.now()).at === 'signed-in') {
        popup.current?.close()
        move({ type: 'linked' })
        return
      }
      gap = Math.min(gap * Limits.OwnAiFlow.pollBackoff, Limits.OwnAiFlow.pollCeilingMs)
      timer = setTimeout(() => void tick(), Math.min(gap, Limits.OwnAiFlow.pollCeilingMs))
    }
    timer = setTimeout(() => void tick(), Math.min(gap, Limits.OwnAiFlow.pollCeilingMs))
    return () => {
      polling = false
      clearTimeout(timer)
    }
  }, [now])

  if (now.at === 'closed') return null
  const shown = Lend.view(now, plan)
  const copyCode = (value: string) => {
    void navigator.clipboard
      ?.writeText(value)
      .then(() => alive.current && setCopied(true))
      .catch(() => undefined)
  }
  const doing = (act: Lend.Act, quiet: boolean) => {
    const look = quiet ? 'btn btn-minimal lend-also' : 'btn btn-high fuel-go lend-go'
    if ('url' in act)
      return (
        <a className={look} href={act.url} rel="noreferrer" target="_blank">
          {act.label} <span aria-hidden="true">↗</span>
        </a>
      )
    if ('paste' in act)
      return (
        <input
          aria-invalid={(!!code.trim() && !Lend.pasted(plan, code)) || undefined}
          aria-label={act.label}
          autoCapitalize="none"
          autoComplete="off"
          autoFocus
          className="field lend-paste"
          onChange={(event) => {
            setCode(event.target.value)
            void finish(event.target.value)
          }}
          placeholder={act.label}
          spellCheck={false}
          value={code}
        />
      )
    const event = act.event
    return (
      <button autoFocus={!quiet} className={look} disabled={event === 'sign-in' && !props.config} onClick={() => move({ type: event })} type="button">
        {act.label}
      </button>
    )
  }
  return (
    <Overlay className="lend" label={shown.eyebrow} onClose={() => move({ type: 'close' })} sheet>
      <div aria-live="polite" className="lend-body" data-at={now.at} data-tone={shown.tone}>
        <p className="lend-eyebrow">
          <i aria-hidden="true" />
          {shown.eyebrow}
        </p>
        <h3 className="lend-title">{shown.title}</h3>
        <p className="lend-say">{shown.body}</p>
        {now.at === 'approving' && (
          <div className="lend-code-row">
            <p className="lend-code">{now.code}</p>
            <button className="lend-copy" onClick={() => copyCode(now.code)} type="button">
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        )}
        {shown.act ? (
          doing(shown.act, false)
        ) : (
          <button aria-busy="true" className="btn btn-high fuel-go lend-go lend-busy" disabled type="button">
            <i aria-hidden="true" className="lend-spin" />
            <span>{shown.title}</span>
          </button>
        )}
        {now.at === 'approving' && (
          <p className="lend-wait" role="status">
            <i aria-hidden="true" />
            Waiting for approval on {Lend.names[plan].site}…
          </p>
        )}
        {now.at === 'pasting' && !!code.trim() && !Lend.pasted(plan, code) && (
          <p className="lend-hint" role="alert">
            That isn't the whole code yet. Copy all of it from {Lend.names[plan].site}.
          </p>
        )}
        {now.at === 'needs-plan' && (
          <button className="btn btn-minimal lend-also" onClick={() => setPlan((current) => (current === 'claude' ? 'codex' : 'claude'))} type="button">
            Use {plan === 'claude' ? 'ChatGPT / Codex' : 'Claude'} instead
          </button>
        )}
        {shown.also && doing(shown.also, true)}
      </div>
    </Overlay>
  )
}
