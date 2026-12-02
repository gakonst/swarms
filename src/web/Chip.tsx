import * as Status from '../shared/Status.ts'

export function MoneyChip(props: { swarm: Parameters<typeof Status.money>[0] }) {
  const swarm = props.swarm
  const out = !Status.planned(swarm) && !(Number(swarm.remaining) > 0)
  return (
    <span className="money-chip" data-out={out || undefined}>
      <i aria-hidden="true" />
      {Status.money(swarm)}
    </span>
  )
}
