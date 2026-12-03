import { useEffect, useRef, useState } from 'react'
import type { Config, Detail } from '../shared/Api.ts'
import * as Setup from '../shared/Setup.ts'
import * as Api from './api.ts'
import * as Attempt from './attempt.ts'
import { usd } from './format.ts'
import { useAttempt, useWallet } from './hooks.ts'
import { Link } from './router.tsx'
import * as Tray from './tray.ts'
import * as Limits from '../shared/Limits.ts'

const plans: Record<Setup.Harness, string> = { antigravity: 'Antigravity', claude: 'Claude', codex: 'ChatGPT' }

export function Plus(props: {
  config: Config | undefined
  onAi?: (() => void) | undefined
  onBack?: ((anchor: HTMLElement) => void) | undefined
  onChange: () => void
  onConnect?: (() => void) | undefined
  onSignIn: () => void
  primed?: ((node: HTMLElement | null) => void) | undefined
  stuck?: string | undefined
  swarm: Detail
}) {
  const wallet = useWallet()
  const [open, setOpen] = useState(false)
  const [attempt, run] = useAttempt()
  const saved = `swarms:chips:${props.swarm.id}`
  const [hidden, setHidden] = useState<readonly string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(saved) ?? '[]') as string[]
    } catch {
      return []
    }
  })
  const box = useRef<HTMLDivElement>(null)
  const plus = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      plus.current?.focus()
    }
    addEventListener('pointerdown', away)
    addEventListener('keydown', escape)
    return () => {
      removeEventListener('pointerdown', away)
      removeEventListener('keydown', escape)
    }
  }, [open])
  const swarm = props.swarm
  const harness = swarm.setup?.harness ?? 'claude'
  const plan = plans[harness]
  const lenders = swarm.lenders ?? []
  const me = wallet.address?.toLowerCase()
  const mine = !!me && lenders.some((one) => one.toLowerCase() === me)
  const left = Math.max(0, Number(swarm.remaining))
  const lends = !swarm.archivedAt && swarm.form !== 'tree' && props.config?.ownAi !== false && !Setup.planned(swarm.setup)
  const acts = Tray.actions({
    archived: !!swarm.archivedAt,
    hosted: !!props.onBack && swarm.board?.crew !== 'connected',
    lend: lends ? (mine ? 'unlend' : 'lend') : null,
    steers: !!props.onAi,
    welcomes: !!props.onConnect,
  })
  const error = Attempt.error(attempt)
  const busy = Attempt.busy(attempt)
  const said = Tray.said({ left, lenders: lenders.length, plan, repo: Limits.WebHump.toolsUsd, short: left < Limits.WebHump.toolsUsd })
  const named = (chip: Tray.Chip) => (chip === 'answer' ? 'answer:' + (props.stuck ?? '') : chip)
  const shown = Tray.chips({
    acts,
    hidden: new Set(Tray.chipKinds.filter((chip) => hidden.includes(named(chip)))),
    lenders: lenders.length,
    short: left < Limits.WebHump.toolsUsd,
    stuck: !!props.stuck,
  })
  const words = Tray.chipped(plan)
  const hide = (chip: Tray.Chip) => {
    const next = [...hidden.filter((one) => !one.startsWith(chip)), named(chip)]
    setHidden(next)
    try {
      localStorage.setItem(saved, JSON.stringify(next))
    } catch {}
  }
  const pick = (act: Tray.Action, anchor: HTMLElement) => {
    if (act === 'ai') props.onAi?.()
    if (act === 'back') props.onBack?.(anchor)
    if (act === 'connect') props.onConnect?.()
    if (act === 'lend' || act === 'unlend') {
      if (!me) return props.onSignIn()
      void run(() => Api.hostAi(swarm.id, act === 'lend')).then((done) => {
        if (!done) return
        props.onChange()
        setOpen(false)
      })
      return
    }
    setOpen(false)
  }
  if (!acts.length) return null
  return (
    <div className="tray" ref={box}>
      {shown.length > 0 && (
        <div className="tray-chips">
          {shown.map((chip) => (
            <span className="suggest" key={chip}>
              <button className="suggest-do" onClick={(event) => pick(chip === 'answer' ? 'ai' : chip, event.currentTarget)} type="button">
                {words[chip]}
              </button>
              <button aria-label={`Hide ${words[chip]}`} className="suggest-x" onClick={() => hide(chip)} type="button">
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Back it, steer it or choose what runs it"
        className="tray-plus"
        onClick={() => setOpen(!open)}
        ref={(node) => {
          plus.current = node
          props.primed?.(node)
        }}
        type="button"
      >
        <span aria-hidden="true">+</span>
      </button>
      {open && (
        <div className="tray-menu" role="menu">
          {acts.map((act) => (
            <button
              className="tray-item"
              disabled={busy && (act === 'lend' || act === 'unlend')}
              key={act}
              onClick={(event) => pick(act, event.currentTarget)}
              role="menuitem"
              type="button"
            >
              <b>{said[act].title}</b>
              <span>{said[act].sub}</span>
            </button>
          ))}
          {error && (
            <p className="tray-error" role="alert">
              {error} {/own AI|plan|key/i.test(error) && <Link to="/me/ai">Connect your {plan} →</Link>}
            </p>
          )}
          {left > 0 && <p className="tray-left">{usd(String(left))} left for repos and machines</p>}
        </div>
      )}
    </div>
  )
}
