import type { Config, Detail } from '../shared/Api.ts'
import * as Setup from '../shared/Setup.ts'
import * as Api from './api.ts'
import * as Attempt from './attempt.ts'
import { usd } from './format.ts'
import { useAttempt, useWallet } from './hooks.ts'
import { Link } from './router.tsx'
import * as Limits from '../shared/Limits.ts'

const plans: Record<Setup.Harness, string> = { antigravity: 'Antigravity', claude: 'Claude', codex: 'ChatGPT' }

export function Hump(props: {
  config: Config | undefined
  onChange: () => void
  onConnect?: (() => void) | undefined
  onFund: (anchor: HTMLElement) => void
  onSignIn: () => void
  swarm: Detail
}) {
  const wallet = useWallet()
  const [attempt, run] = useAttempt()
  const busy = Attempt.busy(attempt)
  const error = Attempt.error(attempt)
  const swarm = props.swarm
  if (swarm.archivedAt || swarm.form === 'tree' || props.config?.ownAi === false) return null
  const harness = swarm.setup?.harness ?? 'claude'
  const plan = plans[harness]
  const lenders = swarm.lenders ?? []
  const me = wallet.address?.toLowerCase()
  const mine = !!me && lenders.some((one) => one.toLowerCase() === me)
  const left = Math.max(0, Number(swarm.remaining))
  const short = left < Limits.WebHump.toolsUsd
  const lend = () => {
    if (!me) return props.onSignIn()
    void run(() => Api.hostAi(swarm.id, !mine)).then((done) => done && props.onChange())
  }
  return (
    <div className="hump" role="region" aria-label="Keep it running">
      <div className="hump-row">
        <p className="hump-text">
          <b>
            {lenders.length
              ? `${lenders.length} ${plan} ${lenders.length === 1 ? 'subscription runs' : 'subscriptions take turns running'} it`
              : `No ${plan} subscription runs it yet`}
          </b>
          <span>{mine ? 'Yours is one of them.' : 'Lend yours: its model calls run on your plan, no money needed.'}</span>
          {props.onConnect && (
            <button className="hump-more" onClick={props.onConnect} type="button">
              Or connect your own agent
            </button>
          )}
        </p>
        {!Setup.planned(swarm.setup) && (
          <button className="btn hump-btn" data-on={mine || undefined} disabled={busy} onClick={lend} type="button">
            {mine ? 'Take mine back' : `Lend my ${plan}`}
          </button>
        )}
      </div>
      {short && (
        <div className="hump-row">
          <p className="hump-text">
            <b>Repos and machines need money</b>
            <span>
              {left > 0
                ? `It has ${usd(String(left))}; a repo costs $${Limits.WebHump.toolsUsd}.`
                : `A repo costs $${Limits.WebHump.toolsUsd}; machines bill by the minute.`}
            </span>
          </p>
          <button className="btn btn-high hump-btn" onClick={(event) => props.onFund(event.currentTarget)} type="button">
            Fund it
          </button>
        </div>
      )}
      {error && (
        <p className="hump-error" role="alert">
          {error} {/own AI|plan|key/i.test(error) && <Link to="/me/ai">Connect your {plan} →</Link>}
        </p>
      )}
    </div>
  )
}
