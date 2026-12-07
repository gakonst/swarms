import type { Address } from 'viem'
import type { Member, Roster, Seat } from '../shared/Api.ts'
import * as Memo from '../shared/Memo.ts'
import * as Mention from '../shared/Mention.ts'
import * as Runtime from './Runtime.ts'
import { Held, limits } from './Held.ts'
import * as Problem from './Problem.ts'
import * as Store from './Store.ts'
import * as Limits from '../shared/Limits.ts'
import { assert } from '../shared/Assert.ts'
import { z } from 'zod'

export const period = Limits.Team.period

const held = new Held<Roster>(limits.rosters)

export function forget(swarm: string) {
  held.delete(swarm)
}

export function cached(swarm: string) {
  return held.get(swarm)
}

type Chair = { address: Address; limit: bigint | null; role: Seat['role'] }

const amount = z.union([z.number(), z.string(), z.null()]).optional()

const listing = z.object({
  memberBudget: amount,
  members: z.array(z.object({ limit: amount, member: z.string().regex(/^0x[0-9a-fA-F]{40}$/), role: z.enum(['admin', 'member']) })),
})

async function mates(env: Cloudflare.Env, team: string) {
  const [listed, operator] = await Promise.all([Runtime.teammates(env, team), Runtime.wallet(env)])
  if (!listed.ok) throw new Error(`The gateway did not list the swarm's team: ${listed.detail}`)
  if (!operator) throw new Error("The gateway did not say which wallet holds the swarm's team.")
  const read = listing.safeParse(listed.value)
  if (!read.success) {
    console.error("The gateway listed the swarm's team in an unreadable shape", read.error.issues)
    throw new Error("The gateway listed the swarm's team in an unreadable shape.")
  }
  return {
    chairs: read.data.members
      .filter((mate) => mate.member.toLowerCase() !== operator)
      .map((mate): Chair => ({ address: mate.member.toLowerCase() as Address, limit: units(mate.limit), role: mate.role })),
    memberBudget: units(read.data.memberBudget),
  }
}

export async function roster(env: Cloudflare.Env, row: Store.Row, loaded?: readonly Member[]): Promise<Roster> {
  const [listed, used] = await Promise.all([
    row.team ? mates(env, row.team) : undefined,
    row.team || row.steering === 'team' ? Store.allotted(env, row.id, Date.now() - period) : new Map<string, bigint>(),
  ])
  const chairs = listed?.chairs ?? []
  const budget = listed?.memberBudget ?? null
  const fallback = chairs.some((chair) => chair.role === 'admin') ? null : (row.creator ?? biggest(loaded ?? (await Store.members(env, row.id))))
  const lead = fallback?.toLowerCase() as Address | undefined
  const sat: Chair[] =
    lead && row.steering === 'team' && !chairs.some((chair) => chair.address === lead) ? [{ address: lead, limit: null, role: 'admin' }, ...chairs] : chairs
  const names = await Store.handles(
    env,
    sat.map((chair) => chair.address),
  )
  const seats = sat
    .map((chair): Seat => {
      const spent = used.get(chair.address) ?? 0n
      const most = chair.limit ?? BigInt(row.balance)
      return {
        address: chair.address,
        handle: names.get(chair.address) ?? Mention.short(chair.address),
        left: Memo.decimal(most > spent ? most - spent : 0n),
        limit: chair.limit === null ? null : Memo.decimal(chair.limit),
        role: chair.address === lead ? 'admin' : chair.role,
        spent: Memo.decimal(spent),
      }
    })
    .sort((a, b) => (a.role === b.role ? 0 : a.role === 'admin' ? -1 : 1))
  const value: Roster = {
    admins: lead ? [lead] : seats.filter((seat) => seat.role === 'admin').map((seat) => seat.address),
    memberBudget: budget === null ? null : Memo.decimal(budget),
    seats,
    steering: row.steering,
    team: row.team,
  }
  assert(
    value.admins.every((one) => one === one.toLowerCase()),
    'roster admins are lowercased',
    value.admins,
  )
  held.set(row.id, value)
  return value
}

export function unlisted(error: unknown) {
  return Problem.fail(Limits.Http.upstream, 'upstream_failed', error instanceof Error ? error.message : String(error))
}

export async function steerers(
  env: Cloudflare.Env,
  row: Store.Row,
  loaded?: readonly Member[],
): Promise<Problem.Result<(address: Address) => Seat | undefined>> {
  if (row.steering !== 'team') return Problem.ok(() => undefined)
  return roster(env, row, loaded).then(
    (found) => Problem.ok((address: Address) => found.seats.find((seat) => seat.address === address.toLowerCase())),
    unlisted,
  )
}

export async function steerer(env: Cloudflare.Env, row: Store.Row, address: Address, loaded?: readonly Member[]): Promise<Problem.Result<Seat | undefined>> {
  const found = await steerers(env, row, loaded)
  return found.ok ? Problem.ok(found.value(address)) : found
}

export async function admin(env: Cloudflare.Env, row: Store.Row, address: Address) {
  return (await roster(env, row)).admins.includes(address.toLowerCase() as Address)
}

async function led(env: Cloudflare.Env, team: string, admin: Address): Promise<Problem.Result<null>> {
  const address = admin.toLowerCase()
  const leads = async () => (await mates(env, team).catch(() => undefined))?.chairs.find((chair) => chair.address === address)
  const chair = await leads()
  if (chair?.role === 'admin') return Problem.ok(null)
  if (chair) await Runtime.dismiss(env, team, address)
  const added = await Runtime.enlist(env, team, { member: address, role: 'admin' })
  const after = await leads()
  if (added.ok || after?.role === 'admin') return Problem.ok(null)
  if (chair && !after) await Runtime.enlist(env, team, { member: address, role: chair.role })
  return Problem.fail(Limits.Http.upstream, 'upstream_failed', `The gateway did not add the swarm's admin to its team: ${added.detail}`)
}

export function named(row: { id: string; title: string }) {
  const kept = row.title
    .replace(/[^\p{L}\p{M}\p{N} ._&'-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, Limits.Team.nameMost)
    .trim()
  return kept || 'Swarm ' + row.id
}

async function founded(env: Cloudflare.Env, row: Store.Row): Promise<Problem.Result<Address>> {
  const made = await Runtime.team(env, named(row))
  if (!made.ok) return Problem.fail(Limits.Http.upstream, 'upstream_failed', `The gateway did not create the swarm's team: ${made.detail}`)
  const mine = made.value.address.toLowerCase() as Address
  const held = await Store.teamed(env, row.id, mine)
  assert(!held || held === held.toLowerCase(), "a swarm's team address is lowercased", held)
  if (held !== mine) await Runtime.disband(env, mine).catch(() => undefined)
  return held ? Problem.ok(held) : Problem.fail(Limits.Http.missing, 'not_found', 'No swarm has this id.')
}

export async function ensure(env: Cloudflare.Env, row: Store.Row, admin: Address): Promise<Problem.Result<Store.Row>> {
  const team = row.team ? Problem.ok(row.team) : await founded(env, row)
  if (!team.ok) return team
  const seated = await led(env, team.value, admin)
  if (!seated.ok) return seated
  forget(row.id)
  assert(team.value.length > 0, 'an ensured swarm has a team', row.id)
  return Problem.ok({ ...row, team: team.value })
}

function biggest(members: readonly Member[]) {
  const backers = members.filter((member) => Memo.units(member.backed) > 0n)
  return (
    backers.reduce<Member | undefined>((top, member) => (!top || Memo.units(member.backed) > Memo.units(top.backed) ? member : top), undefined)?.address ?? null
  )
}

function units(value: number | string | null | undefined) {
  if (value === null || value === undefined || value === '') return null
  return Memo.units(String(value))
}
