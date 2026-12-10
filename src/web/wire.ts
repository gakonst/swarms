import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { Chatter, Detail, Listing, Lobby, Part, Pulse, Said, Summary } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import * as Api from './api.ts'
import { usePoll } from './hooks.ts'
import * as Link from './link.ts'
import * as Local from './local.ts'

export type Mode = 'listen' | 'room'

export type Cause = 'changed' | 'welcome'

export type Signal = Chatter | { type: 'open' | 'closed' } | { cause: Cause; parts: readonly Part[]; type: 'stir' }

export type State = Link.Link['at']

export const parts = ['artifacts', 'branches', 'code', 'detail', 'feed', 'hands', 'members', 'roster'] as const satisfies readonly Part[]

const unversioned = ['artifacts', 'branches', 'code', 'hands', 'roster'] as const satisfies readonly Part[]

type Wire = {
  applied: string | undefined
  held: Map<Part, Cause>
  id: string
  line: Api.Line
  linger: ReturnType<typeof setTimeout> | undefined
  link: Link.Link
  listeners: Set<(signal: Signal) => void>
  users: number
  welcomed: number
}

const wires = new Map<string, Wire>([])

const watchers = new Set<() => void>([])

function named(id: string, mode: Mode) {
  return `${mode}:${id}`
}

function notify() {
  for (const watcher of watchers) watcher()
}

function dispatch(wire: Wire, signal: Signal) {
  for (const listener of [...wire.listeners]) listener(signal)
}

function stir(wire: Wire, stirred: readonly Part[], cause: Cause) {
  if (document.visibilityState === 'hidden' || !wire.listeners.size) {
    for (const part of stirred) if (wire.held.get(part) !== 'welcome') wire.held.set(part, cause)
    return
  }
  dispatch(wire, { cause, parts: stirred, type: 'stir' })
}

function move(held: { link: Link.Link }, event: Link.Event) {
  const before = held.link.at
  held.link = Link.step(held.link, event)
  if (held.link.at !== before) notify()
}

function heard(wire: Wire, event: Chatter | { type: 'open' | 'closed' }) {
  if (event.type === 'open') move(wire, { type: 'opened' })
  if (event.type === 'closed') {
    Local.link(wire.id, false)
    move(wire, { type: 'closed' })
  }
  if (event.type === 'welcome') {
    wire.welcomed += 1
    move(wire, { type: 'welcome' })
    wire.applied = event.version
    Local.link(wire.id, true)
    if (Local.welcome(wire.id, event.version) === 'moved') {
      stir(wire, parts, 'welcome')
      const from = Local.cursor(wire.id)
      if (from !== undefined) void caught(wire.id, from)
    } else stir(wire, unversioned, 'welcome')
    return
  }
  if (event.type === 'pulse' || event.type === 'changed') {
    wire.applied = event.version
    Local.advance(wire.id, event.version, event.type === 'changed')
  }
  if (event.type === 'pulse') Local.patch<Detail>(wire.id, (detail) => pulsed(detail, event) ?? detail)
  if (event.type === 'delta') Local.delta(wire.id, event.delta)
  if (event.type === 'said') Local.said(wire.id, event.message)
  if (event.type === 'reacted') Local.touched<Said>(wire.id, event.id, (message) => ({ ...message, reactions: event.reactions }))
  if (event.type === 'replies') Local.touched<Said>(wire.id, event.id, (message) => ({ ...message, replies: event.replies }))
  if (!wire.listeners.size && (event.type === 'pulse' || event.type === 'said' || event.type === 'artifacts')) return stir(wire, parts, 'welcome')
  dispatch(wire, event)
  if (event.type === 'changed') stir(wire, event.parts, 'changed')
}

async function caught(id: string, from: number) {
  let after = from
  for (let page = 0; page < Limits.Wire.pagesMost; page++) {
    const got = await Api.deltas(id, after, Limits.Wire.pageMost).catch(() => undefined)
    if (!got) return Local.lost(id)
    for (const delta of got.deltas) Local.delta(id, delta)
    if (got.deltas.length < Limits.Wire.pageMost) return Local.caught(id, got.next)
    after = got.next
  }
  Local.lost(id)
}

function released() {
  if (document.visibilityState === 'hidden') return
  for (const wire of wires.values()) {
    if (!wire.held.size || !wire.listeners.size) continue
    const held = [...wire.held]
    wire.held.clear()
    for (const cause of ['welcome', 'changed'] as const) {
      const stirred = held.flatMap(([part, why]) => (why === cause ? [part] : []))
      if (stirred.length) dispatch(wire, { cause, parts: stirred, type: 'stir' })
    }
  }
}

let watching = false

function open(id: string, mode: Mode) {
  if (!watching) {
    watching = true
    document.addEventListener('visibilitychange', released)
  }
  const wire: Wire = {
    applied: undefined,
    held: new Map(),
    id,
    line: Api.chatter(id, mode === 'listen', (event) => heard(wire, event)),
    linger: undefined,
    link: Link.opening,
    listeners: new Set(),
    users: 0,
    welcomed: 0,
  }
  setTimeout(() => move(wire, { type: 'timeout' }), Limits.Wire.welcomeMs)
  wires.set(named(id, mode), wire)
  return wire
}

export function join(id: string, mode: Mode, listener: (signal: Signal) => void) {
  const name = named(id, mode)
  const wire = wires.get(name) ?? open(id, mode)
  clearTimeout(wire.linger)
  wire.users += 1
  wire.listeners.add(listener)
  if (wire.held.size) setTimeout(released, Limits.Timer.deferMs)
  return () => {
    wire.listeners.delete(listener)
    wire.users -= 1
    if (wire.users > 0) return
    wire.linger = setTimeout(() => {
      if (wire.users > 0) return
      wire.line.close()
      Local.link(id, false)
      wires.delete(name)
      notify()
    }, Limits.Wire.lingerMs)
  }
}

export function state(id: string, mode: Mode): State {
  return wires.get(named(id, mode))?.link.at ?? 'opening'
}

export function connected(id: string, mode: Mode = 'room') {
  const wire = wires.get(named(id, mode))
  return wire ? Link.connected(wire.link) : false
}

export function line(id: string) {
  return wires.get(named(id, 'room'))?.line
}

function watch(listener: () => void) {
  watchers.add(listener)
  return () => {
    watchers.delete(listener)
  }
}

export function useWire(id: string, mode: Mode, listener?: (signal: Signal) => void): State {
  const handler = useRef(listener)
  useEffect(() => {
    handler.current = listener
  })
  useEffect(() => join(id, mode, (signal) => handler.current?.(signal)), [id, mode])
  return useSyncExternalStore(
    watch,
    () => state(id, mode),
    () => 'opening' as const,
  )
}

type Hall = {
  close: () => void
  linger: ReturnType<typeof setTimeout> | undefined
  link: Link.Link
  listeners: Set<(event: Lobby) => void>
  missed: boolean
  users: number
}

let hall: Hall | undefined

function opened() {
  const made: Hall = {
    close: Api.lobby((event) => {
      if (event.type === 'closed' || event.type === 'welcome') move(made, { type: event.type })
      if (event.type !== 'welcome' && event.type !== 'swarm') return
      if (!made.listeners.size) made.missed = true
      for (const listener of [...made.listeners]) listener(event)
    }),
    linger: undefined,
    link: Link.opening,
    listeners: new Set(),
    missed: false,
    users: 0,
  }
  setTimeout(() => move(made, { type: 'timeout' }), Limits.Wire.welcomeMs)
  return made
}

export function enter(listener: (event: Lobby) => void) {
  const current = (hall ??= opened())
  clearTimeout(current.linger)
  current.users += 1
  current.listeners.add(listener)
  if (current.missed)
    setTimeout(() => {
      if (!current.missed || !current.listeners.size) return
      current.missed = false
      for (const each of [...current.listeners]) each({ type: 'welcome' })
    }, Limits.Timer.deferMs)
  return () => {
    current.listeners.delete(listener)
    current.users -= 1
    if (current.users > 0) return
    current.linger = setTimeout(() => {
      if (current.users > 0 || hall !== current) return
      current.close()
      hall = undefined
      notify()
    }, Limits.Wire.lingerMs)
  }
}

export function useLobby(listener: (event: Lobby) => void): State {
  const handler = useRef(listener)
  useEffect(() => {
    handler.current = listener
  })
  useEffect(() => enter((event) => handler.current(event)), [])
  return useSyncExternalStore(
    watch,
    () => hall?.link.at ?? 'opening',
    () => 'opening' as const,
  )
}

const listMs = Limits.WebWire.listMs

export function useSwarms() {
  const lobby = useLobby((event) => {
    if (event.type === 'welcome') reload()
    else set((data) => data && { ...data, swarms: [event.swarm, ...data.swarms.filter((swarm) => swarm.id !== event.swarm.id)] })
  })
  const [list, reload, set] = usePoll(() => Api.swarms(), lobby === 'down' ? listMs : null, 'swarms')
  return list
}

export function summed(detail: Detail): Summary {
  const {
    answer,
    archivedAt,
    creator,
    form,
    balance,
    contributors,
    cover,
    createdAt,
    goal,
    id,
    machines,
    nickname,
    pool,
    problem,
    remaining,
    setup,
    spent,
    status,
    title,
    updatedAt,
    why,
  } = detail
  return {
    answer,
    archivedAt,
    ...(creator !== undefined ? { creator } : {}),
    form,
    balance,
    contributors,
    cover,
    createdAt,
    goal,
    id,
    machines,
    nickname,
    pool,
    problem,
    remaining,
    setup,
    spent,
    status,
    title,
    updatedAt,
    why,
    ...(detail.ai !== undefined ? { ai: detail.ai } : {}),
    ...(detail.picture !== undefined ? { picture: detail.picture } : {}),
    ...(detail.waiting !== undefined ? { waiting: detail.waiting } : {}),
  }
}

const listed = ['archivedAt', 'balance', 'contributors', 'nickname', 'remaining', 'spent', 'status', 'title', 'updatedAt'] as const

export function listedWith(list: Listing, detail: Detail): Listing {
  const known = list.swarms.find((swarm) => swarm.id === detail.id)
  if (known && ((known.updatedAt > detail.updatedAt && Number(known.balance) >= Number(detail.balance)) || listed.every((key) => known[key] === detail[key])))
    return list
  const fresh = summed(detail)
  return { ...list, swarms: known ? list.swarms.map((swarm) => (swarm.id === detail.id ? { ...swarm, ...fresh } : swarm)) : [fresh, ...list.swarms] }
}

export function useListed(detail: Detail | undefined) {
  useEffect(() => {
    if (detail) Local.patch<Listing>('swarms', (list) => listedWith(list, detail))
  }, [detail])
}

export function pulsed(detail: Detail | undefined, pulse: Pulse): Detail | undefined {
  return detail && { ...detail, ...pulse.swarm, cause: pulse.cause, hands: pulse.hands, reason: pulse.reason, working: pulse.working }
}

export function stirred(signal: Signal, part: Part) {
  return signal.type === 'stir' && signal.parts.includes(part)
}
