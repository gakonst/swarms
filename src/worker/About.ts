import * as Memo from '../shared/Memo.ts'
import { clip, redact } from '../shared/Trail.ts'
import * as Flow from './Flow.ts'
import * as Runtime from './Runtime.ts'
import * as Machine from './machines/About.ts'
import * as Nodes from './Nodes.ts'
import * as Persona from './Persona.ts'
import type { Dispatcher } from './Runner.ts'
import * as Store from './Store.ts'
import type { Swarm } from './Swarm.ts'
import * as Limits from '../shared/Limits.ts'

export const retryMs = Limits.About.retryMs

export const least = Memo.units('0.25')

export const most = Limits.About.most

export function read(self: Swarm) {
  return self.kv.get<string>('about') ?? null
}

export function clean(text: string) {
  const plain = redact(text).replace(/\s+/g, ' ').trim()
  if (!plain || plain.startsWith('{') || plain.startsWith('[')) return null
  return clip(plain, most)
}

function move(self: Swarm, event: Machine.Event) {
  const next = Machine.step(Machine.read(self.kv), event)
  if (next) Machine.write(self.kv, next)
  return next
}

export async function ensure(self: Swarm) {
  move(self, { now: Date.now(), type: 'lost' })
  const life = Machine.read(self.kv)
  if (life.at === 'owed') return settle(self, life)
  if (life.at !== 'idle' || Date.now() - life.since < retryMs) return
  const id = self.kv.get<string>('id')
  const agent = self.kv.get<Dispatcher>('dispatcher')?.id
  if (!id || !agent || self.kv.get<string>('form') !== 'tree' || self.kv.get<number>('archivedAt')) return
  const row = await Store.find(self.env, id)
  if (!row?.goal.trim()) return
  const found = await Nodes.state(self)
  const left = [...found.ledger.left.values()].reduce((sum, value) => (value > 0n ? sum + value : sum), 0n)
  if (left < least) return
  const asking = move(self, { now: Date.now(), type: 'ask' })
  if (asking?.at !== 'asking') return
  const asked = await Runtime.side(self.env, id, agent, Persona.about(row.goal))
  if (!asked.ok) return void move(self, { now: Date.now(), type: 'failed' })
  const spent = Flow.micro(asked.value.usage?.estimated_cost?.total_usd)
  const answered = move(self, { owed: spent > 0n ? Memo.decimal(spent) : null, text: clean(asked.value.text), type: 'answered' })
  if (answered?.at === 'owed') await settle(self, answered)
}

async function settle(self: Swarm, owed: Extract<Machine.About, { at: 'owed' }>) {
  if (await Nodes.charge(self, Nodes.root, owed.ask, Memo.units(owed.owed))) move(self, { now: Date.now(), type: 'charged' })
}
