import { z } from 'zod'
import { assert, fail, never } from '../../shared/Assert.ts'

export const version = 1

export type Life = { at: 'live' } | { at: 'archiving'; since: number } | { at: 'archived'; since: number }

export type Kv = { delete(key: string): unknown; get<T>(key: string): T | undefined; put(key: string, value: unknown): void }

const marker = z.looseObject({ at: z.literal('archiving'), v: z.number().int() })

export function read(kv: Kv): Life {
  const since = kv.get<number>('archivedAt')
  const raw = kv.get<unknown>('archiving')
  if (!since) {
    assert(raw === undefined, 'only an archived swarm carries an archiving marker', raw)
    return { at: 'live' }
  }
  if (raw === undefined) return { at: 'archived', since }
  const parsed = marker.safeParse(raw)
  assert(parsed.success, 'an archiving marker is readable', raw)
  return { at: 'archiving', since }
}

export function begin(kv: Kv, life: Life, at: number): Life {
  switch (life.at) {
    case 'live':
      assert(Number.isFinite(at) && at > 0, 'an archive is stamped with a time', at)
      kv.put('archivedAt', at)
      kv.put('archiving', { at: 'archiving', v: version })
      return { at: 'archiving', since: at }
    case 'archiving':
    case 'archived':
      return life
    default:
      return never(life, 'swarm life')
  }
}

export function end(kv: Kv, life: Life): Life & { at: 'archived' } {
  switch (life.at) {
    case 'live':
      return fail('only a swarm that began archiving ends it', life)
    case 'archiving':
      kv.delete('archiving')
      return { at: 'archived', since: life.since }
    case 'archived':
      return life
    default:
      return never(life, 'swarm life')
  }
}
