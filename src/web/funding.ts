import { assert } from '../shared/Assert.ts'

export type Funding = { at: 'idle' } | { at: 'adding' } | { at: 'added' } | { at: 'failed'; error: string }

export type Event = { type: 'start' } | { type: 'received' } | { type: 'closed' } | { error: string; type: 'failed' } | { type: 'reset' }

export const idle: Funding = { at: 'idle' }

export function next(now: Funding, event: Event): Funding | null {
  if (event.type === 'start') return now.at === 'adding' ? null : { at: 'adding' }
  if (event.type === 'reset') return now.at === 'adding' ? null : idle
  if (now.at !== 'adding') return null
  if (event.type === 'received') return { at: 'added' }
  if (event.type === 'closed') return idle
  return { at: 'failed', error: event.error }
}

export async function add(read: () => Funding, write: (next: Funding) => void, open: () => Promise<unknown>): Promise<Funding | undefined> {
  const started = next(read(), { type: 'start' })
  if (!started) return undefined
  write(started)
  let event: Event
  try {
    event = (await open()) === 'received' ? { type: 'received' } : { type: 'closed' }
  } catch (reason) {
    event = { error: reason instanceof Error ? reason.message : String(reason), type: 'failed' }
  }
  const settled = next(read(), event)
  assert(settled !== null, 'one add funds at a time', { at: read().at, event: event.type })
  write(settled)
  return settled
}
