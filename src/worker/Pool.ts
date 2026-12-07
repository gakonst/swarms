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
  if (on === had) return false
  if (on && list.length >= Limits.Pool.lendersMost) return false
  kv.put('pool', on ? [...list, { at: now, rider: lower(rider) }] : list.filter((one) => one.rider !== lower(rider)))
  if (!on) kv.delete('pool:read:' + lower(rider))
  return true
}

export function rest(kv: Kv, rider: string, until: number) {
  kv.put('pool:rest:' + lower(rider), until)
}

export function unrest(kv: Kv) {
  for (const one of lenders(kv)) kv.delete('pool:rest:' + lower(one.rider))
}

export function resting(kv: Kv, rider: string, now: number) {
  const until = kv.get<number>('pool:rest:' + lower(rider))
  return until !== undefined && until > now ? until : null
}

export function used(kv: Kv, rider: string) {
  kv.put('pool:last', lower(rider))
}

export function view(kv: Kv, now: number): PoolView {
  const members = lenders(kv).map((lender) => ({
    at: lender.at,
    resting: resting(kv, lender.rider, now),
    rider: lender.rider,
  }))
  return {
    last: (kv.get<string>('pool:last') as Address | undefined) ?? null,
    members,
  }
}

export function riders(kv: Kv, row: Pick<Store.Row, 'ai' | 'creator'>): Address[] {
  const all = [...lenders(kv).map((one) => one.rider), ...(row.ai ? [lower(row.ai)] : []), ...(row.creator ? [lower(row.creator)] : [])]
  return [...new Set(all)]
}

export function spare(kv: Kv, row: Pick<Store.Row, 'ai' | 'creator'>, rider: string, harness: Setup.Harness, now: number) {
  return riders(kv, row).some(
    (one) => one !== lower(rider) && resting(kv, one, now) === null && (kv.get<Read>('pool:read:' + one)?.runs ?? []).includes(harness),
  )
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

export async function pick(kv: Kv, env: Cloudflare.Env, row: Pick<Store.Row, 'ai' | 'creator'>, harness: Setup.Harness, now: number): Promise<Picked> {
  const plan = Setup.planOf(harness)
  const order = rotated(riders(kv, row), kv.get<string>('pool:last'))
  const read = await Promise.all(order.map((rider) => runs(kv, env, rider, now)))
  const able = order.filter((_, index) => read[index]?.includes(harness))
  const ready = able.find((rider) => resting(kv, rider, now) === null)
  if (ready) return { plan, rider: ready }
  const rests = able.flatMap((rider) => resting(kv, rider, now) ?? [])
  return rests.length ? { plan, resting: Math.min(...rests) } : null
}
