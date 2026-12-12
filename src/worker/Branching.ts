import * as Memo from '../shared/Memo.ts'
import { clip } from '../shared/Trail.ts'
import * as Runtime from './Runtime.ts'
import * as Store from './Store.ts'
import type { Swarm } from './Swarm.ts'
import * as Work from './Work.ts'
import * as Limits from '../shared/Limits.ts'

export function names(list: readonly Runtime.Subagent[]) {
  const used = new Set<string>()
  const names = new Map<number, string>()
  for (const branch of [...list].sort((a, b) => a.agent_id - b.agent_id)) {
    const role = clip(branch.role.trim() || `subagent ${branch.agent_id}`, Limits.SharedTrail.speaker)
    const who = used.has(role) ? `${role} #${branch.agent_id}` : role
    used.add(who)
    names.set(branch.agent_id, who)
  }
  return names
}

export function unspent(branch: Pick<Runtime.Subagent, 'budget_usd' | 'spent_usd'>) {
  if (branch.budget_usd === undefined || !Number.isFinite(branch.budget_usd) || branch.budget_usd < 0) return null
  const spent = branch.spent_usd !== undefined && Number.isFinite(branch.spent_usd) && branch.spent_usd >= 0 ? branch.spent_usd : 0
  const left = Memo.units(branch.budget_usd.toFixed(Limits.SharedMemo.decimals)) - Memo.units(spent.toFixed(Limits.SharedMemo.decimals))
  return left > 0n ? left : 0n
}

const keptBytes = Limits.Branching.keptBytes

export const keptMs = Limits.Branching.keptMs

export const listingMs = Limits.Branching.listingMs

export const patienceMs = Limits.Branching.patienceMs

export async function list(self: Swarm, swarm: string, agent: string): Promise<Runtime.Result<{ agent: string | null; list: Runtime.Subagent[] }>> {
  const value = Runtime.subagents(self.env, swarm, agent).then((listed): Runtime.Result<{ agent: string | null; list: Runtime.Subagent[] }> =>
    listed.ok ? { ok: true, value: { agent, list: listed.value } } : listed,
  )
  const flight = { agent, at: Date.now(), pending: true, value }
  self.listing = flight
  const result = await value.catch((error: unknown) => ({
    detail: error instanceof Error ? error.message : String(error),
    ok: false as const,
    status: Limits.Http.unavailable,
  }))
  if (self.listing !== flight) return result
  self.listing = result.ok ? { ...flight, at: Date.now(), pending: false } : undefined
  if (result.ok && JSON.stringify(result.value.list).length < keptBytes) self.ctx.storage.kv.put('subagents', { agent, at: flight.at, list: result.value.list })
  return result
}

const budgetLeaseMs = Limits.Branching.budgetLeaseMs

export async function rebudget(self: Swarm, swarm: string, agent: string, branch: number) {
  const money = await Store.funds(self.env, swarm, agent)
  const funded = [...(money.shares.get(branch)?.values() ?? [])].reduce((sum, amount) => sum + amount, 0n)
  const total = (money.bases.get(branch) ?? 0n) + funded
  return Work.serial(self.board, 'budgeting', budgetLeaseMs, () =>
    Runtime.budget(self.env, swarm, agent, branch, Number(total > 0n ? total : 1n) / Limits.SharedSetup.microsPerDollar),
  )
}

const settleLeaseMs = Limits.Branching.settleLeaseMs

export async function settle(self: Swarm, input: Store.Settlement) {
  const ran = await Work.once(self.board, Store.settling(input), settleLeaseMs, () => Store.settle(self.env, input))
  return ran.ran ? ran.value : []
}

export async function settled(self: Swarm, row: Store.Row) {
  const agent = self.agent()?.id
  if (!agent) return
  const at = Date.now()
  const listed = await Runtime.subagents(self.env, row.id, agent)
  if (!listed.ok) return
  const closed = listed.value.filter((found) => found.parent_agent_id === null && found.status.state === 'closed')
  const settled = closed.length ? (await Store.funds(self.env, row.id, agent)).settled : new Set<number>()
  for (const branch of closed.filter((found) => !settled.has(found.agent_id)))
    await settle(self, { agent, branch: branch.agent_id, left: unspent(branch), swarm: row.id })
  self.kv.put('settledAt', at)
}

export const guards = { unread: true }

export async function release(self: Swarm, swarm: string, current: string) {
  for (const old of await Store.replaced(self.env, swarm, current)) {
    const listed = old.agent
      ? await Runtime.subagents(self.env, swarm, old.agent).catch((error: unknown) => ({
          detail: String(error),
          ok: false as const,
          status: Limits.Http.unavailable,
        }))
      : undefined
    if (guards.unread && listed && !listed.ok && listed.status !== Limits.Http.missing)
      throw new Error("The old agent's branches were not settled, since what they spent could not be read: " + listed.detail)
    for (const branch of old.branches) {
      const found = listed?.ok ? listed.value.find((agent) => agent.agent_id === branch) : undefined
      await settle(self, { agent: old.agent, branch, left: found ? unspent(found) : null, swarm })
    }
  }
}
