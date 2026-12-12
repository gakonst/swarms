import { useSyncExternalStore } from 'react'
import type { Reaction, Said, Steer } from '../shared/Api.ts'
import { redact } from '../shared/Trail.ts'
import { offline } from './local.ts'
import { assert } from '../shared/Assert.ts'

type Base = { after: number; at: number; author: string; client: string; parent?: number; place: string; steer?: Steer; text: string; topic?: string }

export type Draft = Base & ({ state: 'sending' } | { state: 'queued' } | { error: string; state: 'failed' } | { message: Said; state: 'sent' })

export type State = Draft['state']

export type Event = { type: 'send' } | { type: 'queue' } | { error: string; type: 'fail' } | { message: Said; type: 'answer' }

export function step(draft: Draft, event: Event): Draft | null {
  const { after, at, author, client, parent, place, steer, text, topic } = draft
  const base: Base = {
    after,
    at,
    author,
    client,
    place,
    text,
    ...(parent !== undefined ? { parent } : {}),
    ...(steer ? { steer } : {}),
    ...(topic !== undefined ? { topic } : {}),
  }
  if (event.type === 'send') return draft.state === 'queued' || draft.state === 'failed' ? { ...base, state: 'sending' } : null
  if (event.type === 'queue') return draft.state === 'sending' ? { ...base, state: 'queued' } : null
  if (event.type === 'fail') return draft.state === 'sending' ? { ...base, error: event.error, state: 'failed' } : null
  return draft.state === 'sending' ? { ...base, message: event.message, state: 'sent' } : null
}

export type Shown = Said & { client?: string; error?: string; sending?: Exclude<State, 'sent'> }

export type Sender = (draft: Draft) => Promise<Said>

const drafts = new Map<string, Draft>([])
const listeners = new Map<string, Set<() => void>>([])
const lists = new Map<string, readonly Draft[]>([])
const senders = new Map<string, Sender>([])
const keys = new Map<string, string>([])
const none: readonly Draft[] = Object.freeze([])

function ping(place: string) {
  for (const listener of [...(listeners.get(place) ?? [])]) listener()
}

function set(draft: Draft) {
  drafts.set(draft.client, draft)
  ping(draft.place)
}

export function same(draft: Draft, message: Said) {
  if (draft.state === 'sent') return draft.message.id === message.id
  if (draft.state === 'failed') return false
  if (!message.author || message.author.toLowerCase() !== draft.author.toLowerCase()) return false
  if (draft.topic !== undefined ? message.node !== draft.topic : (message.parent ?? undefined) !== draft.parent) return false
  if (message.id <= draft.after) return false
  const text = draft.text.trim()
  return message.text === text || message.text === redact(text)
}

export function shown(place: string, messages: readonly Said[], list: readonly Draft[]): { confirmed: string[]; landed: string[]; shown: Shown[] } {
  for (const draft of list) if (draft.state === 'sent') keys.set(`${place}:${draft.message.id}`, draft.client)
  const provisional = new Map<number, string>()
  const landed: string[] = []
  const confirmed: string[] = []
  const extra: Shown[] = []
  list.forEach((draft, index) => {
    const found = messages.find((message) => {
      if (provisional.has(message.id) || !same(draft, message)) return false
      const owner = keys.get(`${place}:${message.id}`)
      return owner === undefined || owner === draft.client
    })
    if (found) {
      landed.push(draft.client)
      if (!keys.has(`${place}:${found.id}`) && list.some((other) => other !== draft && same(other, found))) {
        provisional.set(found.id, draft.client)
        return
      }
      keys.set(`${place}:${found.id}`, draft.client)
      confirmed.push(draft.client)
      return
    }
    if (draft.state === 'sent') {
      extra.push({ ...draft.message, client: draft.client })
      return
    }
    extra.push({
      artifact: null,
      at: draft.at,
      author: draft.author as `0x${string}`,
      client: draft.client,
      id: Number.MAX_SAFE_INTEGER - list.length + index,
      mentions: [],
      sending: draft.state,
      steer: draft.steer ?? null,
      text: draft.text.trim(),
      ...(draft.state === 'failed' ? { error: draft.error } : {}),
      ...(draft.parent !== undefined ? { parent: draft.parent } : {}),
      ...(draft.topic !== undefined ? { node: draft.topic } : {}),
    })
  })
  const kept: Shown[] = messages.map((message) => {
    const client = provisional.get(message.id) ?? keys.get(`${place}:${message.id}`)
    return client ? { ...message, client } : message
  })
  const real = extra.filter((each) => !each.sending).sort((a, b) => a.id - b.id)
  const waiting = extra.filter((each) => each.sending)
  const merged = real.length ? [...kept, ...real].sort((a, b) => a.id - b.id) : kept
  return { confirmed, landed, shown: waiting.length ? [...merged, ...waiting] : merged }
}

export function key(message: Shown) {
  return message.client ? `c${message.client}` : `m${message.id}`
}

export function define(kind: string, sender: Sender) {
  senders.set(kind, sender)
}

function kind(place: string) {
  return place.split(':')[0] ?? ''
}

function move(client: string, event: Event) {
  const draft = drafts.get(client)
  if (!draft) return
  const next = step(draft, event)
  if (next) set(next)
}

function run(draft: Draft) {
  assert(draft.state === 'sending', 'a draft is sent only while it is sending', draft.state)
  set(draft)
  const sender = senders.get(kind(draft.place))
  if (!sender) return move(draft.client, { error: 'Not sent.', type: 'fail' })
  sender(draft).then(
    (message) => move(draft.client, { message, type: 'answer' }),
    (error: unknown) => move(draft.client, offline(error) ? { type: 'queue' } : { error: error instanceof Error ? error.message : 'Not sent.', type: 'fail' }),
  )
}

function again(draft: Draft | undefined) {
  const next = draft && step(draft, { type: 'send' })
  if (next) run(next)
}

export function send(
  place: string,
  input: { after: number; author: string; parent?: number | undefined; steer?: Steer | undefined; text: string; topic?: string | undefined },
) {
  const draft: Draft = {
    after: input.after,
    at: Date.now(),
    author: input.author,
    client: crypto.randomUUID(),
    place,
    state: 'sending',
    text: input.text,
    ...(input.parent !== undefined ? { parent: input.parent } : {}),
    ...(input.steer ? { steer: input.steer } : {}),
    ...(input.topic !== undefined ? { topic: input.topic } : {}),
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) set({ ...draft, state: 'queued' } satisfies Draft)
  else run(draft)
  return draft.client
}

export function retry(client: string) {
  again(drafts.get(client))
}

export function resume() {
  for (const draft of [...drafts.values()]) if (draft.state === 'queued') again(draft)
}

export function forget(client: string) {
  const draft = drafts.get(client)
  if (!draft) return
  drafts.delete(client)
  ping(draft.place)
}

export function draft(client: string) {
  return drafts.get(client)
}

export function list(place: string) {
  const list = [...drafts.values()].filter((draft) => draft.place === place)
  const before = lists.get(place) ?? none
  if (before.length === list.length && before.every((each, index) => each === list[index])) return before
  lists.set(place, list)
  return list
}

export function subscribe(place: string, listener: () => void) {
  const set = listeners.get(place) ?? new Set()
  set.add(listener)
  listeners.set(place, set)
  return () => {
    set.delete(listener)
    if (!set.size) listeners.delete(place)
  }
}

export function useDrafts(place: string) {
  return useSyncExternalStore(
    (listener) => subscribe(place, listener),
    () => list(place),
    () => none,
  )
}

export function flip(list: readonly Reaction[] | undefined, emoji: string, me: string, on: boolean): Reaction[] {
  const mine = me.toLowerCase() as `0x${string}`
  const out = (list ?? []).map((each) => ({ emoji: each.emoji, who: each.who.filter((address) => each.emoji !== emoji || address.toLowerCase() !== mine) }))
  const found = out.find((each) => each.emoji === emoji)
  if (on && found) found.who.push(mine)
  else if (on) out.push({ emoji, who: [mine] })
  return out.filter((each) => each.who.length)
}

type Flight = { emoji: string; me: string; on: boolean; pending?: Promise<unknown> }

const flights = new Map<string, Flight>([])

export function held(swarm: string, message: number, list: readonly Reaction[] | undefined): Reaction[] {
  let out = [...(list ?? [])]
  for (const [name, flight] of flights) if (name.startsWith(`${swarm}:${message}:`)) out = flip(out, flight.emoji, flight.me, flight.on)
  return out
}

export function fly(swarm: string, message: number, emoji: string, me: string, on: boolean) {
  const name = `${swarm}:${message}:${emoji}`
  const previous = flights.get(name)?.pending
  const flight: Flight = { emoji, me, on }
  flights.set(name, flight)
  const land = () => {
    if (flights.get(name) === flight) flights.delete(name)
  }
  land.post = <T>(write: () => Promise<T>) => {
    const pending = previous ? previous.then(write, write) : write()
    flight.pending = pending
    return pending
  }
  return land
}

export function reset() {
  flights.clear()
  drafts.clear()
  lists.clear()
  keys.clear()
}

if (typeof addEventListener !== 'undefined') addEventListener('online', resume)
