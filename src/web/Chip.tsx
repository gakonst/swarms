import * as Status from '../shared/Status.ts'

export function MoneyChip(props: { swarm: Status.Purse }) {
  const swarm = props.swarm
  return (
    <span className="money-chip" data-out={Status.broke(swarm) || undefined}>
      <i aria-hidden="true" />
      {Status.money(swarm)}
    </span>
  )
}
