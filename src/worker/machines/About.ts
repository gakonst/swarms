import { z } from 'zod'
import * as Assert from '../../shared/Assert.ts'
import * as Limits from '../../shared/Limits.ts'

export const version = 1

export type About =
  | { at: 'idle'; since: number; tries: number }
  | { ask: string; at: 'asking'; since: number; tries: number }
  | { ask: string; at: 'owed'; owed: string; text: string | null; tries: number }
  | { at: 'done'; text: string | null }

export type Event =
  | { now: number; type: 'ask' }
  | { now: number; type: 'lost' }
  | { now: number; type: 'failed' }
  | { owed: string | null; text: string | null; type: 'answered' }
  | { now: number; type: 'charged' }

export type Kv = { delete(key: string): unknown; get<T>(key: string): T | undefined; put(key: string, value: unknown): void }

export const limits = { retryMs: Limits.About.retryMs, tries: Limits.About.tries }

export const key = 'aboutLife'

const record = z.discriminatedUnion('at', [
  z.object({ at: z.literal('idle'), since: z.number(), tries: z.number().int(), v: z.literal(version) }).loose(),
  z.object({ ask: z.string(), at: z.literal('asking'), since: z.number(), tries: z.number().int(), v: z.literal(version) }).loose(),
  z.object({ ask: z.string(), at: z.literal('owed'), owed: z.string(), text: z.string().nullable(), tries: z.number().int(), v: z.literal(version) }).loose(),
  z.object({ at: z.literal('done'), text: z.string().nullable(), v: z.literal(version) }).loose(),
])

export function charge(tries: number) {
  return 'about:' + tries
}

function spent(tries: number) {
  return tries >= limits.tries
}

export function step(about: About, event: Event): About | null {
  const next = advance(about, event)
  Assert.assert(next === null || next.at === 'done' || next.tries <= limits.tries, 'An about is asked at most Limits.About.tries times.', next)
  Assert.assert(next?.at !== 'asking' || next.tries >= 1, 'An asking about counts its try.', next)
  Assert.assert(
    next?.at !== 'owed' || ((about.at === 'asking' || about.at === 'owed') && next.ask === about.ask),
    'An owed about keeps the ask it is charged under.',
    { from: about, to: next },
  )
  return next
}

function settled(text: string | null, tries: number, since: number): About {
  if (text !== null) return { at: 'done', text }
  if (spent(tries)) return { at: 'done', text: null }
  return { at: 'idle', since, tries }
}

function advance(about: About, event: Event): About | null {
  switch (event.type) {
    case 'ask':
      if (about.at !== 'idle' || event.now - about.since < limits.retryMs || spent(about.tries)) return null
      return { ask: charge(about.tries + 1), at: 'asking', since: event.now, tries: about.tries + 1 }
    case 'lost':
      return about.at === 'asking' && event.now - about.since >= limits.retryMs ? settled(null, about.tries, about.since) : null
    case 'failed':
      return about.at === 'asking' ? { at: 'idle', since: about.since, tries: about.tries - 1 } : null
    case 'answered':
      if (about.at !== 'asking') return null
      if (event.owed !== null) return { ask: about.ask, at: 'owed', owed: event.owed, text: event.text, tries: about.tries }
      return settled(event.text, about.tries, about.since)
    case 'charged':
      return about.at === 'owed' ? settled(about.text, about.tries, event.now) : null
  }
}

export function read(kv: Kv): About {
  const raw = kv.get<unknown>(key)
  const text = kv.get<string>('about')
  if (raw === undefined) {
    const owed = kv.get<string>('aboutOwed')
    if (owed) return { ask: 'about', at: 'owed', owed, text: text ?? null, tries: 1 }
    if (text !== undefined) return { at: 'done', text }
    return { at: 'idle', since: kv.get<number>('aboutTried') ?? 0, tries: 0 }
  }
  const parsed = record.safeParse(raw)
  if (!parsed.success) return Assert.fail('A stored about does not parse.', parsed.error.issues)
  const found = parsed.data as About
  if (text !== undefined && (found.at === 'idle' || found.at === 'asking')) return { at: 'done', text }
  return found
}

export function write(kv: Kv, about: About) {
  kv.put(key, { ...about, v: version })
  if (about.at === 'asking') kv.put('aboutTried', about.since)
  if ((about.at === 'done' || about.at === 'owed') && about.text !== null) kv.put('about', about.text)
  if (about.at !== 'owed') kv.delete('aboutOwed')
}
