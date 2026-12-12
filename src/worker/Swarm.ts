import { DurableObject } from 'cloudflare:workers'
import type { Address } from 'viem'
import type {
  Artifact,
  Chatter,
  Code,
  Currency,
  Entry,
  Failure,
  Hand,
  Kind,
  Live,
  Note,
  Part,
  PoolView,
  Said,
  Snapshot,
  Steer,
  Update,
  Working,
} from '../shared/Api.ts'
import { clip, redact } from '../shared/Trail.ts'
import * as Answer from '../shared/Answer.ts'
import * as Btw from '../shared/Btw.ts'
import * as Fleet from '../shared/Fleet.ts'
import * as Memo from '../shared/Memo.ts'
import * as Shelf from '../shared/Artifact.ts'
import * as Site from '../shared/Site.ts'
import * as Mention from '../shared/Mention.ts'
import * as Reaction from '../shared/Reaction.ts'
import type * as Texts from '../shared/Texts.ts'
import * as About from './About.ts'
import * as Artifacts from './Artifacts.ts'
import * as Chain from './Chain.ts'
import * as Drive from './Drive.ts'
import * as Peers from './Peers.ts'
import * as Runtime from './Runtime.ts'
import * as Hands from './Hands.ts'
import * as Nanoversion from './Nanoversion.ts'
import * as Archive from './machines/Archive.ts'
import * as Payment from './machines/Payment.ts'
import * as Phase from './Phase.ts'
import type { Cause, Pulsed, Why } from '../shared/Api.ts'
import * as Topics from '../shared/Drive.ts'
import type { Board, Item } from '../shared/Drive.ts'
import * as Search from './Search.ts'
import * as Sessions from './Sessions.ts'
import * as Lobby from './Lobby.ts'
import * as Store from './Store.ts'
import * as Words from './Words.ts'
import * as Relay from './Relay.ts'
import * as Clock from './Clock.ts'
import * as Follow from './Follow.ts'
import * as Repo from './Repo.ts'
import * as Branching from './Branching.ts'
import * as Chat from './Chat.ts'
import * as Pool from './Pool.ts'
import * as Turns from './Turns.ts'
import * as Workers from './Workers.ts'
import * as Work from './Work.ts'
import * as Run from './machines/Run.ts'
import * as Session from './machines/Session.ts'
import * as Leader from './machines/Lead.ts'
import * as Host from './Host.ts'
import * as Feed from './Feed.ts'
import * as Runs from './Runs.ts'
import * as Nodes from './Nodes.ts'
import * as Riding from './Riding.ts'
import * as Runner from './Runner.ts'
import type * as Triage from './Triage.ts'
import type * as Tree from '../shared/Tree.ts'
import * as Limits from '../shared/Limits.ts'
import * as Setup from '../shared/Setup.ts'
import * as Wallet from './Wallet.ts'
import * as Timing from './Timing.ts'

export type Contributed = {
  amount: string
  contributor: Address
  hash: string
  note: string | null
  noteId: string | null
  swarm: string
  token: Currency
  kind?: 'new' | 'noted' | undefined
}

export type View = {
  about: string | null
  board?: Board | null
  lenders?: `0x${string}`[]
  lenderPool?: PoolView
  cause: Cause | null
  code: Code | null
  failure: Failure | null
  feed: Entry[]
  hands: Hand[]
  reason: string | null
  why: Why | null
  stamp: Stamp
  steered: string[]
  ended: { endedAt: number; n: number }[]
  updates: Update[]
  working: Working | null
}

export type Stamp = { quiet: boolean; version: string }

export type Spoken = {
  answers?: boolean | undefined
  author: Address
  mentions: Address[]
  parent?: number | undefined
  steer: { amount: string; context?: string; note: string; noteId: string } | null
  swarm: string
  text: string
  topic?: string | undefined
}

type Seen = { title: string; turn: number; version: number }

export type Lead = Leader.Agent

export type Turning = Run.At<'working'>

const version = Limits.Swarm.version

const dead = [
  'turn',
  'started',
  'since',
  'paused',
  'why',
  'failures',
  'wanted',
  'checked',
  'n',
  'fresh',
  'unreachable',
  'url',
  'persona',
  'cursor',
  'shelved',
  'terms',
  'left',
  'expected',
  'poolKey',
  'poolAgent',
  'poolChannel',
  'poolSpent',
  'round',
  'resting',
  'stuck',
  'kicked',
  'rechecked',
  'retired',
  'retiring',
  'tallied',
  'workers',
  'refundAt',
  'refunded',
  'closing',
  'returning',
  'open',
  'source',
  'pledge',
  'swept',
]

const gone = ['owed:', 'sent:', 'seen:', 'closing:', 'available:']

const sourced = ['banked:', 'spent:', 'paid:', 'pending:', 'exhausted:', 'unopened:', 'owing:', 'channel:', 'mppx:']

function migrate(storage: DurableObjectStorage, from: number) {
  const kv = storage.kv
  const sql = storage.sql
  if (from < 1) {
    const n = Number(sql.exec<{ n: number | null }>('SELECT MAX(n) AS n FROM turns').one().n ?? kv.get<number>('n') ?? 0)
    if (kv.get<Phase.Run>('run') === undefined) kv.put('run', Phase.migrated(kv, n, Date.now()))
    const agent = kv.get<unknown>('agent')
    if (typeof agent === 'string')
      kv.put('agent', {
        briefed: !kv.get<boolean>('fresh'),
        cursor: kv.get<number>('cursor') ?? 0,
        id: agent,
        url: kv.get<string>('url') ?? '',
      } satisfies Lead)
    for (const key of dead) kv.delete(key)
    for (const prefix of gone) for (const [key] of [...kv.list({ prefix })]) kv.delete(key)
    for (const prefix of sourced)
      for (const [key] of [...kv.list({ prefix })]) {
        const id = key.slice(prefix.length)
        if (!id.startsWith('pool') && !id.startsWith('hand:')) kv.delete(key)
      }
    if (
      sql
        .exec<{ name: string }>('PRAGMA table_info(feed)')
        .toArray()
        .some((row) => row.name === 'round')
    )
      sql.exec('ALTER TABLE feed DROP COLUMN round')
  }
  if (from < 2) {
    kv.delete('sponsored')
    for (const [key] of [...kv.list({ prefix: 'delivered:' })]) kv.delete(key)
    const last = sql.exec<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM feed').one().seq
    if (last !== null) kv.put('unindexed', Number(last))
  }
  if (from < Limits.Swarm.instructedFormat && !kv.get<Lead>('agent')?.instructed) kv.delete('instructions')
  if (from < Limits.Swarm.settledFormat) kv.delete('settled')
  if (from < Limits.Swarm.progressedFormat) kv.delete('progressed')
  if (from < Limits.Swarm.workTablesFormat) for (const table of ['work_tasks', 'work_keys', 'work_steers']) sql.exec(`DROP TABLE IF EXISTS ${table}`)
  kv.put('v', version)
}

const schema = [
  'CREATE TABLE IF NOT EXISTS feed (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, detail TEXT)',
  "CREATE TABLE IF NOT EXISTS turns (n INTEGER PRIMARY KEY, turn TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, status TEXT NOT NULL, message TEXT, spent_before TEXT NOT NULL, spent TEXT NOT NULL DEFAULT '0')",
  'CREATE TABLE IF NOT EXISTS steered (note TEXT PRIMARY KEY, at INTEGER NOT NULL)',
  "CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, author TEXT, text TEXT NOT NULL, mentions TEXT NOT NULL DEFAULT '[]', steer TEXT)",
  "CREATE VIRTUAL TABLE IF NOT EXISTS feed_search USING fts5(body, content='', contentless_delete=1, tokenize='porter unicode61 remove_diacritics 2')",
  ...Runs.schema,
  ...Nodes.schema,
  ...Chat.schema,
  ...Drive.schema,
  ...Workers.schema,
]

const columns = [
  ['turns', 'commits', "ALTER TABLE turns ADD COLUMN commits TEXT NOT NULL DEFAULT '[]'"],
  ['turns', 'base', 'ALTER TABLE turns ADD COLUMN base TEXT'],
  ['turns', 'feed_from', 'ALTER TABLE turns ADD COLUMN feed_from INTEGER'],
  ['turns', 'feed_to', 'ALTER TABLE turns ADD COLUMN feed_to INTEGER'],
  ['feed', 'who', 'ALTER TABLE feed ADD COLUMN who TEXT'],
  ['feed', 'event', 'ALTER TABLE feed ADD COLUMN event INTEGER'],
  ['chat', 'artifact', 'ALTER TABLE chat ADD COLUMN artifact TEXT'],
  ['steered', 'weight', 'ALTER TABLE steered ADD COLUMN weight TEXT'],
  ...Chat.columns,
  ...Drive.columns,
] as const

const indexes = [
  "CREATE INDEX IF NOT EXISTS turns_committed ON turns (n) WHERE commits != '[]'",
  'CREATE INDEX IF NOT EXISTS turns_status_n ON turns (status, n DESC)',
  'CREATE INDEX IF NOT EXISTS feed_who ON feed (who)',
  'CREATE INDEX IF NOT EXISTS feed_who_seq ON feed (who, seq)',
  'CREATE INDEX IF NOT EXISTS feed_at ON feed (at)',
  `CREATE INDEX IF NOT EXISTS feed_machines ON feed (seq) WHERE ${Feed.machined}`,
  ...Runs.indexes,
  ...Chat.indexes,
  ...Drive.indexes,
]

const healMs = Limits.Swarm.healMs

const coverMs = Limits.Swarm.coverMs

const rowMs = Limits.Swarm.rowMs

const stillMs = Limits.Swarm.stillMs

export const guards = { listed: true, peerProgress: true }

export class Swarm extends DurableObject<Cloudflare.Env> {
  declare ctx: DurableObjectState<{}>
  declare env: Cloudflare.Env
  checked = 0
  born = Date.now()
  branched = 0
  reported: Runtime.Report | undefined
  memos = new Map<string, { at: number; epoch: number; marked: number; value: unknown }>()
  marked = 0
  boot = crypto.randomUUID().slice(0, Limits.Swarm.bootChars)
  touches = 0
  stamped = { at: 0, tuple: '' }
  kept: SyncKvStorage | undefined
  watchers = new Set<Relay.Watcher>()
  ring: Relay.Ring = { bytes: 0, frames: [] }
  window: { close: (at: number) => void; stop: AbortController } | undefined
  stream: Follow.Stream = Follow.streaming
  cues = new Map<Follow.Cue, number>()
  polled = new Map<Follow.Cue, number>()
  waiters = new Set<() => void>()
  pending: Pending = { at: 0, parts: new Set(), pulse: undefined, timer: undefined }
  flights: Pool.Flights = new Map()
  holders = new Map<string, { address: Address | undefined; at: number }>()
  beating: ReturnType<typeof setInterval> | undefined

  boarded: { board: Work.Board; scope: string } | undefined
  boardEnsured: string | undefined

  treeVersion = 0

  settling = new Set<string>()

  treeView: { value: Nodes.View; version: number } | undefined

  treeWatchers = new Set<WritableStreamDefaultWriter<Uint8Array>>()

  treeDoing = new Map<string, Tree.Doing>()

  runtime: Runner.Runtime | undefined

  listing: { agent: string; at: number; pending: boolean; value: Promise<Runtime.Result<{ agent: string | null; list: Runtime.Subagent[] }>> } | undefined

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env)
    const sql = ctx.storage.sql
    const tables = new Set(
      sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray()
        .map((row) => row.name),
    )
    if (tables.has('rounds') && !tables.has('turns')) sql.exec('ALTER TABLE rounds RENAME TO turns')
    if (tables.has('researchers')) {
      for (const row of sql.exec<{ id: string; snapshot: string }>('SELECT id, snapshot FROM researchers').toArray())
        sql.exec('UPDATE feed SET who = ? WHERE who = ?', (JSON.parse(row.snapshot) as { name?: string }).name ?? 'subagent', row.id)
      sql.exec('DROP TABLE researchers')
    }
    const counted = ctx.storage.kv.get<number>('round')
    if (counted !== undefined) {
      ctx.storage.kv.put('n', counted)
      ctx.storage.kv.delete('round')
      ctx.storage.kv.delete('workers')
    }
    for (const statement of schema) sql.exec(statement)
    for (const [table, column, statement] of columns)
      if (
        !ctx.storage.sql
          .exec<{ name: string }>(`PRAGMA table_info(${table})`)
          .toArray()
          .some((row) => row.name === column)
      )
        ctx.storage.sql.exec(statement)
    for (const statement of indexes) sql.exec(statement)
    const from = ctx.storage.kv.get<number>('v') ?? 0
    if (from < version) migrate(ctx.storage, from)
    if (from < Limits.Swarm.boardFormat && ctx.storage.kv.get<string>('id')) Drive.ensure(this)
    ctx.storage.kv.put('instance', this.boot)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  get board(): Work.Board {
    const id = this.ctx.storage.kv.get<string>('id')
    if (!id) throw new Error('The board opens once the swarm has its id.')
    const scope = `swarm:${id}`
    if (this.boarded?.scope !== scope)
      this.boarded = {
        board: Work.opening(scope, `swarm:${id}`, async () => {
          const board = await Host.open(this.ctx.storage, scope, `swarm:${id}`)
          await Work.reclaim(board)
          return board
        }),
        scope,
      }
    return this.boarded.board
  }

  get kv(): SyncKvStorage {
    return (this.kept ??= touched(this.ctx.storage.kv, () => this.touch()))
  }

  touch() {
    this.touches += 1
  }

  async pooled(swarm: string, rider: `0x${string}`, on: boolean) {
    this.kv.put('id', swarm)
    const changed = Pool.lend(this.kv, rider, on, Date.now())
    if (changed) {
      this.marked += 1
      this.changed('detail')
      Chat.announce(this, on ? Pool.joined(rider, Pool.count(this.kv)) : Pool.left(rider, Pool.count(this.kv)))
    }
    if (on) Pool.clearCreditRest(this.kv)
    if (on || changed) await this.wake('money')
    return { changed, lenders: Pool.lenders(this.kv).map((one) => one.rider) }
  }

  async riderSignedIn(swarm: string, rider: Address): Promise<boolean> {
    this.kv.put('id', swarm)
    const row = await this.found(swarm)
    if (!row || row.archived_at) return false
    const who = rider.toLowerCase() as Address
    const listed = Pool.riders(this.kv, row).some((one) => one.toLowerCase() === who)
    if (!listed) return false
    Pool.forgetRead(this.kv, who)
    await this.wake('money')
    return true
  }

  async acquireResource(swarm: string, input: { exclude?: string[] | undefined; harness: Setup.Harness }): Promise<Pool.Acquired | null> {
    this.kv.put('id', swarm)
    const now = Date.now()
    const row = await this.found(swarm)
    const harness = input.harness
    const plan = Setup.planOf(harness)
    const candidates = row ? await Pool.readyPlanRiders(this.kv, this.env, row, harness, now) : []
    let creditEligible = false
    if (row && (Setup.metered as readonly string[]).includes(harness)) {
      const recordedLeft = BigInt(row.balance) - BigInt(row.spent)
      const reserve = Store.reserveOf(row)
      if (recordedLeft >= reserve) {
        const wallet = await Wallet.credit(this.env, swarm).catch(() => undefined)
        if (wallet && wallet.ok && Number.isFinite(Number(wallet.value.left))) {
          const leftMicro = BigInt(Math.max(0, Math.round(Number(wallet.value.left) * Limits.Boundless.microScale)))
          creditEligible = leftMicro >= reserve
        } else {
          creditEligible = BigInt(row.pool_left) + BigInt(row.sponsor_left) >= reserve
        }
      }
    }
    const acquired = Pool.acquire(this.kv, this.flights, {
      candidates,
      creditEligible,
      exclude: input.exclude ? new Set(input.exclude) : undefined,
      now,
      plan,
    })
    if (acquired) {
      this.marked += 1
      this.changed('detail')
    }
    return acquired
  }

  async lenderRestUntil(swarm: string): Promise<number | null> {
    this.kv.put('id', swarm)
    return Pool.soonestRest(this.kv, Date.now())
  }

  async settleResource(swarm: string, leaseId: string, outcome: Pool.SettleOutcome): Promise<void> {
    this.kv.put('id', swarm)
    const settled = Pool.settle(this.kv, this.flights, leaseId, outcome)
    if (settled) {
      this.marked += 1
      this.changed('detail')
    }
  }

  async hosted(swarm: string, _on = false) {
    this.marked += 1
    this.kv.put('id', swarm)
    this.changed('detail')
    await this.wake('money')
  }

  stamp(): Stamp {
    const tuple = `${Store.epoch(this.kv.get<string>('id') ?? '')}.${this.marked}.${this.touches}`
    const now = Date.now()
    if (tuple !== this.stamped.tuple) this.stamped = { at: now, tuple }
    return { quiet: now - this.stamped.at >= stillMs, version: `${this.boot}.${tuple}` }
  }

  version(): Stamp {
    this.ctx.waitUntil(this.heal())
    return this.stamp()
  }

  async found(id: string) {
    return this.memo(
      `row:${id}`,
      id,
      () => Store.find(this.env, id),
      (row) => !!row,
    )
  }

  remember(row: Store.Row) {
    this.memos.set(`row:${row.id}`, { at: Date.now(), epoch: Store.epoch(row.id), marked: this.marked, value: structuredClone(row) })
  }

  async memo<T>(key: string, swarm: string, read: () => Promise<T>, keep: (value: T) => boolean = () => true): Promise<T> {
    const held = this.memos.get(key)
    if (held && held.epoch === Store.epoch(swarm) && held.marked === this.marked && Date.now() - held.at < rowMs) return structuredClone(held.value) as T
    const at = Date.now()
    const epoch = Store.epoch(swarm)
    const marked = this.marked
    const value = await read()
    if (keep(value)) this.memos.set(key, { at, epoch, marked, value: structuredClone(value) })
    else this.memos.delete(key)
    return value
  }

  async contributed(input: Contributed) {
    this.marked += 1
    this.kv.put('id', input.swarm)
    await this.wake('money')
    const handle = (await Store.account(this.env, input.contributor)).handle
    const told = Payment.once(this.kv, 'told:' + input.kind + ':' + input.hash.toLowerCase(), () => {
      if (input.kind === 'noted') {
        this.log(
          'funds',
          `${Words.short(input.contributor)} put their ${Words.trim(input.amount)} ${Chain.symbol(input.token)} behind a note`,
          [input.note, input.hash].filter(Boolean).join('\n'),
        )
        Chat.announce(this, `${Mention.at(handle)} backed "${input.note ?? ''}" with $${Words.trim(input.amount)}.`)
        return
      }
      this.log(
        'funds',
        `${Words.short(input.contributor)} sent ${Words.trim(input.amount)} ${Chain.symbol(input.token)}${input.note ? ' with a note' : ''}`,
        [input.note, input.hash].filter(Boolean).join('\n'),
      )
      Chat.announce(this, `${Mention.at(handle)} backed it with $${Words.trim(input.amount)}${input.note ? `: "${input.note}"` : ''}.`)
      this.cue('credit')
    })
    if (input.noteId) await this.steer(input.swarm, input.noteId)
    if (!told) return
    this.changed('detail', 'members')
    if (input.kind === 'noted' || !this.listened()) return
    const row = await this.found(input.swarm)
    if (row) this.beacon(row)
  }

  async counted(input: Contributed) {
    await this.contributed(input)
    await this.funded(input.swarm)
  }

  run(): Run.Stored {
    return Run.read(Run.kv(this.kv))
  }

  agent(): Lead | undefined {
    return Leader.read(this.kv)
  }

  turn() {
    const run = this.run()
    return run.state === 'working' ? run.turn : undefined
  }

  last() {
    return Number(this.ctx.storage.sql.exec<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM feed').one().seq ?? 0)
  }

  turned() {
    return Number(this.ctx.storage.sql.exec<{ n: number | null }>('SELECT MAX(n) AS n FROM turns').one().n ?? 0)
  }

  set(run: Phase.Run, expect: number) {
    return Run.write(Run.kv(this.kv), run, expect)
  }

  async move(row: Store.Row, run: Phase.Run, expect: number, fields: Store.Fields = {}) {
    const stored = this.set(run, expect)
    await this.moved(row, fields)
    return stored
  }

  async moved(row: Store.Row, fields: Store.Fields = {}) {
    for (const waiter of [...this.waiters]) waiter()
    await this.project(row, fields)
    this.beacon(row)
  }

  async project(row: Store.Row, fields: Store.Fields = {}) {
    const run = this.run()
    const stuck = Turns.stuck(this)
    const base = Phase.project(run, run.state === 'starting' || run.state === 'working' ? run.n : this.turned(), stuck)
    const workersActive = !row.archived_at && Workers.runningCount(this) > 0
    const peerActive = (guards.peerProgress && !row.archived_at && Drive.activePeers(this, Date.now()) > 0) || workersActive
    const projected = peerActive && (base.status !== 'running' || base.why === 'stuck') ? { status: 'running' as const, why: null } : base
    const waiting = peerActive ? null : Phase.waiting(run, stuck, stuck && Turns.sponsorless(Follow.recalled(this)?.message))
    const changed = (guards.listed && projected.status !== row.status) || projected.why !== (row.why ?? null) || waiting !== (row.waiting ?? null)
    if (changed || Object.keys(fields).length) {
      await Store.update(this.env, row.id, { ...(changed ? { ...projected, waiting } : {}), ...fields })
      row.status = projected.status
      row.why = projected.why
      row.waiting = waiting
      if (fields.answer !== undefined) row.answer = fields.answer
    }
    return changed
  }

  async waited(since: number, ms: number): Promise<{ update: Update | null; working: Working | null }> {
    const now = this.latest(since)
    if (now.update || !now.working || ms <= 0) return now
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.waiters.delete(done)
        resolve()
      }
      const timer = setTimeout(done, Math.min(ms, maxWaitMs))
      this.waiters.add(done)
    })
    return this.latest(since)
  }

  listened() {
    return this.ctx.getWebSockets().length > 0
  }

  changed(...parts: Part[]) {
    if (!this.listened()) return
    for (const part of parts) this.pending.parts.add(part)
    this.soon()
  }

  beacon(row: Store.Row) {
    const summary = Store.summary(row)
    const told = JSON.stringify(summary)
    if (!(row as Store.Row & { hidden?: number }).hidden && this.kv.get<string>('lobby') !== told) {
      this.kv.put('lobby', told)
      this.ctx.waitUntil(Lobby.tell(this.env, summary))
    }
    if (!this.listened()) return
    this.pending.pulse = row
    this.soon()
  }

  soon() {
    if (this.pending.timer !== undefined) return
    this.pending.timer = setTimeout(() => this.emit(), Math.max(0, this.pending.at + coalesceMs - Date.now()))
  }

  emit() {
    const { parts, pulse } = this.pending
    this.pending = { at: Date.now(), parts: new Set(), pulse: undefined, timer: undefined }
    const version = this.stamp().version
    if (pulse) Chat.broadcast(this, { ...this.pulsed(pulse), type: 'pulse', version })
    if (parts.size) Chat.broadcast(this, { parts: [...parts].sort(), type: 'changed', version })
  }

  pulsed(row: Store.Row): Pulsed {
    const why = this.why()
    return {
      cause: this.cause(),
      hands: this.kv.get<Hand[]>('hands') ?? [],
      reason: Store.reasoned(row, this.reason()),
      swarm: { ...Store.summary(row), why },
      why,
      working: this.working(),
    }
  }

  cause(): Cause | null {
    const paused = Phase.paused(this.run())
    if (paused) return Phase.cause(paused)
    if (!Turns.stuck(this)) return null
    const failure = Follow.recalled(this)
    return Phase.stalled(failure, Turns.sponsorless(failure?.message))
  }

  reason(): string | null {
    if ((guards.peerProgress && Drive.activePeers(this, Date.now()) > 0) || Workers.runningCount(this) > 0) return null
    const paused = Phase.paused(this.run())
    if (paused) return Phase.reason(paused)
    if (!Turns.stuck(this)) return null
    const failure = Follow.recalled(this)
    return Phase.stuck(failure, Turns.sponsorless(failure?.message))
  }

  rostered() {}

  async revive() {
    const run = this.run()
    if (run.state === 'paused' && !Phase.driven(run.pause) && Phase.stale(run.pause.why)) await this.wake('money')
  }

  async wake(reason: Phase.Reason) {
    if (reason === 'money') Pool.clearCreditRest(this.kv)
    if (reason === 'note') {
      Pool.unrest(this.kv)
      this.kv.put('failure', null)
      const sessions = Session.kv(this.kv)
      const session = Session.read(sessions)
      if (session.kind === 'Spent' && session.paused) Session.write(sessions, Session.step(session, { type: 'resumed' }), Session.rev(session))
    }
    const run = this.run()
    if (run.state === 'paused') {
      const drive = Phase.driven(run.pause)
      if (reason === 'note' && drive && (drive.why === 'limited' || drive.why === 'stuck')) {
        Drive.unhalt(this)
        this.set({ from: run.pause, since: null, state: 'waiting', until: Date.now() }, Run.rev(run))
      } else {
        if (!Phase.wakes(run.pause, reason)) return
        this.set({ from: run.pause, since: null, state: 'waiting', until: Date.now() }, Run.rev(run))
      }
    }
    if (run.state === 'paused' || run.state === 'waiting' || run.state === 'new') await this.ctx.storage.setAlarm(Date.now())
  }

  async funded(swarm: string) {
    this.marked += 1
    this.kv.put('id', swarm)
    Pool.clearCreditRest(this.kv)
    this.cue('credit')
    const run = this.run()
    if (run.state === 'paused') {
      const drive = Phase.driven(run.pause)
      if (drive?.why === 'stuck' && (drive.kind === 'session' || drive.until !== undefined || /fresh sessions in the last/i.test(drive.question))) {
        Drive.unhalt(this)
        this.set({ from: run.pause, since: null, state: 'waiting', until: Date.now() }, Run.rev(run))
      } else if (run.settled !== undefined) {
        this.set({ at: run.at, pause: run.pause, state: 'paused' }, Run.rev(run))
      }
    }
    if (run.state === 'paused' || run.state === 'waiting' || run.state === 'new') await this.ctx.storage.setAlarm(Date.now())
  }

  async hand(swarm: string, name: string): Promise<Runtime.Result<Runtime.Minted>> {
    this.marked += 1
    this.kv.put('id', swarm)
    this.kv.put('issued', Date.now())
    this.changed('hands', 'members')
    this.cue('hands')
    const listed = await Runtime.hands(this.env, swarm)
    if (listed.ok && listed.value.hands.some((hand) => hand.name === name))
      return { detail: 'A hand of the swarm already has this name.', ok: false, status: Limits.Http.conflict }
    return Runtime.hand(this.env, swarm, name)
  }

  async lend(swarm: string, label: string, contributor: string | null) {
    this.kv.put('id', swarm)
    return Hands.issue(this, swarm, label, contributor)
  }

  async unlend(swarm: string, name: string) {
    const removed = await Hands.remove(this, swarm, name)
    if (!removed.ok) return removed
    this.changed('hands', 'members')
    return removed
  }

  async lent(swarm: string) {
    const rows = await Hands.list(this.env, swarm)
    if (this.kv.get<string>('id') !== swarm) return { listed: [] as Runtime.Listed[], rows }
    const listed = rows.length ? await Hands.listing(this.env, swarm) : []
    return { listed, rows: await Hands.seen(this, swarm, rows, listed) }
  }

  async heal() {
    if (this.kv.get<number>('archivedAt') || this.kv.get<string>('form') === 'tree') return
    const now = Date.now()
    const id = this.kv.get<string>('id')
    if (id && !this.kv.get<number>('published'))
      await Work.holding(this.board, 'exposing', Clock.minuteMs, async () => {
        const row = await this.found(id)
        if (row) await Turns.expose(this, row).catch((error: unknown) => console.error('Making the swarm data public failed', error))
      })
    await Feed.reindex(this)
    if (id && now - (this.kv.get<number>('shelvedAt') ?? 0) > coverMs)
      await this.publish(id).catch((error: unknown) => console.error('Reading the artifacts failed', error))
    const run = this.run()
    const drivenHalt = run.state === 'paused' ? Phase.driven(run.pause) : undefined
    const stuckRecoverable =
      run.state === 'paused' &&
      drivenHalt?.why === 'stuck' &&
      (Phase.due(run, now) ||
        drivenHalt.kind === 'session' ||
        /fresh sessions in the last|session became unusable|session crashed repeatedly/i.test(Phase.reason(run.pause)))
    const planRecoverable = run.state === 'paused' && run.pause.why === 'money' && !Phase.outaged(run.pause) && Pool.hasReadyLender(this.kv, now)
    if (
      run.state === 'paused'
        ? !Phase.unread(run, now) && !stuckRecoverable && !planRecoverable
        : run.state === 'new'
          ? !id
          : now - (this.kv.get<number>('healed') ?? 0) < healMs
    )
      return
    const alarm = await this.ctx.storage.getAlarm()
    if (alarm !== null && (run.state !== 'paused' || alarm <= now + Clock.minuteMs)) return
    this.kv.put('healed', now)
    console.log(JSON.stringify({ alarm, heal: this.kv.get<string>('id') }))
    await this.ctx.storage.setAlarm(now)
  }

  viewed(shape: { excerpts?: boolean; feed?: number; pushed?: boolean; texts?: boolean }, known: string | null): View | null {
    const stamp = this.stamp()
    if (!stamp.quiet || stamp.version !== known) return this.view(shape)
    this.tend()
    return null
  }

  tend() {
    this.ctx.waitUntil(this.heal())
    this.ctx.waitUntil(About.ensure(this).catch((error: unknown) => console.error('About failed', error)))
  }

  view(shape: { excerpts?: boolean; feed?: number; pushed?: boolean; texts?: boolean } = {}): View {
    const stamp = this.stamp()
    this.tend()
    const sql = this.ctx.storage.sql
    const limit = shape.feed ?? Limits.Swarm.feedDefault
    const feed =
      limit > 0
        ? sql
            .exec<Record<string, SqlStorageValue>>('SELECT seq, at, kind, text, detail, who, event FROM feed ORDER BY seq DESC LIMIT ?', limit)
            .toArray()
            .reverse()
            .map(Feed.entry)
        : []
    const id = this.kv.get<string>('id')
    const repo = this.kv.get<string>('repo')
    const owner = this.kv.get<string>('owner')
    const turns = shape.pushed ? Feed.rows(this, Feed.pushedTurns) : this.turns()
    const shown = shape.pushed ? Feed.updates(turns).filter((update, index, all) => update.commits.length > 0 || index === all.length - 1) : Feed.updates(turns)
    if (id && !this.kv.get<number>('archivedAt')) Drive.ensure(this)
    return {
      about: About.read(this),
      board: (() => {
        const current = Drive.view(this)
        if (!current) return null
        const active = Workers.running(this).map((row) => ({ agent: row.agent, item: row.item, startedAt: row.started_at }))
        return active.length ? { ...current, workers: active } : current
      })(),
      cause: this.cause(),
      lenders: Pool.lenders(this.kv)
        .filter((one) => Pool.usable(this.kv, one.rider))
        .map((one) => one.rider),
      lenderPool: Pool.view(this.kv, Date.now(), this.flights),
      code:
        id && repo
          ? {
              app: Runtime.app(id),
              backend: 'nanoversion' as const,
              clone: Nanoversion.view(this.env, repo),
              name: repo,
              owner: owner ?? '0x0000000000000000000000000000000000000000',
              url: Nanoversion.view(this.env, repo),
            }
          : null,
      failure: Follow.recalled(this),
      feed,
      hands: this.kv.get<Hand[]>('hands') ?? [],
      reason: this.reason(),
      stamp,
      why: this.why(),
      steered: this.steered(),
      ended: this.ctx.storage.sql
        .exec<{ ended_at: number; n: number }>('SELECT n, ended_at FROM turns WHERE ended_at IS NOT NULL ORDER BY n DESC LIMIT 20')
        .toArray()
        .map((row) => ({ endedAt: Number(row.ended_at), n: Number(row.n) })),
      updates:
        shape.texts === false
          ? shown.map((update) => ({ ...update, text: '' }))
          : shape.excerpts
            ? shown.map((update) => ({ ...update, text: Answer.excerpt(update.text) }))
            : shown,
      working: this.working(),
    }
  }

  pulse() {
    const turns = this.turns()
    return { turns, updates: Feed.updates(turns), working: this.working() }
  }

  latest(after: number): { update: Update | null; working: Working | null } {
    return { update: Feed.updates(Feed.rows(this, Feed.newerTurns, after)).at(-1) ?? null, working: this.working() }
  }

  recent(limit: number): { updates: Update[]; working: Working | null } {
    return { updates: Feed.updates(Feed.rows(this, Feed.lastTurns, limit + Limits.Swarm.feedSlack)).slice(-limit), working: this.working() }
  }

  why(): Why | null {
    const paused = Phase.paused(this.run())
    const active = (guards.peerProgress && Drive.activePeers(this, Date.now()) > 0) || Workers.runningCount(this) > 0
    if (active) return null
    return paused ? Phase.halt(paused) : Turns.stuck(this) ? 'stuck' : null
  }

  working(): Working | null {
    const run = this.run()
    const since = Phase.since(run)
    if (since === null) return null
    if (run.state !== 'working') return { since }
    return { ...Turns.progress(this, run), since }
  }

  turns(after = 0): Search.Turn[] {
    return Feed.rows(this, 'WHERE n > ?', after)
  }

  feed(
    after: number,
    filter: {
      before?: number | undefined
      item?: number | undefined
      kind?: Kind | undefined
      kinds?: readonly Kind[] | undefined
      limit?: number | undefined
      turn?: number | undefined
      who?: string | undefined
    } = {},
  ): Entry[] {
    const span = filter.item !== undefined ? Feed.itemSpan(this, filter.item) : filter.turn === undefined ? undefined : Feed.span(this, filter.turn)
    if (span === null) return []
    const match = filter.who === undefined ? undefined : this.whoClause(filter.who, () => this.sessionSince())
    const where = [
      'seq > ?',
      ...(filter.before === undefined ? [] : ['seq < ?']),
      ...(filter.kind ? ['kind = ?'] : []),
      ...(filter.kinds?.length ? [`kind IN (${filter.kinds.map(() => '?').join(', ')})`] : []),
      ...(match ? [match.sql] : []),
      ...(span ? ['seq > ?', ...(span.to === null ? [] : ['seq <= ?'])] : []),
    ]
    const values = [
      after,
      ...(filter.before === undefined ? [] : [filter.before]),
      ...(filter.kind ? [filter.kind] : []),
      ...(filter.kinds ?? []),
      ...(match ? match.values : []),
      ...(span ? [span.from, ...(span.to === null ? [] : [span.to])] : []),
    ]
    const rows = this.ctx.storage.sql
      .exec<Record<string, SqlStorageValue>>(
        `SELECT seq, at, kind, text, detail, who, event FROM feed WHERE ${where.join(' AND ')} ORDER BY seq ${filter.before === undefined ? '' : 'DESC '}LIMIT ?`,
        ...values,
        filter.limit ?? Limits.Swarm.feedDefault,
      )
      .toArray()
    const entries = (filter.before === undefined ? rows : rows.reverse()).map(Feed.entry)
    return filter.who && filter.who !== 'agent' ? entries.map((entry) => ({ ...entry, who: filter.who! })) : entries
  }

  fleet(): Fleet.Machine[] {
    const rows = this.ctx.storage.sql
      .exec<Record<string, SqlStorageValue>>(`SELECT seq, at, kind, text, detail, who, event FROM feed WHERE ${Feed.machined} ORDER BY seq`)
      .toArray()
      .map(Feed.entry)
    const removed = this.kv.get<string[]>('removed') ?? []
    return Runs.counted(
      this,
      Fleet.folded(rows, this.kv.get<Hand[]>('hands') ?? []).filter((machine) => !removed.includes(machine.name)),
    )
  }

  commands(machine: string, query: { cursor?: number | undefined; limit: number; order: 'newest' | 'oldest' }) {
    return Runs.listed(this, machine, query)
  }

  opened(machine: string, seqs: number[]) {
    return { agent: this.agent()?.id ?? null, commands: Runs.opened(this, machine, seqs) }
  }

  timed(seq: number, ms: number) {
    Runs.timed(this, seq, ms)
  }

  async machineLogs(
    swarm: string,
    name: string,
    query: { before?: string | undefined; limit: number; sandbox?: string | undefined; stream?: string | undefined },
  ) {
    return Runs.logs(
      this,
      swarm,
      this.fleet().find((machine) => machine.name === name),
      name,
      query,
    )
  }

  async job(swarm: string, machine: string, seq: number) {
    return Runs.job(
      this,
      swarm,
      this.fleet().find((found) => found.name === machine),
      machine,
      seq,
    )
  }

  page(
    after: number,
    filter: {
      before?: number | undefined
      item?: number | undefined
      kind?: Kind | undefined
      kinds?: readonly Kind[] | undefined
      limit?: number | undefined
      turn?: number | undefined
      who?: string | undefined
    } = {},
  ) {
    const last = this.ctx.storage.sql.exec<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM feed').one().seq ?? 0
    return { entries: this.feed(after, filter), last: Number(last) }
  }

  private sessionSince(): number {
    return Number(
      this.ctx.storage.sql
        .exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM feed WHERE who IS NULL AND kind = 'status' AND text LIKE 'Started a fresh agent session:%'")
        .one().seq ?? 0,
    )
  }

  private whoAliases(who: string): { exact: string[]; fallback: string[] } {
    const exact = new Set<string>([who])
    const fallback = new Set<string>()
    const cached = this.ctx.storage.kv.get<{ list?: readonly Runtime.Subagent[] }>('subagents')?.list
    if (!cached?.length) {
      if (/^subagent \d+$/.test(who)) return { exact: [], fallback: [who] }
      return { exact: [...exact], fallback: [] }
    }
    const roles = new Map<string, number>()
    for (const branch of cached) {
      const base = branch.role.trim() || `subagent ${branch.agent_id}`
      roles.set(base, (roles.get(base) ?? 0) + 1)
    }
    for (const branch of cached) {
      const base = branch.role.trim() || `subagent ${branch.agent_id}`
      const generic = `subagent ${branch.agent_id}`
      const numbered = `${base} #${branch.agent_id}`
      const canonical = (roles.get(base) ?? 0) > 1 ? numbered : base
      if (who === canonical || who === base || who === numbered || who === generic) {
        if (canonical !== generic) exact.add(canonical)
        if (base !== generic) exact.add(base)
        if (numbered !== generic) exact.add(numbered)
        fallback.add(generic)
      }
    }
    for (const generic of fallback) exact.delete(generic)
    if (/^subagent \d+$/.test(who) && !exact.size) fallback.add(who)
    return { exact: [...exact], fallback: [...fallback] }
  }

  private whoClause(who: string, since: () => number): { sql: string; values: (string | number)[] } {
    if (who === 'agent') return { sql: 'who IS NULL', values: [] }
    const { exact, fallback } = this.whoAliases(who)
    if (!fallback.length) return { sql: `who IN (${exact.map(() => '?').join(', ')})`, values: exact }
    const floor = since()
    const fallbackSql = `(who IN (${fallback.map(() => '?').join(', ')}) AND seq >= ?)`
    if (!exact.length) return { sql: fallbackSql, values: [...fallback, floor] }
    return {
      sql: `(who IN (${exact.map(() => '?').join(', ')}) OR ${fallbackSql})`,
      values: [...exact, ...fallback, floor],
    }
  }

  lanes(whos: readonly string[], limit: number, detailCap: number = Limits.Operations.laneDetailChars): { lanes: Record<string, Entry[]>; last: number } {
    const sql = this.ctx.storage.sql
    const last = Number(sql.exec<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM feed').one().seq ?? 0)
    const lanes: Record<string, Entry[]> = {}
    const unique = [...new Set(whos)].slice(0, Limits.Operations.lanesMost)
    let floor: number | undefined
    const since = () => (floor ??= this.sessionSince())
    for (const who of unique) {
      const match = this.whoClause(who, since)
      const rows = sql
        .exec<Record<string, SqlStorageValue>>(
          `SELECT seq, at, kind, text, substr(detail, 1, ?) AS detail, who, event FROM feed WHERE ${match.sql} ORDER BY seq DESC LIMIT ?`,
          detailCap,
          ...match.values,
          limit,
        )
        .toArray()
      const entries = rows.reverse().map(Feed.entry)
      lanes[who] = who === 'agent' ? entries : entries.map((entry) => ({ ...entry, who }))
    }
    return { lanes, last }
  }

  search(terms: string[], limit: number): Entry[] {
    if (!terms.length) return []
    const indexed = this.kv.get<number>('unindexed') === undefined
    if (!indexed) this.ctx.waitUntil(Feed.reindex(this))
    const score = terms.map(() => "(instr(lower(text || ' ' || coalesce(detail, '')), ?) > 0)").join(' + ')
    const [query, ...values]: [string, ...(string | number)[]] = indexed
      ? [
          'SELECT f.seq, f.at, f.kind, f.text, f.detail, f.who, f.event FROM (SELECT rowid, rank FROM feed_search WHERE feed_search MATCH ? ORDER BY rank, rowid DESC LIMIT ?) s JOIN feed f ON f.seq = s.rowid ORDER BY s.rank, f.seq DESC',
          terms.map((term) => `"${term}"`).join(' OR '),
          limit,
        ]
      : [
          `SELECT seq, at, kind, text, detail, who, event FROM (SELECT *, ${score} AS score FROM (SELECT * FROM feed ORDER BY seq DESC LIMIT ${Feed.searched})) WHERE score > 0 ORDER BY score DESC, seq DESC LIMIT ?`,
          ...terms,
          limit,
        ]
    return this.ctx.storage.sql
      .exec<Record<string, SqlStorageValue>>(query, ...values)
      .toArray()
      .map(Feed.entry)
  }

  traced(parent: string, name: string, args: unknown[]) {
    return Timing.serve(this, parent, name, args, 'swarms')
  }

  override async fetch(request: Request) {
    const url = new URL(request.url)
    if (url.pathname === '/chat') return this.socket(request)
    if (url.pathname === '/tree') return this.treeLive(request, Number(url.searchParams.get('after') ?? 0) || 0)
    const after = url.searchParams.get('after')
    const follow = after !== null && /^\d{1,15}$/.test(after)
    const streaming = this.streaming()
    if (!follow && !streaming) return Relay.sse(`data: ${JSON.stringify({ type: 'idle' } satisfies Live)}\n\n`)

    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const watcher: Relay.Watcher = { follow, relaying: false, until: Date.now() + Relay.followForMs, writer: writable.getWriter() }
    this.watchers.add(watcher)
    request.signal.addEventListener('abort', () => Relay.unwatch(this, watcher), { once: true })
    if (follow) {
      if (!streaming) Relay.write(this, watcher, Relay.encoded({ type: 'idle' }))
      const backlog = this.feed(Number(after), { limit: Relay.backlogSize })
      for (const found of backlog) Relay.write(this, watcher, Relay.encoded({ entry: found, type: 'entry' }))
      if (backlog.length === Relay.backlogSize) {
        Relay.unwatch(this, watcher)
        return Relay.sse(readable)
      }
    }
    if (streaming) Relay.join(this, watcher)
    Relay.beat(this)
    return Relay.sse(readable)
  }

  streaming() {
    return !!(this.kv.get<string>('id') && this.agent() && this.turn())
  }

  override async alarm() {
    if (!this.kv.get<string>('id') || this.kv.get<number>('archivedAt')) return
    if (this.kv.get<string>('form') === 'tree') {
      const next = await Runner.tick(this).catch((error: unknown) => {
        console.error('The tree step failed', error)
        return Date.now() + Clock.minuteMs
      })
      if (next !== null) await this.ctx.storage.setAlarm(next)
      return
    }
    const now = Date.now()
    Drive.lapse(this, now)
    const indexing = Feed.indexed(this)
    const id = this.kv.get<string>('id')
    const currentRow = id ? await this.found(id) : null
    const stepped = await Turns.step(this).catch((error: unknown) => Turns.threw(this, error))
    const workerPolled = currentRow ? await Workers.poll(this, currentRow, now).catch(() => null) : null
    if (currentRow) await Workers.dispatch(this, currentRow, now).catch(() => 0)
    const workerNext = workerPolled ?? (Workers.runningCount(this) > 0 ? now + Limits.Drive.workerPollMs : null)
    const leased = Drive.soonestLease(this)
    const baseNext = indexing && this.run().state === 'paused' ? Math.min(stepped ?? Infinity, now + Feed.indexMs) : stepped
    const withWorkers = workerNext !== null ? (baseNext === null ? workerNext : Math.min(baseNext, workerNext)) : baseNext
    const next = leased !== null ? (withWorkers === null ? leased : Math.min(withWorkers, leased)) : withWorkers
    if (next === null) return
    const pending = await this.ctx.storage.getAlarm()
    await this.ctx.storage.setAlarm(pending !== null && pending < next ? pending : next)
  }

  cue(cue: Follow.Cue) {
    const now = Date.now()
    this.cues.set(cue, now)
    this.window?.close(Follow.until(this, now))
  }

  code(): Snapshot | null {
    const id = this.kv.get<string>('id')
    const repo = this.kv.get<string>('repo')
    const snapshot = this.kv.get<Snapshot>('snapshot')
    if (id && repo && (!snapshot || snapshot.name !== repo || Date.now() - snapshot.at > Repo.snapshotMs)) {
      const snapping = async () => {
        const held = await Work.acquire(this.board, 'snapping', Repo.snapshotMs, Work.lasting)
        if (held.ok) await Repo.snapshot(this, id, repo, held.claim)
      }
      this.ctx.waitUntil(snapping().catch((error: unknown) => console.error('Reading the repository failed', error)))
    }
    return snapshot && snapshot.name === repo ? snapshot : null
  }

  tree(name: string): Repo.Graph | null {
    const id = this.kv.get<string>('id')
    const repo = this.kv.get<string>('repo') ?? name
    const graph = this.kv.get<Repo.Graph>('graph')
    if (id && repo && Repo.stale(this, repo))
      this.ctx.waitUntil(Repo.graph(this, id, repo).catch((error: unknown) => console.error('Reading the branches failed', error)))
    return graph && graph.name === repo ? graph : null
  }

  async steer(swarm: string, noteId: string): Promise<Note | undefined> {
    const row = await this.found(swarm)
    const agent = this.agent()?.id
    const run = this.run()
    const turn = run.state === 'working' ? run : undefined
    if (!turn) await this.wake('note')
    if (!row || !agent || !turn) return undefined

    const note = (await this.notes(row)).find((found) => found.id === noteId)
    if (!note) return undefined
    const weight = String(Memo.units(note.weight))
    const told = this.ctx.storage.sql.exec<{ weight: string }>('SELECT weight FROM steered WHERE note = ?', note.id).toArray()[0]
    if (told && BigInt(told.weight) >= Memo.units(note.weight)) return note
    if (Turns.heard(this, turn).some(([id, heard]) => id === note.id && heard === weight)) return note
    await Turns.steer(this, [[note.id, weight]])
    const sent = await Runtime.prompt(this.env, swarm, agent, {
      prompt: Turns.weighed(this.tell([note])[0] ?? note),
      steer: true,
    })
    if (!sent.ok) return undefined

    Turns.hear(this, turn, [note.id, weight])
    this.touch()
    this.changed('detail')
    this.log(
      'steer',
      `Steered the agent toward "${clip(note.note, Limits.Swarm.steerChars)}"`,
      `${note.note}\n\n${Words.dollars(Memo.units(note.weight))} behind it, ${Words.percent(note.share)} of everything contributed`,
    )
    return note
  }

  async publish(swarm: string) {
    this.kv.put('shelvedAt', Date.now())
    const found = await Artifacts.list(this.env, swarm, false).catch(() => undefined)
    if (!found) return
    const known = this.kv.get<Record<string, Seen>>('artifacts') ?? {}
    const turn = this.turned()
    const next: Record<string, Seen> = {}
    for (const artifact of found) {
      const seen = known[artifact.slug]
      const changed = !!seen && seen.version !== artifact.version && seen.turn !== turn
      if (!seen) {
        this.log(
          'status',
          `Published the artifact "${artifact.title}"`,
          [artifact.summary, `${Artifacts.base(swarm)}/${artifact.slug}/${artifact.entry}`].filter(Boolean).join('\n'),
        )
        Chat.announce(this, `New artifact: ${artifact.title}${artifact.summary ? `, ${artifact.summary}` : ''}`, { slug: artifact.slug, title: artifact.title })
      }
      if (changed) this.log('status', `Updated the artifact "${artifact.title}" (version ${artifact.version})`, artifact.summary)
      next[artifact.slug] = { title: artifact.title, turn: !seen || changed ? turn : seen.turn, version: artifact.version }
    }
    await this.covered(swarm, found)
    const moved = Object.keys(next).length !== Object.keys(known).length || Object.entries(next).some(([slug, seen]) => known[slug]?.version !== seen.version)
    if (!moved) return
    this.kv.put('artifacts', next)
    if (this.listened()) Chat.broadcast(this, { artifacts: found, type: 'artifacts' })
  }

  async covered(swarm: string, found: readonly Artifact[]) {
    const picked = Shelf.cover(found)
    const cover = picked ? JSON.stringify({ ...picked, url: Site.at(picked.url) }) : null
    const row = await this.found(swarm)
    if (!row || (row.cover ?? null) === cover) return
    await Store.pictured(this.env, swarm, cover)
    const fresh = await this.found(swarm)
    if (fresh) this.beacon(fresh)
    this.changed('detail')
  }

  async restyled(swarm: string) {
    this.marked += 1
    const row = await this.found(swarm)
    if (row) this.beacon(row)
    this.changed('detail')
  }

  chat(query: { after: number; before?: number | undefined; items?: number | undefined; limit: number }): {
    items?: Item[]
    messages: Said[]
    stamp: ReturnType<Swarm['stamp']>
  } {
    const stamp = this.stamp()
    return { messages: Chat.messages(this, query), stamp, ...(query.items === undefined ? {} : { items: Drive.earlier(this, query.items) }) }
  }

  async textLimit(): Promise<Texts.Limit> {
    return this.board.maxText()
  }

  async topical(swarm: string, text: string): Promise<{ root: number; topic: Topics.Topic } | null> {
    const topic = Topics.topic(text)
    const found = Drive.lifecycle(this)
    if (!topic || found.state === 'unboarded') return null
    const root = found.board.root
    if (topic.kind === 'item') return this.ctx.storage.sql.exec('SELECT 1 FROM board_items WHERE id = ?', topic.id).toArray().length ? { root, topic } : null
    if (topic.kind === 'peer') return Drive.voice(this, topic.id) ? { root, topic } : null
    const agent = this.agent()?.id
    if (!agent) return null
    const listed = await this.subagents(swarm)
    return listed.ok && listed.value.list.some((one) => one.agent_id === topic.id) ? { root, topic } : null
  }

  async say(input: Spoken): Promise<Said | null> {
    const parent = input.parent === undefined ? undefined : Chat.root(this, input.parent)
    if (parent === null) return null
    this.marked += 1
    this.kv.put('id', input.swarm)
    let steer: Steer | null = null
    if (input.steer?.context)
      this.kv.put('collapse:' + input.steer.noteId, [...(this.kv.get<string[]>('collapse:' + input.steer.noteId) ?? []), input.steer.context])
    if (input.steer) {
      const sent = await this.steer(input.swarm, input.steer.noteId)
      const row = sent ? null : await this.found(input.swarm)
      const note = sent ?? (row ? await Store.note(this.env, row.id, input.steer.noteId, BigInt(row.balance), new Set(this.steered())) : undefined)
      steer = {
        amount: input.steer.amount,
        backers: note?.backers ?? 1,
        note: input.steer.note,
        live: !!sent,
        noteId: input.steer.noteId,
        share: note?.share ?? 0,
        weight: note?.weight ?? input.steer.amount,
      }
    }
    if (steer) this.changed('detail', 'members')
    const said = Chat.speak(this, input.author, redact(input.text), input.mentions, steer, null, parent === undefined ? {} : { parent })
    if (parent !== undefined && (await this.onBoard(input, said))) this.changed('detail')
    return said
  }

  async sayIn(input: Spoken & { topic: string }): Promise<Said | null> {
    const found = await this.topical(input.swarm, input.topic)
    if (!found) return null
    this.marked += 1
    this.kv.put('id', input.swarm)
    const node = Topics.topicOf(found.topic.kind, found.topic.id)
    const said = Chat.speak(this, input.author, redact(input.text), input.mentions, null, null, { node, parent: found.root })
    if (found.topic.kind === 'peer') {
      this.changed('detail')
      return said
    }
    if (found.topic.kind === 'agent') {
      this.ctx.waitUntil(this.converse(input, said, found.topic.id, found.root))
      return said
    }
    const state = Drive.commented(this, found.topic.id)
    this.changed('detail')
    if (state === 'open') await this.wake('note')
    const agent = this.agent()?.id
    if (state === 'flying' && agent && this.turn())
      await Runtime.prompt(this.env, input.swarm, agent, {
        prompt: `A rider replied in the thread of Board item #${found.topic.id}, which this turn is working on: ${said.text}`,
        steer: true,
      })
    return said
  }

  crewed<T>(swarm: string, work: () => T): T {
    this.marked += 1
    this.kv.put('id', swarm)
    const done = work()
    this.changed('detail')
    return done
  }

  peerCrew(swarm: string, crew: Topics.Crew) {
    return this.crewed(swarm, () => Peers.crew(this, crew))
  }

  peerList(swarm: string) {
    return this.crewed(swarm, () => ({ crew: Drive.crew(this), peers: Peers.list(this, Date.now()) }))
  }

  scheduleLeaseAlarm() {
    const soon = Drive.soonestLease(this)
    if (soon === null) return
    this.ctx.waitUntil(
      this.ctx.storage
        .getAlarm()
        .then((pending) => {
          if (pending === null || soon < pending) return this.ctx.storage.setAlarm(soon)
        })
        .catch(() => undefined),
    )
  }

  async syncPeerState(swarm: string, fields: Store.Fields = {}) {
    const row = await this.found(swarm)
    if (!row) return
    await this.project(row, fields)
    this.beacon(row)
  }

  peerConnect(swarm: string, input: { model: string; name: string; owner: string }) {
    const result = this.crewed(swarm, () => Peers.connect(this, input, Date.now()))
    if (result.ok) this.ctx.waitUntil(this.syncPeerState(swarm).catch(() => undefined))
    return result
  }

  peerNext(swarm: string, input: { agent: number; most?: number; owner: string }) {
    const result = this.crewed(swarm, () => Peers.next(this, input, Date.now()))
    if (result.ok) {
      if (result.value.item) {
        this.scheduleLeaseAlarm()
        this.ctx.waitUntil(this.syncPeerState(swarm).catch(() => undefined))
      } else if (result.value.empty && Topics.hosts(Drive.crew(this))) {
        this.ctx.waitUntil(this.wake('note').catch(() => undefined))
      }
    }
    return result
  }

  peerBeat(swarm: string, input: Peers.Lease) {
    const result = this.crewed(swarm, () => Peers.beat(this, input, Date.now()))
    if (result.ok) this.scheduleLeaseAlarm()
    return result
  }

  peerSay(swarm: string, input: Peers.Lease & { text: string }) {
    return this.crewed(swarm, () => Peers.speak(this, input, Date.now()))
  }

  peerSubmit(swarm: string, input: Peers.Lease & { next: string[]; result: string }) {
    const result = this.crewed(swarm, () => Peers.submit(this, input, Date.now()))
    if (result.ok) {
      Drive.peerProgress(this)
      this.scheduleLeaseAlarm()
      const excerpt = Answer.excerpt(redact(input.result))
      const answer = excerpt ? JSON.stringify({ at: Date.now(), done: false, text: excerpt }) : undefined
      this.ctx.waitUntil(this.syncPeerState(swarm, answer ? { answer } : {}).catch(() => undefined))
    }
    return result
  }

  peerRelease(swarm: string, input: Peers.Lease & { note: string; reason: Peers.Reason }) {
    const result = this.crewed(swarm, () => Peers.release(this, input, Date.now()))
    if (result.ok && Topics.hosts(Drive.crew(this))) {
      this.ctx.waitUntil(this.wake('note').catch(() => undefined))
    }
    return result
  }

  peerPropose(swarm: string, input: { agent: number; owner: string; titles: string[] }) {
    const result = this.crewed(swarm, () => Peers.propose(this, input, Date.now()))
    if (result.ok && result.value.items.length > 0 && Topics.hosts(Drive.crew(this))) {
      this.ctx.waitUntil(this.wake('note').catch(() => undefined))
    }
    return result
  }

  async converse(input: Spoken, said: Said, branch: number, root: number) {
    const node = Topics.topicOf('agent', branch)
    const reply = (text: string) => void Chat.speak(this, null, redact(text), [], null, null, { node, parent: root })
    const agent = this.agent()?.id
    if (!agent) return reply('The swarm has no agent running now, so this did not reach it.')
    const told = await Runtime.tell(this.env, input.swarm, agent, branch, `A rider wrote to you in your thread in the swarm's room: ${said.text}`)
    if (!input.answers) {
      if (!told.ok) reply(`This did not reach the agent: ${told.detail}`)
      return
    }
    const talk = Chat.topical(this, root, node, Btw.maxThread * 2).filter((message) => message.id < said.id)
    const thread: Btw.Exchange[] = talk.flatMap((message, index) => {
      const next = talk[index + 1]
      return message.author && next && !next.author ? [{ answer: next.text, question: message.text }] : []
    })
    const answered = await this.btw({ address: input.author, branch, prompt: Btw.ask(Btw.fit(thread), said.text), question: said.text, swarm: input.swarm })
    if (answered.ok) return reply(answered.value)
    reply(told.ok ? `It has your message, but could not answer here: ${answered.detail}` : `This did not reach the agent: ${told.detail}`)
  }

  async onBoard(input: Spoken, said: Said) {
    const found = Drive.lifecycle(this)
    if (found.state === 'unboarded' || found.board.root !== said.parent) return false
    const cap = Drive.command(input.text)
    if (cap !== undefined) {
      const row = await this.found(input.swarm)
      if (!row?.creator || row.creator.toLowerCase() !== input.author.toLowerCase()) return false
      if (Drive.capped(this, cap)) await this.uncapped()
      return true
    }
    const added = Drive.human(this, said)
    if (added === undefined) return false
    await this.wake('note')
    return true
  }

  async uncapped() {
    const run = this.run()
    if (run.state !== 'paused' || Phase.driven(run.pause)?.why !== 'capped') return
    this.set({ from: run.pause, since: null, state: 'waiting', until: Date.now() }, Run.rev(run))
    await this.ctx.storage.setAlarm(Date.now())
  }

  react(input: { author: Address; emoji: string; message: number; on: boolean }) {
    return Chat.react(this, input)
  }

  replies(id: number, query: { after: number; limit: number; topic?: string | undefined }) {
    return Chat.thread(this, id, query)
  }

  tell(notes: Note[]): Note[] {
    return notes.map((note) => {
      const collapsed = this.kv.get<string[]>('collapse:' + note.id)
      return collapsed?.length ? { ...note, note: collapsed.join('\n\n') } : note
    })
  }

  async subagents(swarm: string, fresh = false): Promise<Runtime.Result<{ agent: string | null; list: Runtime.Subagent[] }>> {
    const agent = this.agent()?.id
    if (!agent) return { ok: true, value: { agent: null, list: [] } }
    if (fresh) return Branching.list(this, swarm, agent)
    const known = this.listing?.agent === agent ? this.listing : undefined
    if (known && !known.pending && Date.now() - known.at < Branching.listingMs) return known.value
    const kept = this.kv.get<{ agent: string; at: number; list: Runtime.Subagent[] }>('subagents')
    const flight = known?.pending ? known.value : Branching.list(this, swarm, agent)
    if (kept?.agent !== agent) return flight
    const held = { ok: true as const, value: { agent, list: kept.list } }
    this.ctx.waitUntil(flight.catch(() => undefined))
    if (Date.now() - kept.at < Branching.keptMs) return held
    return Promise.race([
      flight.then(
        (listed) => (listed.ok ? listed : held),
        () => held,
      ),
      new Promise<typeof held>((resolve) => setTimeout(() => resolve(held), Limits.Branching.patienceMs)),
    ])
  }

  async direct(
    swarm: string,
    input: { agent: string; branch: number; said: string | null; steer?: { note: string; text: string; who: string }; usd: number | null; wake: string | null },
  ): Promise<Runtime.Result<Runtime.Subagent | null>> {
    const agent = this.agent()?.id
    if (!agent) return { detail: 'The swarm has no agent yet: it starts once money arrives.', ok: false, status: Limits.Http.conflict }
    if (agent !== input.agent)
      return { detail: 'The swarm started a new agent since its branches were listed; list them again.', ok: false, status: Limits.Http.conflict }
    const set = input.usd === null ? undefined : await Branching.rebudget(this, swarm, agent, input.branch)
    if (set && !set.ok) return set

    if (input.steer) {
      const told = await Runtime.tell(this.env, swarm, agent, input.branch, input.steer.text, 'urgent')
      if (!told.ok) return told
      this.log('steer', input.steer.note, input.steer.text, { who: input.steer.who })
    } else if (input.wake) await Runtime.tell(this.env, swarm, agent, input.branch, input.wake)
    if (input.said) {
      if (!input.steer) this.log('funds', input.said)
      Chat.announce(this, input.said)
    }
    this.touch()
    this.changed('branches', 'members')
    return { ok: true, value: set ? Runtime.subagent(set.value.agent) : null }
  }

  async voice(swarm: string, text: string): Promise<Runtime.Result<true>> {
    this.kv.put('id', swarm)
    Chat.announce(this, text)
    return { ok: true, value: true }
  }

  async settle(input: Store.Settlement) {
    this.kv.put('id', input.swarm)
    return Branching.settle(this, input)
  }

  async halt(swarm: string, input: { agent: string; branch: number; said: string }): Promise<Runtime.Result<Runtime.Subagent[]>> {
    const agent = this.agent()?.id
    if (!agent) return { detail: 'The swarm has no agent yet.', ok: false, status: Limits.Http.conflict }
    if (agent !== input.agent)
      return { detail: 'The swarm started a new agent since its branches were listed; list them again.', ok: false, status: Limits.Http.conflict }
    const closed = await Runtime.close(this.env, swarm, agent, input.branch)
    if (!closed.ok) return closed
    if (this.turn())
      await Runtime.prompt(this.env, swarm, agent, {
        prompt: `${input.said} Backers stopped this branch: do not restart it, or give its work to another subagent, unless backers ask for it again.`,
        steer: true,
      })
    this.log('status', input.said)
    Chat.announce(this, input.said)
    this.touch()
    this.changed('branches', 'members')
    return { ok: true, value: closed.value.agents.map(Runtime.subagent) }
  }

  paced(address: Address, kind: 'said' | 'reacted' = 'said') {
    const now = Date.now()
    const key = kind + ':' + address.toLowerCase()
    const recent = (this.kv.get<number[]>(key) ?? []).filter((at) => at > now - Clock.minuteMs)
    if (recent.length >= (kind === 'said' ? Chat.postsPerMinute : Reaction.perMinute)) return false
    this.kv.put(key, [...recent, now])
    return true
  }

  vouched(address: Address, seals: readonly string[]) {
    const known = new Set(this.kv.get<string[]>('answered:' + address.toLowerCase()) ?? [])
    return seals.every((seal) => known.has(seal))
  }

  async btw(input: { address: Address; branch?: number; prompt: string; question: string; swarm: string }): Promise<Runtime.Result<string>> {
    this.kv.put('id', input.swarm)
    const agent = this.agent()?.id
    if (!agent) return { detail: 'The swarm has no agent yet: it starts once money arrives.', ok: false, status: Limits.Http.conflict }
    const now = Date.now()
    const key = 'btw:' + input.address.toLowerCase()
    const recent = (this.kv.get<number[]>(key) ?? []).filter((at) => at > now - Clock.hourMs)
    const oldest = recent[0]
    if (recent.length >= Btw.perHour && oldest !== undefined)
      return {
        detail: `At most ${Btw.perHour} side questions an hour; the next one opens at ${Words.clock(oldest + Clock.hourMs)} UTC.`,
        ok: false,
        status: Limits.Http.tooMany,
      }
    const everyone = (this.kv.get<number[]>('btw:*') ?? []).filter((at) => at > now - Clock.hourMs)
    const first = everyone[0]
    if (everyone.length >= Btw.perSwarmHour && first !== undefined)
      return {
        detail: `This swarm answers at most ${Btw.perSwarmHour} side questions an hour, from everyone; the next one opens at ${Words.clock(first + Clock.hourMs)} UTC.`,
        ok: false,
        status: Limits.Http.tooMany,
      }
    this.kv.put(key, [...recent, now])
    this.kv.put('btw:*', [...everyone, now])

    const answered =
      input.branch === undefined
        ? await Runtime.side(this.env, input.swarm, agent, input.prompt)
        : await Runtime.ask(this.env, input.swarm, agent, input.branch, input.prompt)
    if (!answered.ok) {
      this.kv.put(key, recent)
      this.kv.put('btw:*', everyone)
      return answered
    }
    const answer = redact(answered.value.text)
    const sealed = 'answered:' + input.address.toLowerCase()
    this.kv.put(sealed, [...(this.kv.get<string[]>(sealed) ?? []), await Btw.seal({ answer, question: input.question })].slice(-Limits.Swarm.sealedKept))
    return { ok: true, value: answer }
  }

  async plant(input: Riding.Plant) {
    this.kv.put('id', input.swarm)
    const planted = await Riding.plant(this, input)
    await this.ctx.storage.setAlarm(Date.now())
    return planted
  }

  async treeRead(swarm: string, query: { depth: number; root: string; status: Tree.Status | undefined }) {
    this.kv.put('id', swarm)
    return Riding.tree(this, query)
  }

  async nodeRead(swarm: string, nid: string) {
    this.kv.put('id', swarm)
    return Riding.node(this, nid)
  }

  async treeDeltas(swarm: string, input: { after: number; limit: number; nid: string | null }) {
    this.kv.put('id', swarm)
    return Riding.deltas(this, input)
  }

  async treeBurn(swarm: string) {
    this.kv.put('id', swarm)
    return Riding.burn(this)
  }

  async treeProofs(swarm: string) {
    this.kv.put('id', swarm)
    return Riding.proofs(this)
  }

  async treePropose(swarm: string, nid: string, proposal: Riding.Proposal) {
    this.kv.put('id', swarm)
    return Riding.propose(this, nid, proposal)
  }

  async treePledge(swarm: string, input: { amount: string; contributor: string; hash: string; nid: string | null }) {
    this.kv.put('id', swarm)
    this.marked += 1
    return Riding.pledge(this, { ...input, amount: Memo.units(input.amount) })
  }

  async treeSteer(swarm: string, input: { amount: string; contributor: string; key?: string | null; nid: string; note: string }) {
    this.kv.put('id', swarm)
    return Riding.steer(this, { ...input, amount: Memo.units(input.amount) })
  }

  async treeMove(swarm: string, input: { amount: string; contributor: string; from: string; key?: string | null; to: string }) {
    this.kv.put('id', swarm)
    return Riding.move(this, { ...input, amount: Memo.units(input.amount) })
  }

  async treeEnd(swarm: string, input: { admin: boolean; contributor: string | null; nid: string; why: string }) {
    this.kv.put('id', swarm)
    return Riding.end(this, input)
  }

  async treeTriage(swarm: string, action: Triage.Action, by: string) {
    this.kv.put('id', swarm)
    return Riding.triage(this, action, by)
  }

  async treeReview(swarm: string, nid: string, by: string) {
    this.kv.put('id', swarm)
    return Riding.review(this, nid, by)
  }

  async treeStanding(swarm: string, contributor: string) {
    this.kv.put('id', swarm)
    return Riding.standing(this, contributor)
  }

  async treeHealth(swarm: string) {
    this.kv.put('id', swarm)
    return Riding.health(this)
  }

  async treeVerified(swarm: string, nid: string, sha: string, outcome: Tree.Check | { failed: string }, claim: 'proof' | 'refutation' = 'proof') {
    this.kv.put('id', swarm)
    await Runner.verified(this, nid, sha, outcome, claim)
    return true
  }

  async archive(swarm: string, at: number) {
    this.kv.put('id', swarm)
    const life = Archive.read(this.kv)
    if (life.at === 'archived') return life.since
    Archive.begin(this.kv, life, at)
    await this.ctx.storage.deleteAlarm()
    if (this.kv.get<string>('form') === 'tree') await Runner.stop(this)
    else {
      const row = await this.found(swarm)
      if (row) {
        await Turns.sweep(this, row, ', which was still running when the swarm was archived')
        await Workers.stopAll(this, row.id)
      }
      await Branching.release(this, swarm, '')
    }
    const ended = Archive.end(this.kv, Archive.read(this.kv))
    this.changed('detail', 'branches', 'members')
    return ended.since
  }

  treeLive(request: Request, after: number) {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const writer = writable.getWriter()
    const encoder = new TextEncoder()
    const drop = () => {
      this.treeWatchers.delete(writer)
      writer.close().catch(() => undefined)
    }
    request.signal.addEventListener('abort', drop, { once: true })
    this.ctx.waitUntil(
      Riding.deltas(this, { after, limit: Limits.Swarm.deltasPage, nid: null })
        .then(async (backlog) => {
          if (backlog.ok)
            for (const delta of backlog.value.deltas) await writer.write(encoder.encode('id: ' + delta.seq + '\ndata: ' + JSON.stringify(delta) + '\n\n'))
          if (!request.signal.aborted) this.treeWatchers.add(writer)
        })
        .catch(drop),
    )
    return Relay.sse(readable)
  }

  socket(request: Request) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('Open the room as a WebSocket.', { status: Limits.Http.upgrade })
    const asked = new URL(request.url).searchParams
    const watching = asked.get('watch') === '1'
    const watched = this.ctx.getWebSockets('watch').length
    if (watching ? watched >= Chat.streamsMost : this.ctx.getWebSockets().length - watched >= Chat.socketsMost)
      return new Response('This room is full right now; read it over HTTP.', { status: Limits.Http.unavailable })
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
    const listening = watching || asked.get('listen') === '1'
    this.ctx.acceptWebSocket(server, watching ? ['listen', 'watch'] : listening ? ['listen'] : [])
    this.window?.close(Follow.until(this, Date.now()))
    server.serializeAttachment({ address: null })
    server.send(JSON.stringify({ type: 'welcome', version: this.stamp().version } satisfies Chatter))
    if (!listening) Chat.presence(this)
    return new Response(null, { status: Limits.Http.switching, webSocket: client })
  }

  override async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    if (typeof data !== 'string' || data.length > 1000) return
    let event: { token?: unknown; type?: unknown }
    try {
      event = JSON.parse(data) as typeof event
    } catch {
      return
    }
    const now = Date.now()
    const state = (socket.deserializeAttachment() ?? {}) as Chat.Attached
    if (event.type === 'hello') {
      if (now - (state.hello ?? 0) < Chat.helloMs || this.ctx.getTags(socket).includes('listen')) return
      socket.serializeAttachment({ ...state, hello: now })
      const token = typeof event.token === 'string' ? event.token.slice(0, Limits.Swarm.tokenChars) : ''
      const known = this.holders.get(token)
      const address = known && now - known.at < Chat.holderMs ? known.address : token ? await Sessions.holder(this.env, token) : undefined
      if (token) this.holders.set(token, { address, at: now })
      if (this.holders.size > 1000) this.holders.delete(this.holders.keys().next().value as string)
      socket.serializeAttachment({ ...state, address: address ?? null, hello: now })
      Chat.presence(this)
    }
    if (event.type === 'typing') {
      const address = Chat.attached(socket)
      if (!address || now - (state.typing ?? 0) < Chat.typingMs) return
      socket.serializeAttachment({ ...state, typing: now })
      Chat.broadcast(this, { address, type: 'typing' }, socket)
    }
  }

  override async webSocketClose(socket: WebSocket, code: number) {
    try {
      socket.close(code === Limits.Swarm.closeNoStatus || code === Limits.Swarm.closeAbnormal ? 1000 : code, 'Closed')
    } catch {}
    Chat.presence(this, socket)
  }

  override async webSocketError(socket: WebSocket) {
    Chat.presence(this, socket)
  }

  async notes(row: Store.Row) {
    return Store.notes(this.env, row.id, BigInt(row.balance), new Set(this.steered()))
  }

  told() {
    return new Map(
      this.ctx.storage.sql
        .exec<{ note: string; weight: string | null }>('SELECT note, weight FROM steered')
        .toArray()
        .map((row) => [row.note, row.weight === null ? null : BigInt(row.weight)] as const),
    )
  }

  steered() {
    return this.ctx.storage.sql
      .exec<{ note: string }>('SELECT note FROM steered')
      .toArray()
      .map((row) => row.note)
  }

  log(kind: Kind, text: string, detail?: string | null, origin: { at?: number; event?: number; ms?: number | undefined; who?: string | null } = {}) {
    const logged = {
      at: origin.at ?? Date.now(),
      detail: detail ? redact(detail) : null,
      event: origin.event ?? null,
      kind,
      text: redact(text),
      who: origin.who ?? null,
    }
    const row = this.ctx.storage.sql
      .exec<{ seq: number }>(
        'INSERT INTO feed (at, kind, text, detail, who, event) VALUES (?, ?, ?, ?, ?, ?) RETURNING seq',
        logged.at,
        logged.kind,
        logged.text,
        logged.detail,
        logged.who,
        logged.event,
      )
      .one()
    this.ctx.storage.sql.exec(`INSERT INTO feed_search (rowid, body) SELECT seq, ${Feed.searchable} FROM feed WHERE seq = ?`, row.seq)
    Runs.logged(this, { ...logged, seq: Number(row.seq) }, origin.ms ?? null)
    this.touch()
    if (!this.turn()) this.changed('feed')
    const watching = this.ctx.getWebSockets('watch')
    if (watching.length) {
      const data = JSON.stringify({ entry: { ...logged, seq: Number(row.seq) }, type: 'entry' } satisfies Chatter)
      for (const socket of watching)
        try {
          socket.send(data)
        } catch {}
    }
    if (!this.watchers.size) return
    const bytes = Relay.encoded({ entry: { ...logged, seq: Number(row.seq) }, type: 'entry' })
    for (const watcher of this.watchers) if (watcher.follow || watcher.relaying) Relay.write(this, watcher, bytes)
  }
}

type Pending = { at: number; parts: Set<Part>; pulse: Store.Row | undefined; timer: ReturnType<typeof setTimeout> | undefined }

const maxWaitMs = Limits.Swarm.maxWaitMs

const coalesceMs = Limits.Swarm.coalesceMs

const viewKeys = new Set(['about', 'failure', 'hands', 'id', 'owner', 'repo', 'run'])

function touched(kv: SyncKvStorage, touch: () => void): SyncKvStorage {
  return {
    delete(key) {
      const deleted = kv.delete(key)
      if (viewKeys.has(key)) touch()
      return deleted
    },
    get: (key) => kv.get(key),
    list: (options) => kv.list(options),
    put(key, value) {
      kv.put(key, value)
      if (viewKeys.has(key)) touch()
    },
  }
}
