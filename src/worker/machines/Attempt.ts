import { z } from 'zod'
import type * as Nodes from '../Nodes.ts'
import type { Kv } from './Tree.ts'
import * as Assert from '../../shared/Assert.ts'

const pick = z.object({ harness: z.string(), model: z.string(), spent: z.string(), turn: z.string().optional(), why: z.string().nullable() })

const record = z.object({
  agent: z.string(),
  at: z.number(),
  bound: z.boolean().optional(),
  pick: pick.optional(),
  sub: z.number(),
  turn: z.string().optional(),
})

export type Attempt = { kind: 'Fresh' } | { bound: boolean; kind: 'Spawned'; spawned: Nodes.Spawned }

export type Event = { bound: boolean; spawned: Nodes.Spawned; type: 'spawned' } | { type: 'bound' }

export const leftovers = ['picked:', 'prompted:'] as const

export function key(run: string) {
  return 'run:' + run
}

export function read(kv: Kv, run: string): Attempt {
  const raw = kv.get<unknown>(key(run))
  if (raw === undefined) return { kind: 'Fresh' }
  const { bound, pick, turn, ...rest } = record.parse(raw)
  return { bound: bound ?? true, kind: 'Spawned', spawned: { ...rest, ...(pick ? { pick: picked(pick) } : {}), ...(turn ? { turn } : {}) } }
}

function picked({ turn, ...rest }: z.infer<typeof pick>): Nodes.Pick {
  return { ...rest, ...(turn ? { turn } : {}) }
}

export function step(at: Attempt, event: Event): Attempt {
  if (event.type === 'spawned') {
    Assert.assert(at.kind === 'Fresh', 'A run spawns once.', { at, event })
    return { bound: event.bound, kind: 'Spawned', spawned: event.spawned }
  }
  Assert.assert(at.kind === 'Spawned' && !at.bound, 'A run binds its budget once, after its spawn.', { at, event })
  return { ...at, bound: true }
}

export function write(kv: Kv, run: string, at: Attempt, event: Event): Extract<Attempt, { kind: 'Spawned' }> {
  const next = step(at, event)
  Assert.assert(next.kind === 'Spawned', 'A written attempt has spawned.', { next })
  kv.put(key(run), { ...next.spawned, bound: next.bound })
  if (event.type === 'spawned') for (const prefix of leftovers) kv.delete(prefix + run)
  return next
}
