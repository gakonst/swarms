import { forwardRef, type ReactNode } from 'react'
import type { Config, Summary } from '../shared/Api.ts'
import * as Setup from '../shared/Setup.ts'
import * as Status from '../shared/Status.ts'
import { MoneyChip } from './Chip.tsx'
import { Fuel, type Prefill, type Target } from './Contribute.tsx'
import * as Pay from './pay.ts'

export const Box = forwardRef<
  HTMLElement,
  {
    config: Config | undefined
    creates?: boolean
    extra?: ReactNode
    first?: boolean
    focus?: number | undefined
    known?: Target | undefined
    least?: string | undefined
    locked?: boolean | undefined
    note: string
    onClose?: () => void
    onDone: (target: Target) => void
    onNote: (note: string) => void
    onOpen: () => void
    onSent?: (target: Target) => void
    open: boolean
    prefill: Prefill
    swarm: Pick<Summary, 'balance' | 'contributors' | 'id' | 'remaining' | 'status' | 'title' | 'why'> & {
      nickname?: string | null
      reason?: string | null | undefined
      setup?: Summary['setup'] | undefined
    }
    target: () => Promise<Target>
    wants?: string | undefined
  }
>(function Box(props, ref) {
  const swarm = props.swarm
  const flow = Pay.useFlow(swarm.id)
  const chip = <MoneyChip swarm={swarm} />
  const out = Status.broke(swarm)
  const buys = Setup.planned(swarm.setup)
    ? 'Pays for machines and repos. Model calls run on a lent plan.'
    : 'Pays for machines, repos, and model calls when no plan is lent.'
  return (
    <aside className="box" data-open={props.open} id="back" ref={ref}>
      {!props.first && flow.at !== 'counted' && (
        <header className="box-head">
          <h3>{out ? 'Add money' : 'Back it'}</h3>
          {chip}
        </header>
      )}
      {props.open || flow.at !== 'idle' ? (
        <Fuel
          buys={buys}
          chip={chip}
          config={props.config}
          creates={props.creates}
          extra={props.extra}
          first={props.first}
          focus={props.focus}
          known={props.known}
          least={props.least}
          locked={props.locked}
          note={props.note}
          onClose={props.onClose}
          onDone={props.onDone}
          onNote={props.onNote}
          onSent={props.onSent}
          prefill={props.prefill}
          slot={swarm.id}
          target={props.target}
          wants={props.wants}
        />
      ) : (
        <button className="btn btn-high fuel-go" onClick={props.onOpen} type="button">
          Back it
        </button>
      )}
    </aside>
  )
})
