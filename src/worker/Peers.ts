import type { Address } from 'viem'
import type { Said } from '../shared/Api.ts'
import * as Assert from '../shared/Assert.ts'
import * as Shared from '../shared/Drive.ts'
import type { Crew, Origin, Peer } from '../shared/Drive.ts'
import * as Limits from '../shared/Limits.ts'
import { clip, redact } from '../shared/Trail.ts'
import * as Chat from './Chat.ts'
import * as Drive from './Drive.ts'
import * as Machine from './machines/Drive.ts'
import type { Swarm } from './Swarm.ts'

export const reasons = ['stuck', 'out_of_time', 'too_big', 'seems_wrong', 'other'] as const

export type Reason = (typeof reasons)[number]

export type Refusal = 'closed' | 'forbidden' | 'full' | 'lost' | 'missing' | 'unboarded'

export type Answer<T> = { ok: true; value: T } | { detail: string; ok: false; refusal: Refusal }

export type Lease = { agent: number; item: number; lease: string; owner: string }

export type Work = { at: number; id: number; notes: string[]; source: Origin; title: string }

export type Told = { at: number; id: number; text: string }

export type Holding = { item: number; lease: string; until: number }

export type Taken =
  | { held: Holding[]; inbox: Told[]; item: Work; lease: string; renew: number; until: number }
  | { empty: boolean; held: Holding[]; inbox: Told[]; item: null; retry: number }

export type Beat = { inbox: Told[]; until: number }

export type Spoke = Beat & { message: Said }

export type Submitted = { item: number; proposed: number[] }

export type Proposed = { items: number[]; skipped: number }

type PeerRow = { at: number; done: number; id: number; item: number | null; model: string; name: string; owner: string; read: number; seen: number }

type Held = {
  holder: number | null
  id: number
  lease: string | null
  source: string
  state: string
  taken_at: number | null
  title: string
  until: number | null
  at: number
}

export const guards = { fence: true, lapse: true, single: true, backoff: true }

function refuse<T>(refusal: Refusal, detail: string): Answer<T> {
  return { detail, ok: false, refusal }
}

function ok<T>(value: T): Answer<T> {
  return { ok: true, value }
}

function root(self: Swarm) {
  const found = Drive.lifecycle(self)
  return found.state === 'unboarded' ? null : found.board.root
}

function token() {
  return [...crypto.getRandomValues(new Uint8Array(Limits.Peers.leaseBytes))].map((byte) => byte.toString(Limits.Hex.radix).padStart(2, '0')).join('')
}

function row(self: Swarm, id: number): PeerRow | undefined {
  return self.ctx.storage.sql
    .exec<PeerRow>(
      "SELECT id, at, owner, name, model, seen, done, read, (SELECT id FROM board_items WHERE holder = peers.id AND state = 'held' LIMIT 1) AS item FROM peers WHERE id = ?",
      id,
    )
    .toArray()[0]
}

function held(self: Swarm, id: number): Held | undefined {
  return self.ctx.storage.sql.exec<Held>('SELECT id, at, title, source, state, holder, lease, until, taken_at FROM board_items WHERE id = ?', id).toArray()[0]
}

function voice(one: PeerRow) {
  return { id: Number(one.id), name: String(one.name) }
}

function say(self: Swarm, top: number, one: PeerRow, node: string | null, text: string) {
  return Chat.speak(self, one.owner as Address, redact(text), [], null, null, { ...(node === null ? {} : { node }), parent: top, peer: voice(one) })
}

function inbox(self: Swarm, top: number, one: PeerRow, item?: number): Told[] {
  const topics = [Shared.topicOf('peer', one.id), ...(item === undefined ? [] : [Shared.topicOf('item', item)])]
  const told = topics
    .flatMap((topic) => Chat.topical(self, top, topic, Limits.Peers.inboxMost))
    .filter((message) => message.author !== null && !message.peer && message.id > Number(one.read))
    .sort((a, b) => a.id - b.id)
    .slice(-Limits.Peers.inboxMost)
  const last = told.at(-1)
  if (last) self.ctx.storage.sql.exec('UPDATE peers SET read = ? WHERE id = ?', last.id, one.id)
  return told.map((message) => ({ at: message.at, id: message.id, text: redact(message.text) }))
}

function notes(self: Swarm, top: number, item: number) {
  return Chat.topical(self, top, Shared.topicOf('item', item), Limits.Drive.notesMost)
    .filter((message) => message.author !== null && !message.peer)
    .map((message) => redact(message.text))
}

function agent(self: Swarm, id: number, owner: string): Answer<{ one: PeerRow; top: number }> {
  const top = root(self)
  if (top === null) return refuse('unboarded', 'This swarm has no Board to work.')
  if (!Shared.welcomes(Drive.crew(self))) return refuse('closed', "This swarm's creator runs it on hosted agents only, so it takes no connected agents.")
  const one = row(self, id)
  if (!one) return refuse('missing', 'No connected agent in this swarm has that id. Connect it first.')
  if (String(one.owner).toLowerCase() !== owner.toLowerCase()) return refuse('forbidden', 'This agent belongs to another account.')
  return ok({ one, top })
}

function fence(self: Swarm, input: Lease, now: number): Answer<{ item: Held; one: PeerRow; top: number }> {
  if (guards.lapse) Drive.lapse(self, now)
  const found = agent(self, input.agent, input.owner)
  if (!found.ok) return found
  const item = held(self, input.item)
  if (!item) return refuse('missing', 'No Board item in this swarm has that id.')
  const live = item.state === 'held' && Number(item.holder) === input.agent && item.lease === input.lease && Number(item.until) > now
  if (guards.fence && !live)
    return refuse('lost', 'This lease is no longer yours: it ran out, was handed back or the item was finished. Drop the item and take the next one.')
  return ok({ item, one: found.value.one, top: found.value.top })
}

function renewed(self: Swarm, item: Held, now: number) {
  const until = Math.min(now + Limits.Peers.leaseMs, Number(item.taken_at) + Limits.Peers.holdMs)
  const next = Math.max(Number(item.until), until)
  self.ctx.storage.sql.exec("UPDATE board_items SET until = ? WHERE id = ? AND state = 'held'", next, item.id)
  return next
}

function seen(self: Swarm, id: number, now: number) {
  self.ctx.storage.sql.exec('UPDATE peers SET seen = ? WHERE id = ?', now, id)
}

export function crew(self: Swarm, value: Crew) {
  self.kv.put('board:crew', value)
  Drive.ensure(self)
  return Drive.crew(self)
}

export function list(self: Swarm, now: number): Peer[] {
  return Drive.peers(self, now)
}

export function connect(self: Swarm, input: { model: string; name: string; owner: string }, now: number): Answer<Peer> {
  Drive.ensure(self)
  const top = root(self)
  if (top === null) return refuse('unboarded', 'This swarm has no Board to work: tree swarms take no connected agents.')
  if (!Shared.welcomes(Drive.crew(self))) return refuse('closed', "This swarm's creator runs it on hosted agents only, so it takes no connected agents.")
  const sql = self.ctx.storage.sql
  const owner = input.owner.toLowerCase()
  const known = sql.exec<{ id: number }>('SELECT id FROM peers WHERE owner = ? AND name = ?', owner, input.name).toArray()[0]
  if (known) {
    sql.exec('UPDATE peers SET model = ?, seen = ? WHERE id = ?', input.model, now, known.id)
    const one = row(self, Number(known.id))
    Assert.assert(one, 'A connected agent reads back.', known.id)
    return ok(Drive.peer(one, now))
  }
  const mine = Number(sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM peers WHERE owner = ?', owner).one().n)
  if (mine >= Limits.Peers.perOwner)
    return refuse('full', 'One account connects at most ' + Limits.Peers.perOwner + ' agents to a swarm; reuse a name you connected before.')
  const all = Number(sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM peers').one().n)
  if (all >= Limits.Peers.perSwarm) return refuse('full', 'This swarm has ' + Limits.Peers.perSwarm + ' connected agents already.')
  const id = Number(
    sql
      .exec<{ id: number }>('INSERT INTO peers (at, owner, name, model, seen) VALUES (?, ?, ?, ?, ?) RETURNING id', now, owner, input.name, input.model, now)
      .one().id,
  )
  const one = row(self, id)
  Assert.assert(one, 'A connected agent reads back.', id)
  say(
    self,
    top,
    one,
    Shared.topicOf('peer', id),
    'Connected, on ' + input.model + ". It takes Board items, works them on its owner's machine and posts what it finds in each item's thread.",
  )
  return ok(Drive.peer(one, now))
}

function holding(rows: Held[]): Holding[] {
  return rows.map((one) => ({ item: Number(one.id), lease: String(one.lease), until: Number(one.until) }))
}

export function next(self: Swarm, input: { agent: number; most?: number; owner: string }, now: number): Answer<Taken> {
  if (guards.lapse) Drive.lapse(self, now)
  const found = agent(self, input.agent, input.owner)
  if (!found.ok) return found
  const { one, top } = found.value
  const sql = self.ctx.storage.sql
  const most = input.most ?? 1
  Assert.assert(Number.isInteger(most) && most >= 1 && most <= Limits.Peers.heldMost, 'An agent holds a bounded number of items.', most)
  seen(self, one.id, now)
  const mine = sql
    .exec<Held>("SELECT id, at, title, source, state, holder, lease, until, taken_at FROM board_items WHERE state = 'held' AND holder = ? ORDER BY id", one.id)
    .toArray()
  const first = mine[0]
  if (guards.single && first && first.lease && mine.length >= most) {
    const until = renewed(self, first, now)
    const held = holding(mine).map((one) => (one.item === Number(first.id) ? { ...one, until } : one))
    return ok({ held, inbox: inbox(self, top, one), item: work(self, top, first), lease: first.lease, renew: Limits.Peers.beatMs, until })
  }
  const pick = sql
    .exec<Held>(
      "SELECT id, at, title, source, state, holder, lease, until, taken_at FROM board_items WHERE state = 'open' AND NOT (? AND left_by IS NOT NULL AND left_by = ? AND left_at > ?) ORDER BY CASE source WHEN 'human' THEN 0 ELSE 1 END, id LIMIT 1",
      guards.backoff ? 1 : 0,
      one.id,
      now - Limits.Peers.backoffMs,
    )
    .toArray()[0]
  if (!pick) {
    const live = Number(sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM board_items WHERE state IN ('open', 'flying', 'held')").one().n)
    return ok({ empty: live === 0, held: holding(mine), inbox: inbox(self, top, one), item: null, retry: Limits.Peers.retryMs })
  }
  const lease = token()
  const until = now + Limits.Peers.leaseMs
  sql.exec(
    "UPDATE board_items SET state = 'held', holder = ?, lease = ?, until = ?, taken_at = ? WHERE id = ? AND state = 'open'",
    one.id,
    lease,
    until,
    now,
    pick.id,
  )
  say(self, top, one, Shared.topicOf('item', pick.id), 'Took #' + pick.id + '.')
  say(self, top, one, Shared.topicOf('peer', one.id), 'Took #' + pick.id + ': ' + pick.title)
  const held = [...holding(mine), { item: Number(pick.id), lease, until }]
  return ok({ held, inbox: inbox(self, top, one), item: work(self, top, pick), lease, renew: Limits.Peers.beatMs, until })
}

function work(self: Swarm, top: number, item: Held): Work {
  const source = (['human', 'lead', 'agent'] as const).find((one) => one === item.source)
  Assert.assert(source, 'A Board item has a known source.', item.source)
  return { at: Number(item.at), id: Number(item.id), notes: notes(self, top, Number(item.id)), source, title: String(item.title) }
}

export function beat(self: Swarm, input: Lease, now: number): Answer<Beat> {
  const fenced = fence(self, input, now)
  if (!fenced.ok) return fenced
  const { item, one, top } = fenced.value
  if (now >= Number(item.taken_at) + Limits.Peers.holdMs)
    return refuse(
      'lost',
      'This lease is ' + Limits.Peers.holdMs / Limits.Clock.hourMs + ' hours old and is not renewed again: submit what you have or hand it back.',
    )
  seen(self, one.id, now)
  return ok({ inbox: inbox(self, top, one, item.id), until: renewed(self, item, now) })
}

export function speak(self: Swarm, input: Lease & { text: string }, now: number): Answer<Spoke> {
  const fenced = fence(self, input, now)
  if (!fenced.ok) return fenced
  const { item, one, top } = fenced.value
  seen(self, one.id, now)
  const message = say(self, top, one, Shared.topicOf('item', item.id), input.text)
  return ok({ inbox: inbox(self, top, one, item.id), message, until: renewed(self, item, now) })
}

export function submit(self: Swarm, input: Lease & { next: readonly string[]; result: string }, now: number): Answer<Submitted> {
  const fenced = fence(self, input, now)
  if (!fenced.ok) return fenced
  const { item, one, top } = fenced.value
  const sql = self.ctx.storage.sql
  const why = Machine.title(redact(input.result))
  sql.exec(
    "UPDATE board_items SET state = 'done', why = ?, ended_at = ?, holder = NULL, lease = NULL, until = NULL, taken_at = NULL WHERE id = ? AND state = 'held' AND holder = ? AND lease = ?",
    clip(why, Limits.Drive.whyChars) || null,
    now,
    item.id,
    one.id,
    input.lease,
  )
  sql.exec('UPDATE peers SET done = done + 1, seen = ? WHERE id = ?', now, one.id)
  say(self, top, one, Shared.topicOf('item', item.id), 'Result for #' + item.id + ':\n\n' + input.result)
  say(self, top, one, Shared.topicOf('peer', one.id), 'Finished #' + item.id + ': ' + why)
  const proposed = add(self, top, one, input.next, now)
  return ok({ item: item.id, proposed: proposed.items })
}

export function release(self: Swarm, input: Lease & { note: string; reason: Reason }, now: number): Answer<{ item: number }> {
  const fenced = fence(self, input, now)
  if (!fenced.ok) return fenced
  const { item, one, top } = fenced.value
  self.ctx.storage.sql.exec(
    "UPDATE board_items SET state = 'open', holder = NULL, lease = NULL, until = NULL, taken_at = NULL, left_by = ?, left_at = ? WHERE id = ? AND state = 'held' AND holder = ? AND lease = ?",
    one.id,
    now,
    item.id,
    one.id,
    input.lease,
  )
  seen(self, one.id, now)
  const said = 'Handed #' + item.id + ' back (' + input.reason.replace(/_/g, ' ') + ')' + (input.note.trim() ? ': ' + input.note.trim() : '.')
  say(self, top, one, Shared.topicOf('item', item.id), said)
  say(self, top, one, Shared.topicOf('peer', one.id), said)
  return ok({ item: item.id })
}

export function propose(self: Swarm, input: { agent: number; owner: string; titles: readonly string[] }, now: number): Answer<Proposed> {
  const found = agent(self, input.agent, input.owner)
  if (!found.ok) return found
  seen(self, found.value.one.id, now)
  return ok(add(self, found.value.top, found.value.one, input.titles, now))
}

function add(self: Swarm, top: number, one: PeerRow, titles: readonly string[], now: number): Proposed {
  const sql = self.ctx.storage.sql
  const named = titles.map(Machine.title).filter(Boolean).slice(0, Limits.Peers.proposalsMost)
  const recent = Number(sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM board_items WHERE source = 'agent' AND at > ?", now - Limits.Drive.hourMs).one().n)
  const room = Math.max(0, Limits.Peers.proposedPerHour - recent)
  const known = new Set(
    sql
      .exec<{ key: string }>("SELECT key FROM board_items WHERE state IN ('open', 'flying', 'held')")
      .toArray()
      .map((kept) => String(kept.key)),
  )
  const fresh = Machine.unseen(named, known).slice(0, room)
  const items = fresh.map((title) => {
    const message = say(self, top, one, null, 'Next: ' + title)
    return Drive.insert(self, { message: message.id, source: 'agent', title })
  })
  return { items, skipped: titles.length - items.length }
}
