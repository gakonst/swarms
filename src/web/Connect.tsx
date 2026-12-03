import { useEffect, useRef, useState } from 'react'
import { signing, type OwnAi, type Plan } from '../shared/Api.ts'
import * as Api from './api.ts'
import { message, useConfig, useWallet } from './hooks.ts'
import * as Linking from './linking.ts'
import * as Wallet from './wallet.ts'
import * as Limits from '../shared/Limits.ts'

const tiles = [
  ['claude', 'Claude', 'Pro, Max'],
  ['codex', 'OpenAI', 'ChatGPT, Codex'],
  ['antigravity', 'Gemini', 'Google AI'],
] as const

const named: Record<Plan, string> = { antigravity: 'Gemini', claude: 'Claude', codex: 'OpenAI' }

export function ConnectRow(props: { onLinked?: ((read: OwnAi) => void) | undefined }) {
  const config = useConfig()
  const wallet = useWallet()
  const [read, setRead] = useState<OwnAi>()
  const [now, setNow] = useState<Linking.Linking>(Linking.idle)
  const [code, setCode] = useState('')
  const live = useRef(now)
  const opened = useRef<Window | null>(null)
  const linked = useRef(props.onLinked)
  linked.current = props.onLinked
  const address = wallet.address
  const offered = config?.ownAi !== false
  const move = (event: Linking.Event) => {
    const next = Linking.step(live.current, event)
    if (!next) return false
    live.current = next
    setNow(next)
    return true
  }
  const done = (next: OwnAi) => {
    opened.current?.close()
    setRead(next)
    setCode('')
    if (move({ type: 'linked' })) linked.current?.(next)
  }
  useEffect(() => {
    if (!address || !offered) return
    let alive = true
    void Api.ownAi().then(
      (next) => alive && setRead(next),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [address, offered])
  useEffect(() => {
    if (now.at !== 'pasting' && now.at !== 'device') return
    const timer = setTimeout(() => move({ type: 'expire' }), Math.max(0, now.until - Date.now()))
    return () => clearTimeout(timer)
  }, [now])
  useEffect(() => {
    if (now.at !== 'device') return
    let alive = true
    let gap = now.poll
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      const next = await Api.ownAi().catch(() => undefined)
      if (!alive) return
      if (next && signing(next.plans.codex, Date.now()).at === 'signed-in') return done(next)
      gap = Math.min(gap * Limits.OwnAiFlow.pollBackoff, Limits.OwnAiFlow.pollCeilingMs)
      timer = setTimeout(() => void tick(), Math.min(gap, Limits.OwnAiFlow.pollCeilingMs))
    }
    timer = setTimeout(() => void tick(), Math.min(gap, Limits.OwnAiFlow.pollCeilingMs))
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [now])
  if (!offered) return null

  const open = async (plan: Plan) => {
    const popup = window.open('', 'plan-' + plan, Linking.features)
    opened.current = popup
    setCode('')
    try {
      const started = await Api.ownSignIn(plan)
      const url = started.code ? Linking.coded(started.url, started.code) : started.url
      if (popup && !popup.closed) popup.location.href = url
      const until = started.expires_at ?? Date.now() + Limits.OwnAiFlow.signInMs
      if (plan === 'codex' && started.code) {
        void navigator.clipboard?.writeText(started.code).catch(() => undefined)
        move({ code: started.code, poll: started.poll_after_ms ?? Limits.OwnAiFlow.pollMs, type: 'device', until, url })
      } else move({ type: 'paste', until, url })
    } catch (reason) {
      popup?.close()
      move({ error: message(reason), type: 'fail' })
    }
  }

  const start = async (plan: Plan) => {
    if (!config || !move({ plan, signed: !!address, type: 'start' })) return
    if (live.current.at === 'signing-in') {
      try {
        await Wallet.signIn(config)
      } catch (reason) {
        move({ error: message(reason), type: 'fail' })
        return
      }
      if (!move({ type: 'signed-in' })) return
    }
    await open(plan)
  }

  const finish = async (text: string) => {
    const at = live.current
    if (at.at !== 'pasting' || !Linking.pasted(at.plan, text) || !move({ type: 'finish' })) return
    try {
      done(await Api.ownSignedIn(at.plan, text.trim()))
    } catch (reason) {
      move({ error: message(reason), type: 'fail' })
    }
  }

  const said = (plan: Plan, meta: string) => {
    const sign = signing(read?.plans[plan], Date.now())
    if (sign.at === 'signed-in') return 'Connected'
    if (read && sign.at === 'unavailable') return 'Soon'
    if (Linking.plan(now) !== plan) return meta
    if (now.at === 'signing-in') return 'Signing in…'
    if (now.at === 'device') return `Enter ${now.code}`
    if (now.at === 'pasting') return 'Paste the code'
    if (now.at === 'expired') return 'Timed out. Try again'
    if (now.at === 'failed') return "Didn't connect. Try again"
    return 'Connecting…'
  }

  return (
    <div className="connect">
      <p className="connect-head">Connect your account</p>
      <div className="connect-tiles">
        {tiles.map(([plan, name, meta]) => {
          const sign = signing(read?.plans[plan], Date.now())
          const on = sign.at === 'signed-in'
          const soon = !!read && sign.at === 'unavailable'
          return (
            <button
              aria-busy={(Linking.busy(now) && Linking.plan(now) === plan) || undefined}
              className="connect-tile"
              data-on={on || undefined}
              disabled={on || soon || !config || Linking.busy(now)}
              key={plan}
              onClick={() => void start(plan)}
              type="button"
            >
              <b>{name}</b>
              <span>{said(plan, meta)}</span>
            </button>
          )
        })}
      </div>
      {(now.at === 'pasting' || now.at === 'device') && (
        <a className="connect-open" href={now.url} rel="noreferrer" target="_blank">
          Open the {named[now.plan]} sign-in <span aria-hidden="true">↗</span>
        </a>
      )}
      {now.at === 'pasting' && (
        <input
          aria-label="Paste the code"
          autoComplete="off"
          autoFocus
          className="connect-paste field"
          onChange={(event) => {
            setCode(event.target.value)
            void finish(event.target.value)
          }}
          placeholder="Paste the code"
          value={code}
        />
      )}
    </div>
  )
}
