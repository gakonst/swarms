import type { Branch, Detail, Lent, Member, Plan, PoolMember } from '../shared/Api.ts'
import * as Crew from '../shared/Crew.ts'
import type * as Drive from '../shared/Drive.ts'
import * as Limits from '../shared/Limits.ts'
import * as Mention from '../shared/Mention.ts'
import * as Setup from '../shared/Setup.ts'

export type ActiveThread =
  | { id: number; item: Drive.Item; kind: 'worker'; model: string; runner: string; startedAt: number; thinking: string; title: string }
  | { id: number; item?: Drive.Item | undefined; kind: 'lead'; model: string; runner: string; startedAt: number | null; thinking: string; title: string }
  | {
      id: number
      item?: Drive.Item | undefined
      itemId: number | null
      kind: 'peer'
      model: string
      owner: string
      peer: Drive.Peer
      runner: string
      startedAt: number
      thinking?: string | undefined
      title: string
    }
  | { branch: Crew.Member; id: number; kind: 'branch'; model: string; runner: string; spent: number; thinking: string; title: string }

export type RiderPlan = {
  at: number
  calls: number
  inFlight: number
  plan: string
  resting: number | null
  spentMicro: number
  state: 'active' | 'ready' | 'resting'
}

export type RiderEntry = {
  address: string
  available: string
  backed: string
  backedAmount: number
  handle: string
  hands: Lent[]
  named: boolean
  peers: Drive.Peer[]
  plan: RiderPlan | null
  since: number
  starter: boolean
  steered: string
  transfers: number
}

export type RosterSummary = {
  backed: number
  handsOnline: number
  handsTotal: number
  peersTotal: number
  peersWorking: number
  planCalls: number
  planSpentMicro: number
  plansReady: number
  plansTotal: number
  riders: number
}

export type Roster = {
  riders: RiderEntry[]
  totals: RosterSummary
  unattributedHands: Lent[]
}

const planLabels: Record<Setup.Harness | Plan, string> = {
  antigravity: 'Gemini',
  claude: 'Claude',
  codex: 'ChatGPT',
}

export function planLabel(swarm: Pick<Detail, 'board' | 'setup'>) {
  const key = swarm.board?.plan ?? swarm.setup?.harness ?? 'claude'
  return planLabels[key]
}

export function handleMap(swarm: Pick<Detail, 'handles'>, members: readonly Member[]) {
  const map = new Map<string, string>()
  for (const [address, name] of Object.entries(swarm.handles ?? {})) {
    if (name) map.set(address.toLowerCase(), name)
  }
  for (const member of members) {
    if (member.handle && !member.handle.startsWith('0x')) map.set(member.address.toLowerCase(), member.handle)
  }
  return map
}

export function resolveHandle(address: string, names: ReadonlyMap<string, string>) {
  const found = names.get(address.toLowerCase())
  return found ? { handle: found, named: true } : { handle: Mention.short(address), named: false }
}

export function activeThreads(
  swarm: Pick<Detail, 'board' | 'setup' | 'status' | 'working'>,
  agents: readonly Branch[] | undefined,
): { done: number; queued: number; threads: ActiveThread[] } {
  const board = swarm.board
  const leadModel = Setup.shortModel(swarm.setup?.model) || Setup.shortModel(Setup.fable)
  const leadThinking = Setup.defaultThinking(leadModel)
  const items = board?.items ?? []
  const byId = new Map(items.map((item) => [item.id, item]))
  const workers = board?.workers ?? []
  const workerItems = new Set<number>()
  const threads: ActiveThread[] = []

  for (const worker of workers) {
    const item = byId.get(worker.item)
    if (!item) continue
    workerItems.add(item.id)
    threads.push({
      id: item.id,
      item,
      kind: 'worker',
      model: leadModel,
      runner: 'Worker',
      startedAt: worker.startedAt,
      thinking: leadThinking,
      title: item.title,
    })
  }

  let leadShown = false
  for (const item of items) {
    if (item.state !== 'flying' || workerItems.has(item.id)) continue
    leadShown = true
    threads.push({
      id: item.id,
      item,
      kind: 'lead',
      model: leadModel,
      runner: item.turn === null ? 'Worker' : 'Lead AI',
      startedAt: swarm.working?.since ?? item.at,
      thinking: leadThinking,
      title: item.title,
    })
  }

  if (!leadShown && swarm.status === 'running' && swarm.working) {
    threads.push({
      id: 0,
      kind: 'lead',
      model: leadModel,
      runner: 'Lead AI',
      startedAt: swarm.working.since,
      thinking: leadThinking,
      title: 'Coordinating the swarm',
    })
  }

  const peers = board?.peers ?? []
  const seenPeers = new Set<number>()
  for (const peer of peers) {
    if (peer.state !== 'working') continue
    seenPeers.add(peer.id)
    const item = peer.item !== null ? byId.get(peer.item) : undefined
    threads.push({
      id: peer.id,
      item,
      itemId: peer.item,
      kind: 'peer',
      model: peer.model,
      owner: peer.owner,
      peer,
      runner: peer.name,
      startedAt: peer.seen,
      title: item ? item.title : peer.item !== null ? 'Board item #' + String(peer.item) : 'Working on the board',
    })
  }

  for (const item of items) {
    if (item.state !== 'held' || !item.holder || seenPeers.has(item.holder.agent)) continue
    const peer = peers.find((one) => one.id === item.holder?.agent)
    if (!peer) continue
    threads.push({
      id: peer.id,
      item,
      itemId: item.id,
      kind: 'peer',
      model: peer.model,
      owner: peer.owner,
      peer,
      runner: peer.name,
      startedAt: peer.seen,
      title: item.title,
    })
  }

  const crew = agents ? Crew.board(agents) : []
  for (const branch of crew) {
    if (branch.state !== 'working') continue
    const branchModel = Setup.shortModel(branch.model) || leadModel
    threads.push({
      branch,
      id: branch.id,
      kind: 'branch',
      model: branchModel,
      runner: branch.title,
      spent: branch.spent,
      thinking: branch.thinking || Setup.defaultThinking(branchModel),
      title: branch.summary || 'Active · watch live trace',
    })
  }

  return {
    done: board?.counts.done ?? 0,
    queued: board?.counts.open ?? 0,
    threads,
  }
}

function planSlot(member: PoolMember | undefined, last: string | null | undefined, label: string, now: number): RiderPlan {
  if (!member) {
    return {
      at: 0,
      calls: 0,
      inFlight: 0,
      plan: label,
      resting: null,
      spentMicro: 0,
      state: 'ready',
    }
  }
  const resting = member.resting !== null && member.resting > now
  const active = !resting && ((member.inFlight ?? 0) > 0 || (!!last && member.rider.toLowerCase() === last.toLowerCase()))
  const memberPlan = member.plans?.length ? member.plans.map((one) => planLabels[one]).join(' / ') : label
  return {
    at: member.at,
    calls: member.calls ?? 0,
    inFlight: member.inFlight ?? 0,
    plan: memberPlan,
    resting: resting ? member.resting : null,
    spentMicro: member.spentMicro ?? 0,
    state: resting ? 'resting' : active ? 'active' : 'ready',
  }
}

function rank(entry: RiderEntry) {
  let score = 0
  if (entry.plan?.state === 'active') score += Limits.WebSwarm.headFacts * Limits.WebRoom.here
  else if (entry.plan?.state === 'ready') score += Limits.WebRoom.here * 2
  else if (entry.plan) score += Limits.WebRoom.here
  if (entry.peers.some((peer) => peer.state === 'working')) score += Limits.WebRoom.here * 2
  else if (entry.peers.length > 0) score += 2
  if (entry.hands.some((hand) => hand.connected)) score += Limits.WebRoom.here * 2
  else if (entry.hands.length > 0) score += 2
  if (entry.backedAmount > 0) score += 1
  return score
}

export function roster(
  swarm: Pick<Detail, 'board' | 'contributions' | 'creator' | 'handles' | 'lenderPool' | 'lenders' | 'setup'>,
  members: readonly Member[],
  hands: readonly Lent[],
  now = Date.now(),
): Roster {
  const names = handleMap(swarm, members)
  const starter = swarm.creator?.toLowerCase() ?? null
  const byAddress = new Map<string, RiderEntry>()
  const ensure = (raw: string, at: number) => {
    const address = raw.toLowerCase()
    const kept = byAddress.get(address)
    if (kept) {
      if (at > 0 && (kept.since === 0 || at < kept.since)) kept.since = at
      return kept
    }
    const identity = resolveHandle(address, names)
    const created: RiderEntry = {
      address,
      available: '0.000000',
      backed: '0.000000',
      backedAmount: 0,
      handle: identity.handle,
      hands: [],
      named: identity.named,
      peers: [],
      plan: null,
      since: at,
      starter: starter === address,
      steered: '0.000000',
      transfers: 0,
    }
    byAddress.set(address, created)
    return created
  }

  for (const member of members) {
    const entry = ensure(member.address, member.since)
    entry.available = member.available
    entry.backed = member.backed
    entry.backedAmount = Number(member.backed) || 0
    entry.steered = member.steered
  }

  const contributionSums = new Map<string, { amount: number; count: number; since: number }>()
  for (const item of swarm.contributions) {
    const key = item.contributor.toLowerCase()
    const prev = contributionSums.get(key)
    const value = Number(item.amount) || 0
    contributionSums.set(key, {
      amount: (prev?.amount ?? 0) + value,
      count: (prev?.count ?? 0) + 1,
      since: prev ? Math.min(prev.since, item.at) : item.at,
    })
  }
  for (const [address, stats] of contributionSums) {
    const entry = ensure(address, stats.since)
    entry.transfers = stats.count
    if (entry.backedAmount <= 0 && stats.amount > 0) {
      entry.backedAmount = stats.amount
      entry.backed = stats.amount.toFixed(Limits.SharedMemo.decimals)
    }
  }

  const label = planLabel(swarm)
  const poolMembers = new Map((swarm.lenderPool?.members ?? []).map((member) => [member.rider.toLowerCase(), member]))
  const lenderAddresses = new Set<string>([
    ...(swarm.lenders ?? []).map((one) => one.toLowerCase()),
    ...(swarm.lenderPool?.members ?? []).map((one) => one.rider.toLowerCase()),
  ])
  for (const address of lenderAddresses) {
    const member = poolMembers.get(address)
    const entry = ensure(address, member?.at ?? 0)
    entry.plan = planSlot(member, swarm.lenderPool?.last, label, now)
  }

  for (const peer of swarm.board?.peers ?? []) {
    const entry = ensure(peer.owner, peer.at)
    entry.peers.push(peer)
  }

  const unattributedHands: Lent[] = []
  for (const hand of hands) {
    if (hand.contributor) {
      const entry = ensure(hand.contributor, hand.at)
      entry.hands.push(hand)
    } else {
      unattributedHands.push(hand)
    }
  }

  const riders = [...byAddress.values()]
  for (const entry of riders) {
    entry.peers.sort((a, b) => {
      const order = (state: Drive.PeerState) => (state === 'working' ? 0 : state === 'idle' ? 1 : 2)
      return order(a.state) - order(b.state) || b.seen - a.seen
    })
    entry.hands.sort((a, b) => Number(b.connected) - Number(a.connected) || b.at - a.at)
  }
  riders.sort((a, b) => rank(b) - rank(a) || b.backedAmount - a.backedAmount || (a.since || Number.MAX_SAFE_INTEGER) - (b.since || Number.MAX_SAFE_INTEGER))

  const plans = riders.map((rider) => rider.plan).filter((plan): plan is RiderPlan => plan !== null)
  const allPeers = swarm.board?.peers ?? []
  const totals: RosterSummary = {
    backed: riders.reduce((sum, rider) => sum + rider.backedAmount, 0),
    handsOnline: hands.filter((hand) => hand.connected).length,
    handsTotal: hands.length,
    peersTotal: allPeers.length,
    peersWorking: allPeers.filter((peer) => peer.state === 'working').length,
    planCalls: plans.reduce((sum, plan) => sum + plan.calls, 0),
    planSpentMicro: plans.reduce((sum, plan) => sum + plan.spentMicro, 0),
    plansReady: plans.filter((plan) => plan.state !== 'resting').length,
    plansTotal: plans.length,
    riders: riders.length,
  }

  return { riders, totals, unattributedHands }
}

export function microUsd(micro: number) {
  return (micro / Limits.Boundless.microScale).toFixed(Limits.SharedMemo.decimals)
}
