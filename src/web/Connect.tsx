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

const features = `popup,width=${Limits.OwnAiFlow.popupWidth},height=${Limits.OwnAiFlow.popupHeight}`

function pasted(plan: Plan, text: string) {
  const value = text.trim()
  if (plan === 'claude') return /^[^\s#]+#[^\s#]+$/.test(value)
  if (/^4\/\S+$/.test(value)) return true
  try {
    return !!new URL(value).searchParams.get('code')
  } catch {
    return false
  }
}

function coded(url: string, code: string) {
  const next = new URL(url)
  next.searchParams.set('user_code', code)
  return next.href
}

export function ConnectRow() {
  const config = useConfig()
  const wallet = useWallet()
  const [read, setRead] = useState<OwnAi>()
  const [now, setNow] = useState<Linking.Linking>(Linking.idle)
  const [code, setCode] = useState('')
  const live = useRef(now)
  const opened = useRef<Window | null>(null)
  const address = wallet.address
  const offered = config?.ownAi !== false
  const move = (event: Linking.Event) => {
    const next = Linking.step(live.current, event)
    if (!next) return false
    live.current = next
    setNow(next)
    return true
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
      if (signing(next?.plans.codex, Date.now()).at === 'signed-in') {
        opened.current?.close()
        setRead(next)
        move({ type: 'linked' })
        return
      }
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

  const start = async (plan: Plan) => {
    if (!config) return
    if (!address) {
      await Wallet.signIn(config).catch(() => undefined)
      return
    }
    if (!move({ plan, type: 'start' })) return
    const popup = window.open('', 'plan-' + plan, features)
    opened.current = popup
    setCode('')
    try {
      const started = await Api.ownSignIn(plan)
      const url = started.code ? coded(started.url, started.code) : started.url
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

  const finish = async (text: string) => {
    const open = live.current
    if (open.at !== 'pasting' || !pasted(open.plan, text) || !move({ type: 'finish' })) return
    try {
      const next = await Api.ownSignedIn(open.plan, text.trim())
      opened.current?.close()
      setRead(next)
      setCode('')
      move({ type: 'linked' })
    } catch (reason) {
      move({ error: message(reason), type: 'fail' })
    }
  }

  const said = (plan: Plan, meta: string) => {
    const sign = signing(read?.plans[plan], Date.now())
    if (sign.at === 'signed-in') return 'Connected'
    if (read && sign.at === 'unavailable') return 'Soon'
    if (Linking.plan(now) !== plan) return meta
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
              className="connect-tile"
              data-on={on || undefined}
              disabled={on || soon || !config || now.at === 'starting' || now.at === 'finishing'}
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
