import type { Address } from 'viem'
import type { Plan, PoolView } from '../shared/Api.ts'
import type { Halt } from '../shared/Drive.ts'
import * as Setup from '../shared/Setup.ts'
import * as Runtime from './Runtime.ts'
import * as Key from './machines/Key.ts'
import type * as Store from './Store.ts'
import type { Swarm } from './Swarm.ts'
import * as Limits from '../shared/Limits.ts'

export type Lender = { at: number; rider: Address }

export type Picked = { plan: Plan; rider: Address } | { plan: Plan; resting: number } | null

type Read = { at: number; runs: Setup.Harness[] }

type Kv = Pick<Swarm['kv'], 'delete' | 'get' | 'put'>

const ledgerKey = 'pool:ledger'

const creditRestKey = 'pool:creditRest'

export const guards = {
  fairBalance: true,
  failover: true,
  parallelSpread: true,
}

export type Resource = { kind: 'plan'; plan: Plan; rider: Address } | { kind: 'credit' }

export type LedgerEntry = {
  calls: number
  costMicro: number
  failures: number
  lastAt: number
  virtualCost: number
}

export type Ledger = Record<string, LedgerEntry>

export type FlightLease = {
  at: number
  id: string
  key: string
  resource: Resource
}

export type Flights = Map<string, FlightLease>

export type Candidate = Address | { plan: Plan; rider: Address }

export type AcquireInput = {
  candidates: readonly Candidate[]
  creditEligible: boolean
  exclude?: ReadonlySet<string> | undefined
  now: number
  plan: Plan
}

export type Acquired = {
  lease: FlightLease
  resource: Resource
}

export type SettleOutcome = {
  costMicro?: number | undefined
  creditExhausted?: boolean | undefined
  now: number
  ok: boolean
  rateLimitedUntil?: number | undefined
  revoked?: boolean | undefined
}

function lower(rider: string) {
  return rider.toLowerCase() as Address
}

function short(rider: string) {
  return rider.slice(0, Limits.Pool.shortHex) + '…' + rider.slice(-Limits.Pool.tailHex)
}

export function rested(rider: string, halt: Halt) {
  return halt.why === 'limited'
    ? `${short(rider)}'s subscription hit its limit, so the next lent subscription takes the turn; this one rests until ${new Date(halt.until).toISOString().slice(Limits.Pool.clockFrom, Limits.Pool.clockTo)} UTC.`
    : `${short(rider)}'s subscription is signed out, so the next lent subscription takes the turn.`
}

export function joined(rider: string, total: number) {
  return `${short(rider)} lent their subscription to this swarm; ${total} ${total === 1 ? 'subscription runs' : 'subscriptions take turns running'} it now.`
}

export function left(rider: string, total: number) {
  return `${short(rider)} took their subscription back; ${total} ${total === 1 ? 'is' : 'are'} lent now.`
}

export function dropped(rider: string) {
  return `${short(rider)}'s subscription can no longer run this swarm's agent, so it no longer lends to it.`
}

export function lenders(kv: Kv): Lender[] {
  return kv.get<Lender[]>('pool') ?? []
}

export function count(kv: Kv) {
  return lenders(kv).length
}

export function lent(kv: Kv, rider: string) {
  return lenders(kv).some((one) => one.rider === lower(rider))
}

export function lend(kv: Kv, rider: string, on: boolean, now: number) {
  const list = lenders(kv)
  const had = list.some((one) => one.rider === lower(rider))
  if (on === had) {
    if (on) kv.delete('pool:read:' + lower(rider))
    return false
  }
  if (on && list.length >= Limits.Pool.lendersMost) return false
  kv.put('pool', on ? [...list, { at: now, rider: lower(rider) }] : list.filter((one) => one.rider !== lower(rider)))
  kv.delete('pool:read:' + lower(rider))
  return true
}

export function soonestRest(kv: Kv, now: number): number | null {
  let soonest: number | null = null
  for (const one of lenders(kv)) {
    const until = resting(kv, one.rider, now)
    if (until !== null && (soonest === null || until < soonest)) soonest = until
  }
  return soonest
}

export function hasReadyLender(kv: Kv, now: number): boolean {
  return lenders(kv).some((one) => usable(kv, one.rider) && resting(kv, one.rider, now) === null)
}

export function rest(kv: Kv, rider: string, until: number) {
  kv.put('pool:rest:' + lower(rider), until)
}

export function forgetRead(kv: Kv, rider: Address) {
  const who = lower(rider)
  kv.delete('pool:read:' + who)
  kv.delete('pool:rest:' + who)
  kv.delete(creditRestKey)
}

export function unrest(kv: Kv) {
  for (const one of lenders(kv)) kv.delete('pool:rest:' + lower(one.rider))
  kv.delete(creditRestKey)
}

export function resting(kv: Kv, rider: string, now: number) {
  const until = kv.get<number>('pool:rest:' + lower(rider))
  return until !== undefined && until > now ? until : null
}

export function used(kv: Kv, rider: string) {
  kv.put('pool:last', lower(rider))
}

export function resourceKey(resource: Resource): string {
  return resource.kind === 'credit' ? 'credit' : 'plan:' + lower(resource.rider)
}

export function ledger(kv: Kv): Ledger {
  const raw = kv.get<unknown>(ledgerKey)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return { ...(raw as Ledger) }
}

function saveLedger(kv: Kv, next: Ledger) {
  const keys = Object.keys(next)
  if (keys.length <= Limits.Pool.ledgerEntriesMost) {
    kv.put(ledgerKey, next)
    return
  }
  const keep = keys.sort((a, b) => (next[b]?.lastAt ?? 0) - (next[a]?.lastAt ?? 0)).slice(0, Limits.Pool.ledgerEntriesMost)
  const trimmed: Ledger = {}
  for (const key of keep) {
    const entry = next[key]
    if (entry) trimmed[key] = entry
  }
  kv.put(ledgerKey, trimmed)
}

export function creditResting(kv: Kv, now: number): number | null {
  const until = kv.get<number>(creditRestKey)
  return until !== undefined && until > now ? until : null
}

export function restCredit(kv: Kv, until: number) {
  const current = kv.get<number>(creditRestKey) ?? 0
  if (until > current) kv.put(creditRestKey, until)
}

export function clearCreditRest(kv: Kv) {
  kv.delete(creditRestKey)
}

export function pruneFlights(flights: Flights, now: number) {
  for (const [id, lease] of flights) {
    if (now - lease.at >= Limits.Pool.leaseTtlMs) flights.delete(id)
  }
}

export function inFlightCounts(flights: Flights, now: number): Map<string, number> {
  pruneFlights(flights, now)
  const counts = new Map<string, number>()
  for (const lease of flights.values()) {
    counts.set(lease.key, (counts.get(lease.key) ?? 0) + 1)
  }
  return counts
}

function baselineVirtual(entries: Ledger, keys: readonly string[]): number {
  let min = Infinity
  for (const key of keys) {
    const existing = entries[key]
    if (existing && existing.virtualCost < min) min = existing.virtualCost
  }
  return Number.isFinite(min) ? min : 0
}

export function estimateCostMicro(usage?: { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number }): number {
  if (!usage) return Limits.Pool.defaultCallMicro
  const input = usage.input_tokens ?? usage.prompt_tokens ?? 0
  const output = usage.output_tokens ?? usage.completion_tokens ?? 0
  if (input <= 0 && output <= 0) return Limits.Pool.defaultCallMicro
  const micro = Math.round((input * Limits.Pool.inputMicroPerMillion + output * Limits.Pool.outputMicroPerMillion) / Limits.Boundless.microScale)
  return Math.max(1, micro)
}

export function acquire(kv: Kv, flights: Flights, input: AcquireInput): Acquired | null {
  const counts = inFlightCounts(flights, input.now)
  const entries = ledger(kv)
  const exclude = input.exclude
  const normalized = input.candidates.map((one) =>
    typeof one === 'string' ? { plan: input.plan, rider: lower(one) } : { plan: one.plan, rider: lower(one.rider) },
  )
  const seen = new Set<string>()
  const ready = normalized.filter((one) => {
    const id = one.rider + ':' + one.plan
    if (seen.has(id)) return false
    seen.add(id)
    return resting(kv, one.rider, input.now) === null && !exclude?.has('plan:' + one.rider)
  })
  const creditReady = input.creditEligible && !exclude?.has('credit') && creditResting(kv, input.now) === null
  const creditActive = counts.get('credit') ?? 0
  const readyKeys = ready.map((one) => 'plan:' + one.rider)
  const base = baselineVirtual(entries, readyKeys)

  let chosen: Resource | null = null
  if (ready.length > 0) {
    const scored = ready.map((one, index) => {
      const key = 'plan:' + one.rider
      const entry = entries[key]
      const active = counts.get(key) ?? 0
      const vcost = (entry?.virtualCost ?? base) + (guards.parallelSpread ? active * Limits.Pool.defaultCallMicro : 0)
      const calls = entry?.calls ?? 0
      const lastAt = entry?.lastAt ?? 0
      return { active, calls, index, key, lastAt, plan: one.plan, rider: one.rider, vcost }
    })
    scored.sort((a, b) => {
      if (guards.parallelSpread && a.active !== b.active) return a.active - b.active
      if (guards.fairBalance && a.vcost !== b.vcost) return a.vcost - b.vcost
      if (guards.fairBalance && a.calls !== b.calls) return a.calls - b.calls
      if (guards.fairBalance && a.lastAt !== b.lastAt) return a.lastAt - b.lastAt
      return a.index - b.index
    })
    const best = scored[0]!
    if (guards.parallelSpread && creditReady && best.active >= Limits.Pool.planConcurrency && creditActive < Limits.Pool.creditConcurrency) {
      chosen = { kind: 'credit' }
    } else {
      chosen = { kind: 'plan', plan: best.plan, rider: best.rider }
    }
  } else if (creditReady) {
    chosen = { kind: 'credit' }
  }

  if (!chosen) return null
  const key = resourceKey(chosen)
  if (!entries[key]) {
    entries[key] = {
      calls: 0,
      costMicro: 0,
      failures: 0,
      lastAt: 0,
      virtualCost: chosen.kind === 'plan' ? base : 0,
    }
    saveLedger(kv, entries)
  }
  const id = crypto.randomUUID()
  const lease: FlightLease = { at: input.now, id, key, resource: chosen }
  flights.set(id, lease)
  if (chosen.kind === 'plan') used(kv, chosen.rider)
  return { lease, resource: chosen }
}

export function settle(kv: Kv, flights: Flights, leaseId: string, outcome: SettleOutcome): FlightLease | null {
  const lease = flights.get(leaseId) ?? null
  if (lease) flights.delete(leaseId)
  if (!lease) return null
  const entries = ledger(kv)
  const existing = entries[lease.key] ?? { calls: 0, costMicro: 0, failures: 0, lastAt: 0, virtualCost: 0 }
  if (outcome.ok) {
    const charge = Math.max(1, Math.round(outcome.costMicro ?? Limits.Pool.defaultCallMicro))
    entries[lease.key] = {
      calls: existing.calls + 1,
      costMicro: existing.costMicro + charge,
      failures: existing.failures,
      lastAt: outcome.now,
      virtualCost: existing.virtualCost + charge,
    }
    saveLedger(kv, entries)
    return lease
  }
  entries[lease.key] = {
    ...existing,
    failures: existing.failures + 1,
    lastAt: outcome.now,
  }
  saveLedger(kv, entries)
  if (lease.resource.kind === 'plan') {
    if (outcome.rateLimitedUntil !== undefined) {
      rest(kv, lease.resource.rider, outcome.rateLimitedUntil)
    } else if (outcome.revoked) {
      rest(kv, lease.resource.rider, outcome.now + Limits.Drive.revokedReadMs)
      kv.delete('pool:read:' + lower(lease.resource.rider))
    }
  } else if (outcome.creditExhausted) {
    restCredit(kv, outcome.now + Limits.Pool.creditRestMs)
  }
  return lease
}

export function usable(kv: Kv, rider: Address, harness?: Setup.Harness): boolean {
  const kept = kv.get<Read>('pool:read:' + lower(rider))
  if (!kept) return true
  return harness ? kept.runs.includes(harness) : kept.runs.length > 0
}
export function view(kv: Kv, now: number, flights?: Flights): PoolView {
  const entries = ledger(kv)
  const counts = flights ? inFlightCounts(flights, now) : undefined
  const members = lenders(kv)
    .filter((lender) => usable(kv, lender.rider))
    .map((lender) => {
      const key = 'plan:' + lower(lender.rider)
      const stats = entries[key]
      const active = counts?.get(key) ?? 0
      const cached = kv.get<Read>('pool:read:' + lower(lender.rider))
      const plans = cached?.runs.length ? [...new Set(cached.runs.map((harness) => Setup.planOf(harness)))] : undefined
      return {
        at: lender.at,
        ...(stats ? { calls: stats.calls, spentMicro: stats.costMicro } : {}),
        ...(active > 0 ? { inFlight: active } : {}),
        ...(plans ? { plans } : {}),
        resting: resting(kv, lender.rider, now),
        rider: lender.rider,
      }
    })
  const creditEntry = entries['credit']
  const creditActive = counts?.get('credit') ?? 0
  const creditRest = creditResting(kv, now)
  const hasCreditStats = Boolean(creditEntry) || creditActive > 0 || creditRest !== null
  return {
    ...(hasCreditStats
      ? {
          credit: {
            calls: creditEntry?.calls ?? 0,
            inFlight: creditActive,
            resting: creditRest,
            spentMicro: creditEntry?.costMicro ?? 0,
          },
        }
      : {}),
    last: (kv.get<string>('pool:last') as Address | undefined) ?? null,
    members,
  }
}

export function riders(kv: Kv, row: Pick<Store.Row, 'ai' | 'creator'>): Address[] {
  const all = [...lenders(kv).map((one) => one.rider), ...(row.ai ? [lower(row.ai)] : []), ...(row.creator ? [lower(row.creator)] : [])]
  return [...new Set(all)]
}

export function spare(kv: Kv, row: Pick<Store.Row, 'ai' | 'creator'>, rider: string, harness: Setup.Harness, now: number) {
  const alt: Setup.Harness | null = harness === 'claude' ? 'codex' : harness === 'codex' ? 'claude' : null
  return riders(kv, row).some((one) => {
    if (one === lower(rider) || resting(kv, one, now) !== null) return false
    const list = kv.get<Read>('pool:read:' + one)?.runs ?? []
    return list.includes(harness) || (alt !== null && list.includes(alt))
  })
}

export function rotated(list: readonly Address[], last: string | undefined): Address[] {
  const at = last === undefined ? -1 : list.indexOf(lower(last))
  return at < 0 ? [...list] : [...list.slice(at + 1), ...list.slice(0, at + 1)]
}

async function runs(kv: Kv, env: Cloudflare.Env, rider: Address, now: number): Promise<Setup.Harness[]> {
  const kept = kv.get<Read>('pool:read:' + rider)
  if (kept && now - kept.at < Limits.Pool.readMs) return kept.runs
  const own = await Runtime.ai(env, rider)
  if (!own.ok) return kept?.runs ?? []
  const access = Key.access(own.value, now)
  const found = Setup.harnesses.filter((harness) => Key.runsOn(access, harness))
  kv.put('pool:read:' + rider, { at: now, runs: found } satisfies Read)
  return found
}

export async function readyPlanRiders(
  kv: Kv,
  env: Cloudflare.Env,
  row: Pick<Store.Row, 'ai' | 'creator'>,
  harness: Setup.Harness,
  now: number,
): Promise<{ plan: Plan; rider: Address }[]> {
  const order = rotated(riders(kv, row), kv.get<string>('pool:last'))
  if (!order.length) return []
  const read = await Promise.all(order.map((rider) => runs(kv, env, rider, now)))
  const preferred: { plan: Plan; rider: Address }[] = []
  const alternate: { plan: Plan; rider: Address }[] = []
  const alt: Setup.Harness | null = harness === 'claude' ? 'codex' : harness === 'codex' ? 'claude' : null
  for (let i = 0; i < order.length; i++) {
    const rider = order[i]!
    const available = read[i] ?? []
    if (resting(kv, rider, now) !== null) continue
    if (available.includes(harness)) {
      preferred.push({ plan: Setup.planOf(harness), rider })
    } else if (alt && available.includes(alt)) {
      alternate.push({ plan: Setup.planOf(alt), rider })
    }
  }
  return [...preferred, ...alternate]
}

export async function readyRiders(
  kv: Kv,
  env: Cloudflare.Env,
  row: Pick<Store.Row, 'ai' | 'creator'>,
  harness: Setup.Harness,
  now: number,
): Promise<Address[]> {
  const list = await readyPlanRiders(kv, env, row, harness, now)
  return list.map((one) => one.rider)
}

export async function pick(kv: Kv, env: Cloudflare.Env, row: Pick<Store.Row, 'ai' | 'creator'>, harness: Setup.Harness, now: number): Promise<Picked> {
  const plan = Setup.planOf(harness)
  const alt: Setup.Harness | null = harness === 'claude' ? 'codex' : harness === 'codex' ? 'claude' : null
  const order = rotated(riders(kv, row), kv.get<string>('pool:last'))
  const read = await Promise.all(order.map((rider) => runs(kv, env, rider, now)))
  const able = order
    .map((rider, index) => {
      const has = read[index] ?? []
      if (has.includes(harness)) return { plan, rider }
      if (alt && has.includes(alt)) return { plan: Setup.planOf(alt), rider }
      return null
    })
    .filter((entry): entry is { plan: Plan; rider: Address } => entry !== null)
  const ready = able.find((entry) => resting(kv, entry.rider, now) === null)
  if (ready) return ready
  const rests = able.flatMap((entry) => resting(kv, entry.rider, now) ?? [])
  return rests.length ? { plan: able[0]?.plan ?? plan, resting: Math.min(...rests) } : null
}
