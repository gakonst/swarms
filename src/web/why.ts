import type * as Tree from '../shared/Tree.ts'
import { spent, stamp, usd } from './format.ts'
import * as Grove from './grove.ts'

const ends: Record<Tree.End['kind'], string> = {
  barrier: 'Ruled out by a barrier',
  exhausted: 'Exhausted',
  merged: 'Merged',
  refuted: 'Refuted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
}

export function why(node: Tree.Node, nodes: Readonly<Record<string, Tree.Node>>) {
  if (node.status === 'proven') return node.proof ? `Checked by Lean ${stamp(node.proof.at)}` : 'Checked by Lean'
  if (node.status === 'dead end') return node.end ? `${ends[node.end.kind]}: ${node.end.why}` : 'Ended'
  if (node.paused !== null && node.status !== 'in flight') return `Paused: ${node.paused} runs without a result`
  if (node.status === 'in flight')
    return node.run?.checking
      ? 'A worker says proved. The verifier is building it; proven only once it checks.'
      : node.run
        ? `Run ${node.run.k} is working: ${spent(node.run.spent)} of ${usd(node.run.budget)} spent`
        : 'Working'
  const waits = node.needs.map((need) => nodes[need]).filter((need): need is Tree.Node => !!need && need.status !== 'proven')
  if (waits.length) return `Waits on ${waits.map((need) => need.title).join(', ')}`
  if (node.status === 'funded') return 'Money is committed. It starts when a worker is free.'
  const ran = Number(node.money.spent) > 0
  if (Grove.needsMoney(node))
    return ran ? 'Its money ran out. Ride it to keep it going.' : 'Needs $0.50 to start. Ride it, or wait for the swarm to approve it.'
  const grew = node.children.map((child) => nodes[child]).filter((child): child is Tree.Node => !!child && !Grove.closed(child))
  if (grew.length) return `Waits on what grew under it: ${grew.map((child) => child.title).join(', ')}`
  return `${usd(node.money.left)} left, waiting for its ${ran ? 'next' : 'first'} run.`
}
