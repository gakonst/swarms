import { plans as named, type Plan, type Said } from '../shared/Api.ts'
import * as Assert from '../shared/Assert.ts'
import * as Shared from '../shared/Drive.ts'
import type { Board, Crew, Halt, Item, ItemState, Origin, Peer } from '../shared/Drive.ts'
import { redact } from '../shared/Trail.ts'
import * as Chat from './Chat.ts'
import * as Runtime from './Runtime.ts'
import * as Key from './machines/Key.ts'
import * as Machine from './machines/Drive.ts'
import type * as Store from './Store.ts'
import type { Swarm } from './Swarm.ts'
import * as Limits from '../shared/Limits.ts'

export const schema = [
  'CREATE TABLE IF NOT EXISTS board_items (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, key TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL, state TEXT NOT NULL, message INTEGER, turn INTEGER, why TEXT, attempts INTEGER NOT NULL DEFAULT 0, ended_at INTEGER, holder INTEGER, lease TEXT, until INTEGER, taken_at INTEGER, left_by INTEGER, left_at INTEGER)',
  'CREATE TABLE IF NOT EXISTS peers (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL, model TEXT NOT NULL, seen INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0)',
]

export const columns = [
  ['board_items', 'holder', 'ALTER TABLE board_items ADD COLUMN holder INTEGER'],
  ['board_items', 'lease', 'ALTER TABLE board_items ADD COLUMN lease TEXT'],
  ['board_items', 'until', 'ALTER TABLE board_items ADD COLUMN until INTEGER'],
  ['board_items', 'taken_at', 'ALTER TABLE board_items ADD COLUMN taken_at INTEGER'],
  ['board_items', 'left_by', 'ALTER TABLE board_items ADD COLUMN left_by INTEGER'],
  ['board_items', 'left_at', 'ALTER TABLE board_items ADD COLUMN left_at INTEGER'],
] as const

export const indexes = [
  'CREATE INDEX IF NOT EXISTS board_items_state ON board_items (state, id)',
  'CREATE INDEX IF NOT EXISTS board_items_key ON board_items (key)',
  "CREATE UNIQUE INDEX IF NOT EXISTS chat_board ON chat (node) WHERE node = 'board' AND parent IS NULL",
  'CREATE INDEX IF NOT EXISTS board_items_holder ON board_items (holder) WHERE holder IS NOT NULL',
  'CREATE UNIQUE INDEX IF NOT EXISTS peers_named ON peers (owner, name)',
]

export const opening =
  'Board: the goal, the plan and the backlog. The lead posts the next items here and works them without waiting for anyone. Send a message to the AI to add an item or steer: your items go first.'

export type Order = { halt: Halt } | { items: Item[]; text: string }

const selected =
  'SELECT id, at, title, source, state, message, turn, why, attempts, holder, until, (SELECT name FROM peers WHERE peers.id = board_items.holder) AS holder_name, (SELECT author FROM chat WHERE chat.id = board_items.message) AS by_author FROM board_items'

type Row = {
  at: number
  attempts: number
  by_author: string | null
  holder: number | null
  holder_name: string | null
  id: number
  message: number | null
  source: string
  state: string
  title: string
  turn: number | null
  until: number | null
  why: string | null
}

const origins: readonly Origin[] = ['human', 'lead', 'agent']

function item(row: Row): Item & { attempts: number } {
  const state = Shared.itemStates.find((known) => known === row.state)
  const source = origins.find((known) => known === row.source)
  Assert.assert(state && source, 'A Board item has a known state and source.', row)
  Assert.assert(row.turn === null || state === 'flying' || state === 'done' || state === 'dead', 'An open Board item has no turn.', row)
  Assert.assert((state === 'held') === (row.holder !== null && row.until !== null && row.holder_name !== null), Shared.heldOnce, row)
  return {
    at: Number(row.at),
    attempts: Number(row.attempts),
    ...(source === 'human' && row.by_author ? { by: String(row.by_author) } : {}),
    ...(state === 'held' && row.holder !== null && row.until !== null
      ? { holder: { agent: Number(row.holder), name: String(row.holder_name), until: Number(row.until) } }
      : {}),
    id: Number(row.id),
    message: row.message === null ? null : Number(row.message),
    source,
    state,
    title: String(row.title),
    turn: row.turn === null ? null : Number(row.turn),
    why: row.why === null ? null : String(row.why),
  }
}

function store(self: Swarm): Machine.Store {
  return { get: () => self.kv.get<unknown>('board'), put: (board) => self.kv.put('board', board) }
}

export function counts(self: Swarm): Record<ItemState, number> {
  const out: Record<ItemState, number> = { dead: 0, done: 0, flying: 0, held: 0, open: 0 }
  for (const row of self.ctx.storage.sql.exec<{ n: number; state: string }>('SELECT state, COUNT(*) AS n FROM board_items GROUP BY state')) {
    const state = Shared.itemStates.find((one) => one === row.state)
    if (state) out[state] = Number(row.n)
  }
  return out
}

function live(self: Swarm): Machine.Counts {
  const found = counts(self)
  return { flying: found.flying, open: found.open }
}

export function lifecycle(self: Swarm): Machine.Lifecycle {
  return Machine.read(store(self), live(self))
}

export function items(self: Swarm, limit: number = Limits.Drive.shownItems) {
  return self.ctx.storage.sql
    .exec<Row>(
      `${selected} ORDER BY CASE state WHEN 'flying' THEN 0 WHEN 'held' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, CASE WHEN state IN ('open', 'flying', 'held') AND source != 'human' THEN 1 ELSE 0 END, CASE WHEN state IN ('open', 'flying', 'held') THEN id ELSE -id END LIMIT ?`,
      limit,
    )
    .toArray()
    .map(item)
}

export function earlier(self: Swarm, before: number, limit: number = Limits.Drive.shownItems) {
  return where(self, "state IN ('done', 'dead') AND id < ? ORDER BY id DESC LIMIT ?", before, limit).map(({ attempts: _attempts, ...shown }) => shown)
}

export function replied(self: Swarm, root: number): Map<number, number> {
  const out = new Map<number, number>()
  for (const row of self.ctx.storage.sql.exec<{ n: number; node: string }>(
    "SELECT node, COUNT(*) AS n FROM chat WHERE parent = ? AND node LIKE 'item:%' GROUP BY node",
    root,
  )) {
    const found = Shared.topic(String(row.node))
    if (found?.kind === 'item') out.set(found.id, Number(row.n))
  }
  return out
}

function notes(self: Swarm, root: number, taken: readonly Item[]): Map<number, string[]> {
  const out = new Map<number, string[]>()
  for (const one of taken) {
    const said = Chat.topical(self, root, Shared.topicOf('item', one.id), Limits.Drive.notesMost)
    if (said.length)
      out.set(
        one.id,
        said.map((message) => 'a rider wrote: ' + redact(message.text)),
      )
  }
  return out
}

export function commented(self: Swarm, id: number): 'open' | 'flying' | 'held' | 'ended' | null {
  const found = lifecycle(self)
  if (found.state === 'unboarded') return null
  const one = where(self, 'id = ?', id)[0]
  if (!one) return null
  if (one.state === 'done' || one.state === 'dead') return 'ended'
  const lifted = found.board.halt !== null && Machine.wakes(found.board.halt, 'note')
  if (lifted) {
    const now = live(self)
    Machine.write(store(self), now, { ...Machine.fields(found.board), halt: null, misses: 0 }, now, Machine.rev(found))
  }
  return one.state
}

export function where(self: Swarm, clause: string, ...values: SqlStorageValue[]) {
  return self.ctx.storage.sql
    .exec<Row>(`${selected} WHERE ${clause}`, ...values)
    .toArray()
    .map(item)
}

export function ensure(self: Swarm): Machine.Stored | undefined {
  const id = self.kv.get<string>('id')
  if (id && self.boardEnsured === id) return undefined
  if (self.kv.get<string>('form') === 'tree') return undefined
  const found = lifecycle(self)
  if (found.state !== 'unboarded') {
    if (id) self.boardEnsured = id
    return found.board
  }
  const existing = self.ctx.storage.sql
    .exec<{ id: number }>('SELECT id FROM chat WHERE node = ? AND parent IS NULL ORDER BY id LIMIT 1', Shared.node)
    .toArray()[0]
  const root = existing ? Number(existing.id) : Chat.speak(self, null, opening, [], null, null, { node: Shared.node }).id
  const now = live(self)
  const written = Machine.write(store(self), now, Machine.fresh(root), now, 0)
  if (id) self.boardEnsured = id
  return written
}

export function post(self: Swarm, text: string) {
  const found = lifecycle(self)
  if (found.state === 'unboarded') return null
  return Chat.speak(self, null, redact(text), [], null, null, { parent: found.board.root }).id
}

export function insert(self: Swarm, input: { message: number | null; source: Origin; title: string }) {
  return self.ctx.storage.sql
    .exec<{ id: number }>(
      "INSERT INTO board_items (at, key, title, source, state, message) VALUES (?, ?, ?, ?, 'open', ?) RETURNING id",
      Date.now(),
      Machine.key(input.title),
      input.title,
      input.source,
      input.message,
    )
    .one().id
}

export function human(self: Swarm, said: Said): number | undefined {
  if (!said.author || said.parent === undefined || said.node !== undefined) return undefined
  const found = lifecycle(self)
  if (found.state === 'unboarded' || said.parent !== found.board.root) return undefined
  const named = Machine.title(said.text)
  if (!named) return undefined
  const before = live(self)
  const taken =
    self.ctx.storage.sql.exec("SELECT 1 FROM board_items WHERE key = ? AND state IN ('open', 'flying') LIMIT 1", Machine.key(named)).toArray().length > 0
  if (Machine.guards.dedupe && taken) return undefined
  const id = insert(self, { message: said.id, source: 'human', title: named })
  const lifted = found.board.halt !== null && Machine.wakes(found.board.halt, 'note')
  Machine.write(store(self), before, { ...Machine.fields(found.board), ...(lifted ? { halt: null, misses: 0 } : {}) }, live(self), Machine.rev(found))
  return id
}

function made(self: Swarm) {
  return self.ctx.storage.sql
    .exec<{ at: number }>("SELECT at FROM board_items WHERE source = 'lead' AND at > ?", Date.now() - Limits.Drive.hourMs)
    .toArray()
    .map((row) => Number(row.at))
}

export function order(self: Swarm, input: { choice: Machine.Choice; n: number; now: number }): Order {
  if (!ensure(self)) return { items: [], text: '' }
  lapse(self, input.now)
  const found = lifecycle(self)
  if (found.state === 'unboarded') return { items: [], text: '' }
  if ('halt' in input.choice) return { halt: input.choice.halt }
  let fields = Machine.fields(found.board)
  const held = fields.halt
  if (held?.why === 'limited' && input.now < held.until && input.choice.source === 'plan' && !input.choice.rider) return { halt: held }
  if (fields.cap !== null && fields.turns >= fields.cap && fields.counted < input.n) return { halt: { cap: fields.cap, turns: fields.turns, why: 'capped' } }
  fields = { ...fields, halt: null, ...(held?.why === 'stuck' ? { misses: 0 } : {}) }
  const before = live(self)
  const sql = self.ctx.storage.sql
  if (!where(self, "state = 'flying' AND turn = ?", input.n).length) {
    sql.exec("UPDATE board_items SET state = 'open', turn = NULL WHERE state = 'flying' AND turn IS NOT NULL AND turn != ?", input.n)
    const ids = Machine.pick(where(self, "state IN ('open', 'flying')"))
    for (const id of ids) sql.exec("UPDATE board_items SET state = 'flying', turn = ? WHERE id = ? AND state = 'open'", input.n, id)
  }
  const taken = where(self, "state = 'flying' AND turn = ? ORDER BY CASE source WHEN 'human' THEN 0 ELSE 1 END, id", input.n)
  const room = Machine.room(made(self), input.now)
  const planning = !taken.length && (fields.planned === input.n || room > 0)
  const plan = input.choice.source === 'plan' ? input.choice.plan : null
  if (input.choice.source === 'credit' && input.choice.lost && fields.source === 'plan')
    post(
      self,
      `The creator's ${Shared.planName(input.choice.lost)} plan is signed out, so the swarm runs on its riders' credit now. Reconnect the plan on /me/ai to move it back.`,
    )
  Machine.write(
    store(self),
    before,
    {
      ...fields,
      counted: Math.max(fields.counted, input.n),
      plan,
      planned: planning ? input.n : fields.planned,
      source: input.choice.source,
      turns: fields.counted < input.n ? fields.turns + 1 : fields.turns,
    },
    live(self),
    Machine.rev(found),
  )
  if (taken.length) return { items: taken, text: Machine.dispatched(taken, notes(self, found.board.root, taken)) }
  if (!planning) return { items: [], text: '' }
  const results = where(self, "state = 'done' ORDER BY id DESC LIMIT ?", Limits.Drive.contextItems)
  const ends = where(self, "state = 'dead' ORDER BY id DESC LIMIT ?", Limits.Drive.contextItems)
  return { items: [], text: Machine.planning(Math.max(1, room), results, ends) }
}

export function ended(
  self: Swarm,
  input: {
    creator: string | null
    errors: readonly string[]
    message: string | null
    n: number
    now: number
    status: 'cancelled' | 'completed' | 'failed'
    text: string
  },
): Halt | null {
  const found = lifecycle(self)
  if (found.state === 'unboarded') return null
  if (found.board.settled >= input.n) return null
  const before = live(self)
  const sql = self.ctx.storage.sql
  const mine = where(self, "state = 'flying' AND turn = ? ORDER BY CASE source WHEN 'human' THEN 0 ELSE 1 END, id", input.n)
  let fields = { ...Machine.fields(found.board), settled: input.n }
  let halt: Halt | null = null
  if (input.status !== 'completed') {
    sql.exec("UPDATE board_items SET state = 'open', turn = NULL WHERE state = 'flying' AND turn = ?", input.n)
    const plan = fields.source === 'plan' ? fields.plan : null
    const cause = Machine.cause(input.message, input.errors)
    if (plan && Machine.limited(cause)) {
      fields = { ...fields, limits: fields.limits + 1 }
      halt = Machine.limit(cause ?? '', input.now, fields.limits, plan)
    } else if (plan && Machine.revoked(cause)) halt = { plan, why: 'revoked' }
  } else {
    let misses = fields.misses
    const said = Machine.outcomes(input.text)
    for (const one of mine) {
      const told = said.get(one.id)
      if (told?.done) {
        sql.exec("UPDATE board_items SET state = 'done', why = ?, ended_at = ? WHERE id = ?", told.why || null, input.now, one.id)
        misses = 0
        continue
      }
      misses += 1
      if (told || one.attempts + 1 >= Limits.Drive.attemptsMost)
        sql.exec(
          "UPDATE board_items SET state = 'dead', why = ?, attempts = attempts + 1, ended_at = ? WHERE id = ?",
          told?.why || 'No turn reported progress on it.',
          input.now,
          one.id,
        )
      else sql.exec("UPDATE board_items SET state = 'open', turn = NULL, attempts = attempts + 1 WHERE id = ?", one.id)
    }
    if (fields.planned === input.n && !mine.length) {
      const known = new Set(
        self.ctx.storage.sql
          .exec<{ key: string }>('SELECT key FROM board_items')
          .toArray()
          .map((row) => String(row.key)),
      )
      const fresh = Machine.unseen(Machine.proposals(input.text), known).slice(0, Machine.room(made(self), input.now))
      for (const one of fresh) insert(self, { message: post(self, 'Next: ' + one), source: 'lead', title: one })
      misses = fresh.length ? misses : misses + 1
    }
    fields = { ...fields, limits: 0, misses }
    if (Machine.met(input.text)) halt = { why: 'met' }
    else if (Machine.guards.stuck && misses >= Limits.Drive.stuckAfter) {
      const missed = where(self, "attempts > 0 OR state = 'dead' ORDER BY COALESCE(ended_at, at) DESC LIMIT ?", Limits.Drive.missesShown).reverse()
      halt = { misses, question: Machine.question(missed, input.creator), why: 'stuck' }
    }
  }
  Machine.write(store(self), before, fields, live(self), Machine.rev(found))
  return halt
}

export function planned(self: Swarm) {
  const found = lifecycle(self)
  return found.state !== 'unboarded' && found.board.source === 'plan'
}

export function refusal(input: { detail: string; now: number; plan: Plan; status: number }): Halt | null {
  if (input.status === Limits.Http.tooMany || Machine.limited(input.detail)) return Machine.limit(input.detail, input.now, 1, input.plan)
  const signedOut = input.status === Limits.Http.unauthorized || input.status === Limits.Http.forbidden || Machine.revoked(input.detail)
  return signedOut ? { plan: input.plan, why: 'revoked' } : null
}

export function refused(self: Swarm, input: { detail: string; now: number; status: number }): Halt | null {
  const found = lifecycle(self)
  if (found.state === 'unboarded' || found.board.source !== 'plan' || !found.board.plan) return null
  const plan = found.board.plan
  if (input.status === Limits.Http.tooMany || Machine.limited(input.detail)) {
    const fields = { ...Machine.fields(found.board), limits: found.board.limits + 1 }
    const now = live(self)
    Machine.write(store(self), now, fields, now, Machine.rev(found))
    return Machine.limit(input.detail, input.now, fields.limits, plan)
  }
  const signedOut = input.status === Limits.Http.unauthorized || input.status === Limits.Http.forbidden || Machine.revoked(input.detail)
  return signedOut ? { plan, why: 'revoked' } : null
}

export function unhalt(self: Swarm, unplan = false) {
  const found = lifecycle(self)
  if (found.state === 'unboarded') return
  if (found.board.halt === null && (!unplan || (found.board.source !== 'plan' && found.board.plan === null))) return
  const now = live(self)
  Machine.write(store(self), now, { ...Machine.fields(found.board), halt: null, ...(unplan ? { plan: null, source: null } : {}) }, now, Machine.rev(found))
}

export function halted(self: Swarm, halt: Halt) {
  const found = lifecycle(self)
  if (found.state === 'unboarded') return
  if (JSON.stringify(found.board.halt) === JSON.stringify(halt)) return
  const now = live(self)
  Machine.write(store(self), now, { ...Machine.fields(found.board), halt }, now, Machine.rev(found))
  post(self, Shared.reason(halt))
}

export function resume(self: Swarm, why: 'credit' | 'plan' | 'reset') {
  const found = lifecycle(self)
  if (found.state !== 'paused') return false
  const now = live(self)
  Machine.write(
    store(self),
    now,
    { ...Machine.fields(found.board), halt: null, ...(why === 'credit' ? { plan: null, source: 'credit' } : {}) },
    now,
    Machine.rev(found),
  )
  post(
    self,
    why === 'reset'
      ? "The plan's rate limit reset, so the swarm is back at work."
      : why === 'plan'
        ? 'The plan is connected again, so the swarm is back at work on it.'
        : "The swarm runs on its riders' credit now.",
  )
  return true
}

export function noted(self: Swarm, text: string) {
  if (self.kv.get<string>('board:noted') === text) return
  self.kv.put('board:noted', text)
  post(self, text)
}

export function command(text: string): number | null | undefined {
  const found = /^\s*\/cap\s+(\d+|off)\s*$/i.exec(text)
  if (!found?.[1]) return undefined
  if (found[1].toLowerCase() === 'off') return null
  const cap = Number(found[1])
  return cap <= Limits.Drive.capMost ? cap : undefined
}

export function capped(self: Swarm, cap: number | null) {
  const found = lifecycle(self)
  if (found.state === 'unboarded') return false
  const now = live(self)
  const lifted = found.board.halt?.why === 'capped' && (cap === null || cap > found.board.turns)
  Machine.write(store(self), now, { ...Machine.fields(found.board), cap, ...(lifted ? { halt: null } : {}) }, now, Machine.rev(found))
  post(self, cap === null ? 'The creator removed the turn cap.' : `The creator set a cap of ${cap} turns; the swarm has run ${found.board.turns}.`)
  return lifted
}

export function view(self: Swarm): Board | null {
  lapse(self, Date.now())
  const found = lifecycle(self)
  if (found.state === 'unboarded') return null
  const board = found.board
  const talk = replied(self, board.root)
  return {
    cap: board.cap,
    counts: counts(self),
    crew: crew(self),
    peers: peers(self, Date.now()),
    ...(found.state === 'paused' ? { halt: found.halt, state: found.state } : { halt: null, state: found.state }),
    items: items(self).map(({ attempts: _attempts, ...shown }) => (talk.has(shown.id) ? { ...shown, replies: talk.get(shown.id) ?? 0 } : shown)),
    plan: board.plan,
    root: board.root,
    source: board.source,
    turns: board.turns,
  }
}

type Kept = { at: number; signed: Plan[] }

export async function plans(self: Swarm, row: Pick<Store.Row, 'creator'>, fresh = false): Promise<Machine.Plans | undefined> {
  if (!row.creator) return undefined
  const kept = self.kv.get<Kept>('board:plans')
  if (!fresh && kept && Date.now() - kept.at < Limits.Drive.planReadMs) return { known: true, signed: new Set(kept.signed) }
  const own = await Runtime.ai(self.env, row.creator)
  if (!own.ok) return { known: false, signed: new Set() }
  const access = Key.access(own.value)
  const signed = named.filter((plan) => access.plans.get(plan)?.at === 'signed-in')
  self.kv.put('board:plans', { at: Date.now(), signed } satisfies Kept)
  return { known: true, signed: new Set(signed) }
}

export function crew(self: Swarm): Crew {
  const kept = self.kv.get<unknown>('board:crew') ?? self.kv.get<unknown>('crew')
  return typeof kept === 'string' ? (Shared.crews.find((one) => one === kept) ?? 'both') : 'both'
}

type PeerRow = { at: number; done: number; id: number; item: number | null; model: string; name: string; owner: string; seen: number }

export function peer(row: PeerRow, now: number): Peer {
  const item = row.item === null ? null : Number(row.item)
  const seen = Number(row.seen)
  return {
    at: Number(row.at),
    done: Number(row.done),
    id: Number(row.id),
    item,
    model: String(row.model),
    name: String(row.name),
    owner: String(row.owner),
    seen,
    state: item !== null ? 'working' : now - seen < Limits.Peers.awayMs ? 'idle' : 'away',
  }
}

export const peerColumns =
  "SELECT id, at, owner, name, model, seen, done, (SELECT id FROM board_items WHERE holder = peers.id AND state = 'held' LIMIT 1) AS item FROM peers"

export function peers(self: Swarm, now: number): Peer[] {
  return self.ctx.storage.sql
    .exec<PeerRow>(`${peerColumns} ORDER BY seen DESC LIMIT ?`, Limits.Peers.shownMost)
    .toArray()
    .map((row) => peer(row, now))
}

export function voice(self: Swarm, id: number) {
  const row = self.ctx.storage.sql.exec<{ name: string }>('SELECT name FROM peers WHERE id = ?', id).toArray()[0]
  return row ? { id, name: String(row.name) } : null
}

export function activePeers(self: Swarm, now: number): number {
  const found = lifecycle(self)
  if (found.state === 'unboarded') return 0
  return Number(
    self.ctx.storage.sql
      .exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM peers WHERE seen >= ? OR EXISTS (SELECT 1 FROM board_items WHERE holder = peers.id AND state = 'held' AND until > ?)",
        now - Limits.Peers.awayMs,
        now,
      )
      .one().n,
  )
}

export function soonestLease(self: Swarm): number | null {
  const found = lifecycle(self)
  if (found.state === 'unboarded') return null
  const row = self.ctx.storage.sql.exec<{ next: number | null }>("SELECT MIN(until) AS next FROM board_items WHERE state = 'held' AND until IS NOT NULL").one()
  return row.next === null ? null : Number(row.next)
}

export function peerProgress(self: Swarm) {
  const found = lifecycle(self)
  if (found.state === 'unboarded') return
  const fields = Machine.fields(found.board)
  if (fields.halt?.why === 'stuck' || fields.misses > 0) {
    const before = live(self)
    Machine.write(store(self), before, { ...fields, halt: fields.halt?.why === 'stuck' ? null : fields.halt, misses: 0 }, live(self), Machine.rev(found))
  }
}

export function lapse(self: Swarm, now: number) {
  const found = lifecycle(self)
  if (found.state === 'unboarded') return 0
  const gone = where(self, "state = 'held' AND until <= ?", now)
  for (const one of gone) {
    self.ctx.storage.sql.exec(
      "UPDATE board_items SET state = 'open', holder = NULL, lease = NULL, until = NULL, taken_at = NULL WHERE id = ? AND state = 'held' AND until <= ?",
      one.id,
      now,
    )
    const by = one.holder
    if (!by) continue
    const text = `${by.name}'s lease on #${one.id} ran out without a beat, so it is back on the Board.`
    Chat.speak(self, null, text, [], null, null, { node: Shared.topicOf('item', one.id), parent: found.board.root })
    Chat.speak(self, null, text, [], null, null, { node: Shared.topicOf('peer', by.agent), parent: found.board.root })
  }
  return gone.length
}
