import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import type * as ChatModule from '../../src/worker/Chat.ts'
import type * as DriveModule from '../../src/worker/Drive.ts'
import type * as FollowModule from '../../src/worker/Follow.ts'
import type * as PeersModule from '../../src/worker/Peers.ts'
import { applied, limits as kit, load, mutant, pin, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = {
  agentsLeast: 2,
  agentsMost: 5,
  itemsLeast: 1,
  itemsMost: 12,
  stepsLeast: 60,
  stepsMost: 240,
  stepMs: 40_000,
  jumpChance: 0.06,
  jumpMs: 25 * 60_000,
  staleChance: 0.15,
  hostChance: 0.05,
  addChance: 0.08,
  nextChance: 0.3,
  mostMost: 3,
  backoffMs: 60 * 60_000,
}

const named = {
  single: 'a Board item has at most one holder, and a connected agent holds at most the number of items it asked for',
  held: 'next lists exactly the items the agent holds, with their leases',
  fence: 'a write with a lease that is not the live one is refused and changes nothing',
  lapse: 'an item whose lease ran out is back on the Board after the next call',
  backoff: 'an agent is not handed an item it handed back within the backoff',
  hosted: 'a hosted turn never takes an item a connected agent holds',
  crewKv: 'the Board crew setting and the subagent name cache never overwrite each other in KV',
}

function hooked() {
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'cloudflare:workers'
        ? { shortCircuit: true, url: 'data:text/javascript,export const waitUntil = () => {}; export class DurableObject {}; export class WorkerEntrypoint {}' }
        : next(specifier, context),
  })
}

type Cursor = { one: () => Record<string, unknown>; toArray: () => Record<string, unknown>[]; [Symbol.iterator]: () => Iterator<Record<string, unknown>> }

function host(Drive: typeof DriveModule, Chat: typeof ChatModule) {
  const db = new DatabaseSync(':memory:')
  db.exec(
    "CREATE TABLE chat (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, author TEXT, text TEXT NOT NULL, mentions TEXT NOT NULL DEFAULT '[]', steer TEXT, artifact TEXT, parent INTEGER, node TEXT, peer TEXT)",
  )
  for (const statement of [...Chat.schema, ...Chat.indexes, ...Drive.schema, ...Drive.indexes]) db.exec(statement)
  const kept = new Map<string, unknown>()
  const sql = {
    exec: (query: string, ...values: unknown[]): Cursor => {
      const rows = db.prepare(query).all(...(values as never[])) as Record<string, unknown>[]
      return {
        one: () => {
          if (rows.length !== 1) throw new Error('one() read ' + rows.length + ' rows: ' + query)
          return rows[0] as Record<string, unknown>
        },
        toArray: () => rows,
        [Symbol.iterator]: () => rows[Symbol.iterator](),
      }
    },
  }
  const kv = {
    delete: (key: string) => kept.delete(key),
    get: (key: string) => (kept.has(key) ? structuredClone(kept.get(key)) : undefined),
    put: (key: string, value: unknown) => void kept.set(key, structuredClone(value)),
  }
  const self = { ctx: { getWebSockets: () => [], storage: { kv, sql } }, env: {}, kv, touch: () => undefined }
  return { self: self as never, sql }
}

type Held = { item: number; lease: string }

const verbs = ['Measure', 'Profile', 'Rewrite', 'Bench', 'Port', 'Trace']

const things = ['the tokenizer', 'the kernel', 'the cache', 'the parser', 'the scheduler', 'the allocator']

async function peers(seed: string): Promise<Outcome> {
  const random = rng('peers', seed)
  const { fail, violations } = recorder()
  hooked()
  const restore = pin(random, kit.start)
  let now = kit.start
  Date.now = () => now
  let steps = 0
  try {
    const Drive = await load<typeof DriveModule>('src/worker/Drive.ts')
    const Chat = await load<typeof ChatModule>('src/worker/Chat.ts')
    const Peers = await load<typeof PeersModule>('src/worker/Peers.ts')
    applied()
    const world = host(Drive, Chat)
    const self = world.self
    const sql = world.sql
    Drive.ensure(self)
    const life = Drive.lifecycle(self)
    if (life.state === 'unboarded') {
      fail(named.single, 'no Board')
      return { steps, violations }
    }
    const root = life.board.root
    const rider = '0x' + 'a'.repeat(40)
    let counter = 0
    const add = (n: number) => {
      for (let k = 0; k < n; k++) {
        now += 1
        const said = Chat.speak(self, rider as never, random.pick(verbs) + ' ' + random.pick(things) + ' ' + ++counter, [], null, null, { parent: root })
        Drive.human(self, said)
      }
    }
    add(random.int(limits.itemsLeast, limits.itemsMost))
    const owners = ['0x' + 'b'.repeat(40), '0x' + 'c'.repeat(40)]
    const agents: { id: number; most: number; owner: string }[] = []
    const count = random.int(limits.agentsLeast, limits.agentsMost)
    for (let k = 0; k < count; k++) {
      const owner = random.pick(owners)
      const made = Peers.connect(self, { model: 'unknown', name: 'agent-' + k, owner }, now)
      if (made.ok) agents.push({ id: made.value.id, most: random.int(1, limits.mostMost), owner })
    }
    const live = new Map<number, Held[]>()
    const dead: (Held & { agent: number; owner: string })[] = []
    const left = new Map<string, number>()
    let turn = 0
    const row = (id: number) => JSON.stringify(sql.exec('SELECT state, holder, lease, until, why FROM board_items WHERE id = ?', id).toArray()[0] ?? null)
    const check = (what: string) => {
      for (const counted of sql.exec("SELECT holder, COUNT(*) AS n FROM board_items WHERE state = 'held' GROUP BY holder").toArray()) {
        const most = agents.find((one) => one.id === Number(counted['holder']))?.most ?? 0
        if (Number(counted['n']) > most)
          fail(named.single, what + ': agent ' + String(counted['holder']) + ' holds ' + String(counted['n']) + ' items, more than ' + most)
      }
      const odd = Number(
        sql.exec("SELECT COUNT(*) AS n FROM board_items WHERE (state = 'held') != (holder IS NOT NULL AND lease IS NOT NULL AND until IS NOT NULL)").one()['n'],
      )
      if (odd) fail(named.single, what + ': ' + odd + ' items hold a lease out of the held state')
      const stale = Number(sql.exec("SELECT COUNT(*) AS n FROM board_items WHERE state = 'held' AND until <= ?", now).one()['n'])
      if (stale) fail(named.lapse, what + ': ' + stale + ' items still held past their lease')
    }
    const lapsed = () => {
      for (const [agent, list] of live) {
        const kept = list.filter((held) => {
          const state = sql.exec('SELECT state, holder, lease FROM board_items WHERE id = ?', held.item).toArray()[0]
          const still = Boolean(state && state['state'] === 'held' && Number(state['holder']) === agent && state['lease'] === held.lease)
          if (!still) dead.push({ ...held, agent, owner: agents.find((one) => one.id === agent)?.owner ?? '' })
          return still
        })
        live.set(agent, kept)
      }
    }
    const total = random.int(limits.stepsLeast, limits.stepsMost)
    for (; steps < total; steps++) {
      now += random.chance(limits.jumpChance) ? limits.jumpMs : random.int(1, limits.stepMs)
      if (random.chance(limits.addChance)) add(1)
      if (random.chance(limits.hostChance)) {
        turn += 1
        Drive.lapse(self, now)
        const held = new Set(
          sql
            .exec("SELECT id FROM board_items WHERE state = 'held'")
            .toArray()
            .map((one) => Number(one['id'])),
        )
        const order = Drive.order(self, { choice: { lost: null, source: 'credit' }, n: turn, now })
        if (!('halt' in order))
          for (const item of order.items) if (held.has(item.id)) fail(named.hosted, 'turn ' + turn + ' took item ' + item.id + ', which an agent holds')
        Drive.ended(self, { creator: null, errors: [], message: null, n: turn, now, status: 'cancelled', text: '' })
        lapsed()
        check('hosted turn')
        continue
      }
      const one = random.pick(agents)
      if (!one) break
      if (dead.length && random.chance(limits.staleChance)) {
        const old = random.pick(dead)
        const before = row(old.item)
        const lease = { agent: old.agent, item: old.item, lease: old.lease, owner: old.owner }
        const kind = random.int(0, 2)
        const answer =
          kind === 0
            ? Peers.beat(self, lease, now)
            : kind === 1
              ? Peers.submit(self, { ...lease, next: [], result: 'stale' }, now)
              : Peers.release(self, { ...lease, note: '', reason: 'other' }, now)
        const after = row(old.item)
        const was = JSON.parse(before) as Record<string, unknown> | null
        const is = JSON.parse(after) as Record<string, unknown> | null
        if (answer.ok) fail(named.fence, 'a stale lease on item ' + old.item + ' by agent ' + old.agent + ' was accepted')
        else if (before !== after && was?.['state'] === 'held' && is?.['state'] === 'held') fail(named.fence, 'a refused stale write changed item ' + old.item)
        lapsed()
        check('stale write')
        continue
      }
      const list = live.get(one.id) ?? []
      const mine = list.length ? random.pick(list) : undefined
      const drop = (item: number) =>
        live.set(
          one.id,
          (live.get(one.id) ?? []).filter((held) => held.item !== item),
        )
      const pick = random.int(0, 9)
      if (!mine || random.chance(limits.nextChance)) {
        const holders = new Map(
          sql
            .exec("SELECT id, holder FROM board_items WHERE state = 'held' AND until > ?", now)
            .toArray()
            .map((held) => [Number(held['id']), Number(held['holder'])] as const),
        )
        const taken = Peers.next(self, { agent: one.id, most: one.most, owner: one.owner }, now)
        if (taken.ok) {
          const listed = taken.value.held
            .map((held) => held.item + ':' + held.lease)
            .sort()
            .join(',')
          const actual = sql
            .exec("SELECT id, lease FROM board_items WHERE state = 'held' AND holder = ?", one.id)
            .toArray()
            .map((held) => String(held['id']) + ':' + String(held['lease']))
            .sort()
            .join(',')
          if (listed !== actual) fail(named.held, 'agent ' + one.id + ' was told it holds [' + listed + '] but holds [' + actual + ']')
        }
        if (taken.ok && taken.value.item) {
          const holder = holders.get(taken.value.item.id)
          if (holder !== undefined && holder !== one.id)
            fail(named.single, 'agent ' + one.id + ' took item ' + taken.value.item.id + ', which agent ' + holder + ' holds')
          const item = taken.value.item.id
          const back = left.get(one.id + ':' + item)
          const had = list.some((held) => held.item === item)
          if (back !== undefined && now - back < limits.backoffMs && !had)
            fail(named.backoff, 'agent ' + one.id + ' got item ' + item + ' back ' + (now - back) + ' ms after handing it back')
          if (!had) live.set(one.id, [...list, { item, lease: taken.value.lease }])
        }
      } else if (pick < 4) Peers.beat(self, { agent: one.id, item: mine.item, lease: mine.lease, owner: one.owner }, now)
      else if (pick < 7) Peers.speak(self, { agent: one.id, item: mine.item, lease: mine.lease, owner: one.owner, text: 'progress ' + steps }, now)
      else if (pick < 8) {
        const done = Peers.submit(
          self,
          {
            agent: one.id,
            item: mine.item,
            lease: mine.lease,
            next: random.chance(limits.addChance) ? ['Follow up ' + steps] : [],
            owner: one.owner,
            result: 'Result ' + steps,
          },
          now,
        )
        if (done.ok) {
          drop(mine.item)
          dead.push({ ...mine, agent: one.id, owner: one.owner })
        }
      } else {
        const gone = Peers.release(self, { agent: one.id, item: mine.item, lease: mine.lease, note: 'stuck', owner: one.owner, reason: 'stuck' }, now)
        if (gone.ok) {
          drop(mine.item)
          for (const key of [...left.keys()]) if (key.endsWith(':' + mine.item)) left.delete(key)
          left.set(one.id + ':' + mine.item, now)
          dead.push({ ...mine, agent: one.id, owner: one.owner })
        }
      }
      lapsed()
      check('step ' + steps)
    }
    Drive.view(self)
  } catch (error) {
    fail(named.single, String((error as Error)?.stack ?? error).slice(0, 400))
  } finally {
    restore()
  }
  return { steps, violations }
}

async function crewKv(seed: string): Promise<Outcome> {
  const random = rng('peers', 'crew-kv', seed)
  const { fail, violations } = recorder()
  hooked()
  const restore = pin(random, kit.start)
  let steps = 0
  try {
    const Chat = await load<typeof ChatModule>('src/worker/Chat.ts')
    const Drive = await load<typeof DriveModule>('src/worker/Drive.ts')
    const Follow = await load<typeof FollowModule>('src/worker/Follow.ts')
    const Peers = await load<typeof PeersModule>('src/worker/Peers.ts')
    applied()
    const world = host(Drive, Chat)
    const self = world.self as unknown as Record<string, unknown>
    self['agent'] = () => ({ id: 'agt_1' })
    self['changed'] = () => undefined
    self['log'] = () => undefined
    self['watchers'] = new Set()
    self['ring'] = { bytes: 0, frames: [] }
    const chosen = random.pick(['hosted', 'connected'] as const)
    Peers.crew(world.self, chosen)
    steps++
    if (Drive.crew(world.self) !== chosen) fail(named.crewKv, 'Drive.crew read ' + Drive.crew(world.self) + ' right after setting ' + chosen)
    Follow.digest(
      world.self,
      {
        created_at: kit.start,
        event: {
          root_session_id: 'agt_1',
          source: 'subagent',
          update: { agent: { id: 7, role: 'researcher' }, id: 7, type: 'added' },
        },
        request_id: 'turn_1',
        seq: 1,
      } as never,
      'turn_1',
    )
    steps++
    if (Drive.crew(world.self) !== chosen) fail(named.crewKv, 'subagent digest overwrote Drive.crew from ' + chosen + ' to ' + Drive.crew(world.self))
    const deltas = Follow.deltas(
      world.self,
      {
        event: {
          root_session_id: 'agt_1',
          source: 'subagent',
          update: { event: { payload: { item_id: 'm1', text: 'hi' }, type: 'assistant.delta' }, id: 7, type: 'event' },
        },
        seq: 2,
      } as never,
      'agt_1',
    )
    steps++
    if (!deltas.length || deltas[0]?.type !== 'delta' || !deltas[0].who) fail(named.crewKv, 'subagent delta lost its name: ' + JSON.stringify(deltas))
    const nextCrew = chosen === 'hosted' ? 'connected' : 'hosted'
    Peers.crew(world.self, nextCrew)
    steps++
    if (Drive.crew(world.self) !== nextCrew) fail(named.crewKv, 'Drive.crew failed to update to ' + nextCrew)
    if (!Follow.crewed(world.self).names['agt_1:7'])
      fail(named.crewKv, 'Peers.crew overwrote Follow.crewed names: ' + JSON.stringify(Follow.crewed(world.self)))
  } catch (error) {
    fail(named.crewKv, String((error as Error)?.stack ?? error).slice(0, 400))
  } finally {
    restore()
  }
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { peers, peers_crew: crewKv }

const seeds = ['1', '2', '3', '4', '5', '6']

export const canaries: Canary[] = [
  {
    flip: mutant('peers.fence', 'src/worker/Peers.ts', 'if (guards.fence && !live)', "if (guards.fence && item.state !== 'held')"),
    invariant: named.fence,
    name: 'peers.fence',
    scenario: 'peers',
    seeds,
  },
  {
    flip: mutant(
      'peers.single',
      'src/worker/Peers.ts',
      'if (guards.single && first && first.lease && mine.length >= most)',
      'if (!guards.single && first && first.lease && mine.length >= most)',
    ),
    invariant: named.single,
    name: 'peers.single',
    scenario: 'peers',
    seeds,
  },
  {
    flip: mutant(
      'peers.held',
      'src/worker/Peers.ts',
      'const held = [...holding(mine), { item: Number(pick.id), lease, until }]',
      'const held = [...holding(mine)]',
    ),
    invariant: named.held,
    name: 'peers.held',
    scenario: 'peers',
    seeds,
  },
  {
    flip: mutant('peers.backoff', 'src/worker/Peers.ts', 'guards.backoff ? 1 : 0', 'guards.backoff ? 0 : 0'),
    invariant: named.backoff,
    name: 'peers.backoff',
    scenario: 'peers',
    seeds,
  },
  {
    flip: mutant(
      'peers.lapse',
      'src/worker/Peers.ts',
      'if (guards.lapse) Drive.lapse(self, now)\n  const found = agent(self, input.agent, input.owner)\n  if (!found.ok) return found\n  const { one, top }',
      'const found = agent(self, input.agent, input.owner)\n  if (!found.ok) return found\n  const { one, top }',
    ),
    invariant: named.lapse,
    name: 'peers.lapse',
    scenario: 'peers',
    seeds,
  },
  {
    flip: mutant('peers.crew.kv', 'src/worker/Peers.ts', "self.kv.put('board:crew', value)", "self.kv.put('crew', value)"),
    invariant: named.crewKv,
    name: 'peers.crew.kv',
    scenario: 'peers_crew',
    seeds: ['1', '2', '3'],
  },
]
