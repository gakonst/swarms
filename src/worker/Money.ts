import type { Hand } from '../shared/Api.ts'
import * as Credit from '../shared/Credit.ts'
import * as Memo from '../shared/Memo.ts'
import * as Branching from './Branching.ts'
import * as Runtime from './Runtime.ts'
import * as Hands from './Hands.ts'
import * as Store from './Store.ts'
import * as Clock from './Clock.ts'
import * as Words from './Words.ts'
import type { Swarm } from './Swarm.ts'
import * as Limits from '../shared/Limits.ts'

type Money = { known: boolean; left: bigint; listed: Runtime.Listed[] | undefined; row: Store.Row }

type Plan = { credit: boolean; hands: boolean }

export const everything: Plan = { credit: true, hands: true }

const unbackedMs = Limits.Money.unbackedMs

export const guards = { fresh: true, lower: true }

function earned(hand: Runtime.Listed) {
  const charges = hand['charges'] as { usd?: unknown } | null | undefined
  return typeof charges?.usd === 'number' && charges.usd > 0 ? Memo.units(charges.usd.toFixed(Limits.SharedMemo.decimals)) : 0n
}

async function settle(self: Swarm, row: Store.Row, listed: Runtime.Backing[]) {
  if (!listed.length) return false
  const known = new Map((await Store.backings(self.env, row.id)).map((gift) => [gift.id, gift]))
  let changed = false
  const raising: [Runtime.Backing, Store.Gift, bigint][] = []
  const lowering: [Runtime.Backing, Store.Gift, bigint][] = []
  for (const each of listed) {
    const id = Credit.backing(each.key)
    const gift = known.get(id)
    const spent = Memo.units(each.spent)
    if (!gift) {
      if (spent === 0n) continue
      const adopted = await Store.give(self.env, {
        amount: String(spent),
        channel: each.key,
        contributor: each.backer,
        id,
        note: null,
        note_id: null,
        swarm: row.id,
        token: 'mach',
      })
      if (adopted)
        self.log('funds', `A key ${Words.short(each.backer)} approved at the gateway paid $${Words.trim(Memo.decimal(spent))} for the swarm`, each.key)
      changed = changed || adopted !== null
      continue
    }
    const held = BigInt(gift.amount)
    const left = Memo.units(each.left)
    const reach = spent + (left > 0n ? left : 0n)
    const worth = each.ended ? spent : reach
    const counted = held > worth ? worth : held < spent ? spent : held
    if (held === counted) continue
    if (counted < held) lowering.push([each, gift, counted])
    else raising.push([each, gift, counted])
  }
  for (const [each, gift, counted] of [...raising, ...(guards.lower ? lowering : [])]) {
    const taken = await Store.lower(self.env, row.id, gift.id, String(counted), gift.amount)
    if (!taken) continue
    changed = true
    if (counted > BigInt(gift.amount)) continue
    self.log(
      'funds',
      each.ended
        ? `${Words.short(each.backer)}'s backing ended after paying $${Words.trim(Memo.decimal(counted))}; the rest never left their wallet`
        : `${Words.short(each.backer)}'s approval of $${Words.trim(each.limit)} can pay $${Words.trim(Memo.decimal(counted))} in all; the rest is out of the swarm's reach and stays theirs`,
      each.key,
    )
    await lowered(self, row.id, taken).catch((error: unknown) => console.error('Lowering branch budgets failed', error))
  }
  return changed
}

async function lowered(self: Swarm, swarm: string, taken: { agent: string; branch: number }[]) {
  const agent = self.agent()?.id
  const mine = taken.filter((each) => each.agent === agent)
  if (!agent || !mine.length) return
  const { bases } = await Store.funds(self.env, swarm, agent)
  for (const each of mine) if (bases.has(each.branch)) await Branching.rebudget(self, swarm, agent, each.branch)
  self.changed('branches')
}

export async function refresh(self: Swarm, row: Store.Row, plan: Plan = everything): Promise<Money> {
  const unbacked = self.kv.get<number>('unbacked')
  const backable = plan.credit && !(typeof unbacked === 'number' && Date.now() - unbacked < unbackedMs)
  const [hands, credit, backings] = await Promise.all([
    plan.hands ? Runtime.hands(self.env, row.id) : undefined,
    plan.credit ? Runtime.credit(self.env, row.id) : undefined,
    backable ? Runtime.backings(self.env, row.id) : undefined,
  ])
  const credited = credit?.ok ? Memo.units(credit.value.left) : BigInt(row.pool_left)
  const spent = credit?.ok ? Memo.units(credit.value.spent) : BigInt(row.pool_spent)
  const backed = backings?.ok ? Memo.units(backings.value.left) : BigInt(row.sponsor_left)
  const used = backings?.ok ? Memo.units(backings.value.spent) : BigInt(row.sponsor_spent)
  const left = credited + backed
  const known = !plan.credit || (!!credit?.ok && (!backable || !!backings?.ok))
  const previous = self.kv.get<Hand[]>('hands') ?? []
  const connected = hands?.ok ? hands.value.hands.filter((hand) => hand.connected) : undefined
  const pool = {
    machines: connected?.length ?? previous.length,
    pool_left: Number(credited),
    pool_spent: Number(spent),
    sponsor_left: Number(backed),
    sponsor_spent: Number(used),
  }
  const same =
    Number(row.machines) === pool.machines &&
    Number(row.pool_left) === pool.pool_left &&
    Number(row.pool_spent) === pool.pool_spent &&
    Number(row.sponsor_left) === pool.sponsor_left &&
    Number(row.sponsor_spent) === pool.sponsor_spent
  const first = guards.fresh && !same
  if (first) await Store.update(self.env, row.id, pool)
  const settling = backings?.ok
    ? await settle(self, row, backings.value.backings).catch((error: unknown) => (console.error('Settling backings failed', error), undefined))
    : undefined
  const recovered =
    credit?.ok && Memo.units(credit.value.deposited) > 0n
      ? await recover(self, row, credit.value.deposited).catch((error: unknown) => (console.error('Recovering credited transfers failed', error), 0))
      : 0
  const settled = settling === true || recovered > 0
  if (backings?.ok && settling !== undefined && backings.value.backings.every((each) => each.ended)) self.kv.put('unbacked', Date.now())

  if (connected) await joined(self, row, connected, new Set(previous.map((hand) => hand.name)))

  const listed = hands?.ok ? hands.value.hands : undefined
  if (same && !settled) return { known, left: room(left, row), listed, row }

  if (!same && !first) await Store.update(self.env, row.id, pool)
  const paid = Number(row.spent) - Number(row.pool_spent) - Number(row.sponsor_spent) + pool.pool_spent + pool.sponsor_spent
  const updated = settled ? ((await Store.find(self.env, row.id)) ?? row) : { ...row, ...pool, remaining: Number(row.balance) - paid, spent: paid }
  self.remember(updated)
  self.beacon(updated)
  if (settled) self.changed('detail', 'members')
  return { known, left: room(left, updated), listed, row: updated }
}

export function room(left: bigint, row: Pick<Store.Row, 'balance' | 'spent'>) {
  const remaining = BigInt(row.balance) - BigInt(row.spent)
  return left < remaining ? left : remaining
}

export async function recover(self: Swarm, row: Store.Row, deposited: string) {
  if (self.kv.get<string>('deposited') === deposited) return 0
  const listed = await Runtime.deposits(self.env, row.id)
  if (!listed.ok) return 0
  const transfers = new Map<string, Runtime.Credited[]>()
  for (const deposit of listed.value.deposits) {
    const hash = deposit.hash.toLowerCase()
    transfers.set(hash, [...(transfers.get(hash) ?? []), deposit])
  }
  const counted = transfers.size ? await Store.counted(self.env, [...transfers.keys()]) : new Set<string>()
  const written: Store.Gift[] = []
  for (const [hash, logs] of transfers) {
    const first = logs[0]
    if (!first || counted.has(hash)) continue
    const total = logs.reduce((sum, deposit) => sum + Memo.units(deposit.amount), 0n)
    const gift = await Store.give(self.env, {
      amount: String(total),
      channel: null,
      contributor: first.from,
      id: hash,
      note: null,
      note_id: null,
      swarm: row.id,
      token: first.token,
    })
    if (gift) written.push(gift)
  }
  self.kv.put('deposited', deposited)
  for (const gift of written)
    await self.contributed({
      amount: Memo.decimal(BigInt(gift.amount)),
      contributor: gift.contributor,
      hash: gift.id,
      kind: 'new',
      note: null,
      noteId: null,
      swarm: row.id,
      token: gift.token,
    })
  return written.length
}

export async function joined(self: Swarm, row: Store.Row, connected: Runtime.Listed[], previous: ReadonlySet<string>) {
  const arrived = connected.some((hand) => !previous.has(hand.name))
  const issued = new Map((arrived ? await Hands.seen(self, row.id, await Hands.list(self.env, row.id), connected) : []).map((hand) => [hand.name, hand]))
  const fresh = connected.filter((hand) => !previous.has(hand.name))
  await Promise.all(
    fresh
      .filter((hand) => issued.has(hand.name) && 'cap' in hand && self.turn())
      .map((hand) => Runtime.cap(self.env, row.id, hand.name, Number(Memo.decimal(allowance(self, row, hand, BigInt(self.kv.get<string>('handCap') ?? '0')))))),
  )
  for (const hand of fresh) {
    const guest = issued.get(hand.name)
    self.log(
      'machine',
      guest
        ? `A contributor's machine joined the swarm as hand ${hand.name}${guest.label ? ` (${guest.label})` : ''}.`
        : `Machine ${hand.name} joined the swarm.`,
    )
  }
  for (const name of previous) if (!connected.some((hand) => hand.name === name)) self.log('machine', `Machine ${name} left.`)
  if (connected.length === previous.size && connected.every((hand) => previous.has(hand.name))) return
  self.kv.put(
    'hands',
    connected.map((hand) => ({ connected: true, name: hand.name })),
  )
  self.changed('hands', 'members')
  if (fresh.length) await self.wake('note')
}

export async function cap(self: Swarm, row: Store.Row, amount: bigint, known: Runtime.Listed[] | undefined) {
  self.kv.put('handCap', String(amount))
  if (!known && !(self.kv.get<Hand[]>('hands') ?? []).length) return
  const listed: Runtime.Listed[] = known ?? (await Runtime.hands(self.env, row.id).then((found) => (found.ok ? found.value.hands : [])))
  await Promise.all(
    listed
      .filter((found) => found.connected && 'cap' in found)
      .map((hand) => {
        self.kv.put('handTurn:' + hand.name, String(earned(hand)))
        return Runtime.cap(self.env, row.id, hand.name, Number(Memo.decimal(allowance(self, row, hand, amount))))
      }),
  )
}

export function allowance(self: Swarm, row: Store.Row, hand: Runtime.Listed, perTurn: bigint) {
  const now = Date.now()
  const total = earned(hand)
  const known = self.kv.get<{ at: number; usd: string }>('handDay:' + hand.name)
  const day = known && now - known.at < Clock.dayMs ? known : { at: now, usd: String(total) }
  if (day !== known) self.kv.put('handDay:' + hand.name, day)
  const turn = perTurn - (total - BigInt(self.kv.get<string>('handTurn:' + hand.name) ?? String(total)))
  const today = BigInt(row.balance) / Hands.share - (total - BigInt(day.usd))
  const left = turn < today ? turn : today
  return left > 0n ? left : 0n
}
