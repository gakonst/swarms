import { z } from 'zod'
import * as Assert from '../../shared/Assert.ts'

export type Agent = { at?: number | undefined; briefed: boolean; cursor: number; id: string; instructed?: boolean | undefined; url: string }

export type Store = { delete(key: string): unknown; get<T>(key: string): T | undefined; put(key: string, value: unknown): void }

export type Change = Partial<Pick<Agent, 'briefed' | 'cursor' | 'instructed' | 'url'>>

const schema = z
  .object({ at: z.number().optional(), briefed: z.boolean(), cursor: z.number(), id: z.string(), instructed: z.boolean().optional(), url: z.string() })
  .loose()

export function read(kv: Store): Agent | undefined {
  const kept = kv.get<unknown>('agent')
  if (kept === undefined) return undefined
  const parsed = schema.safeParse(kept)
  if (!parsed.success) return Assert.fail('A stored lead agent does not parse.', parsed.error.issues)
  return parsed.data as Agent
}

export function made(kv: Store, agent: Agent) {
  Assert.assert(agent.cursor === 0 && !agent.briefed, 'A new agent starts unbriefed at the first event.', { agent })
  kv.put('agent', agent)
  return agent
}

export function patch(kv: Store, id: string, change: Change): Agent | undefined {
  const now = read(kv)
  if (!now || now.id !== id) return undefined
  const next = { ...now, ...change }
  Assert.assert(next.id === id, 'A patch keeps its agent.', { id, next: next.id })
  kv.put('agent', next)
  return next
}

export function retire(kv: Store, id: string) {
  if (read(kv)?.id !== id) return false
  kv.delete('agent')
  return true
}
