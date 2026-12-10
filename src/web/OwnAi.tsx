import { useEffect } from 'react'
import type { Config } from '../shared/Api.ts'
import * as Nickname from '../shared/Nickname.ts'
import * as Setup from '../shared/Setup.ts'
import * as Status from '../shared/Status.ts'
import * as Api from './api.ts'
import * as Attempt from './attempt.ts'
import { ConnectRow } from './Connect.tsx'
import { useAttempt, useWallet } from './hooks.ts'
import { Lost } from './Lost.tsx'
import { Inline } from './Markdown.tsx'
import * as Now from './now.ts'
import { Link } from './router.tsx'
import { channels } from './Shell.tsx'
import * as Wire from './wire.ts'
import './plain.css'

export function OwnAi(props: { config: Config | undefined }) {
  const list = Wire.useSwarms()
  const active = channels(list.data).filter((swarm) => !swarm.archivedAt)
  const heads = list.data?.heads ?? {}
  useEffect(() => {
    document.title = 'Your AI · Swarms'
  }, [])
  if (props.config?.ownAi === false)
    return (
      <Lost title="Not available yet.">
        <Link className="lost-row" to="/">
          #general <span aria-hidden="true">→</span>
        </Link>
      </Lost>
    )
  return (
    <div className="page plain own-page">
      <div className="own-head">
        <h1 className="plain-title">Your AI</h1>
        <p className="plain-body own-lede">
          Lend an AI plan you already pay for. Swarms you run or lend it to spend its unused tokens on their model calls, not backers' money.
        </p>
      </div>
      <ConnectRow />
      <section aria-label="Active swarms" className="plain-band own-swarms">
        <div className="own-section-head">
          <h2 className="own-section-title">Active swarms</h2>
          <Link className="own-section-action" to="/new">
            Start a swarm <span aria-hidden="true">→</span>
          </Link>
        </div>
        <p className="plain-meta">Open a swarm to lend your connected plan or check its progress.</p>
        {active.length > 0 ? (
          <ol className="plain-list own-list">
            {active.map((swarm) => {
              const brief = Now.summary(swarm, heads[swarm.id])
              const money = Status.money(swarm)
              const showMoney = brief.phase !== 'needs-money' || money !== 'Out of money'
              return (
                <li key={swarm.id}>
                  <Link className="plain-row own-swarm-row" to={Nickname.path(swarm)}>
                    <i aria-hidden="true" className="mood-dot" data-mood={brief.mood} />
                    <Inline className="plain-name" text={swarm.title} />
                    <span className="own-swarm-meta" data-mood={brief.mood}>
                      {brief.badge}
                      {showMoney ? ' · ' + money : ''}
                    </span>
                  </Link>
                </li>
              )
            })}
          </ol>
        ) : list.data ? (
          <p className="plain-meta">
            No active swarms right now. <Link to="/new">Start one on your plan →</Link>
          </p>
        ) : null}
      </section>
    </div>
  )
}

export function Host(props: {
  config: Config | undefined
  onChange: () => void
  swarm: {
    ai?: { address: string } | null | undefined
    id: string
    lenderPool?: { members?: readonly { rider: string }[] } | null | undefined
    lenders?: readonly string[] | null | undefined
    setup?: Pick<Setup.Setup, 'harness'> | null
  }
}) {
  const wallet = useWallet()
  const [attempt, run] = useAttempt()
  const busy = Attempt.busy(attempt)
  const error = Attempt.error(attempt)
  if (!wallet.address || props.config?.ownAi === false) return null
  if (Setup.planned(props.swarm.setup))
    return <p className="own-host own-plan-only">Runs on its creator's Gemini plan: backers' money pays its tools and machines, never its model calls.</p>
  const me = wallet.address.toLowerCase()
  const mine =
    props.swarm.ai?.address.toLowerCase() === me ||
    (props.swarm.lenders ?? []).some((rider) => rider.toLowerCase() === me) ||
    (props.swarm.lenderPool?.members ?? []).some((member) => member.rider.toLowerCase() === me)
  const flip = () => {
    void run(() => Api.hostAi(props.swarm.id, !mine)).then((done) => done && props.onChange())
  }
  return (
    <div className="own-host">
      <label className="own-toggle">
        <input checked={mine} disabled={busy} onChange={flip} type="checkbox" />
        <span>
          Run on my own AI <span className="own-free">no inference cost</span>
        </span>
      </label>
      {error && (
        <p className="own-error" role="alert">
          {error} {/own AI/.test(error) && <Link to="/me/ai">Use your own AI →</Link>}
        </p>
      )}
    </div>
  )
}
