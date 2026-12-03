import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import type * as ChatModule from '../../src/worker/Chat.ts'
import type * as DriveModule from '../../src/worker/Drive.ts'
import { applied, limits as kit, load, mutant, pin, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = {
  itemsLeast: 3,
  itemsMost: 90,
  repliesMost: 40,
  doneChance: 0.4,
  deadChance: 0.2,
  agentChance: 0.2,
  secretChance: 0.2,
  plainChance: 0.2,
  stepMs: 1_000,
  page: 1_000,
}

const named = {
  apart: "a reply in a Board item's or agent's thread stays out of the room and the Board thread",
  item: "a reply in an item's thread never becomes a Board item",
  counted: 'each Board item counts the replies in its thread',
  paged: 'paging the Board back reads every finished item once, newest first',
  told: "a turn that takes an item reads its thread, redacted, and no other item's",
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

const verbs = ['Measure', 'Profile', 'Rewrite', 'Bench', 'Port', 'Trace']

const things = ['the tokenizer', 'the kernel', 'the cache', 'the parser', 'the scheduler', 'the allocator']

async function topics(seed: string): Promise<Outcome> {
  const random = rng('topics', seed)
  const { fail, same, violations } = recorder()
  hooked()
  const restore = pin(random, kit.start)
  let now = kit.start
  Date.now = () => now
  let steps = 0
  try {
    const Drive = await load<typeof DriveModule>('src/worker/Drive.ts')
    const Chat = await load<typeof ChatModule>('src/worker/Chat.ts')
    applied()
    const world = host(Drive, Chat)
    const self = world.self
    const sql = world.sql
    Drive.ensure(self)
    const life = Drive.lifecycle(self)
    if (life.state === 'unboarded') {
      fail(named.apart, 'no Board')
      return { steps, violations }
    }
    const root = life.board.root
    const rider = '0x' + 'a'.repeat(40)
    const count = random.int(limits.itemsLeast, limits.itemsMost)
    for (let k = 0; k < count; k++) {
      now += limits.stepMs
      const said = Chat.speak(self, rider as never, random.pick(verbs) + ' ' + random.pick(things) + ' ' + k, [], null, null, { parent: root })
      Drive.human(self, said)
      steps++
    }
    const ids = sql
      .exec('SELECT id FROM board_items ORDER BY id')
      .toArray()
      .map((row) => Number(row['id']))
    for (const id of ids) {
      const state = random.chance(limits.doneChance) ? 'done' : random.chance(limits.deadChance) ? 'dead' : 'open'
      sql.exec('UPDATE board_items SET state = ? WHERE id = ?', state, id)
    }
    const before = ids.length
    const tagged = new Map<string, number[]>()
    const texts = new Map<number, string[]>()
    const replies = random.int(1, limits.repliesMost)
    for (let k = 0; k < replies; k++) {
      now += limits.stepMs
      if (random.chance(limits.plainChance)) {
        Drive.post(self, 'The lead notes step ' + k)
        continue
      }
      const agent = random.chance(limits.agentChance)
      const id = agent ? random.int(1, 9) : random.pick(ids)
      const topic = (agent ? 'agent:' : 'item:') + id
      const secret = random.chance(limits.secretChance)
      const text = random.pick(verbs) + ' ' + random.pick(things) + ' again ' + k + (secret ? ' via https://user:token@code.storage/repo' : '')
      const said = Chat.speak(self, rider as never, text, [], null, null, { node: topic, parent: root })
      tagged.set(topic, [...(tagged.get(topic) ?? []), said.id])
      if (!agent) texts.set(id, [...(texts.get(id) ?? []), text])
      if (Drive.human(self, said) !== undefined) fail(named.item, topic + ' reply ' + said.id + ' became a Board item')
      steps++
    }
    same(named.item, 'Board items after thread replies', Number(sql.exec('SELECT COUNT(*) AS n FROM board_items').one()['n']), before)

    const board = Chat.thread(self, root, { after: 0, limit: limits.page })
    if (board?.replies.some((reply) => reply.node !== undefined)) fail(named.apart, 'the Board thread shows a topic reply')
    const room = Chat.messages(self, { after: 0, limit: limits.page })
    if (room.some((message) => message.parent !== undefined)) fail(named.apart, 'the room shows a thread reply')
    for (const [topic, want] of tagged) {
      const got = Chat.thread(self, root, { after: 0, limit: limits.page, topic })?.replies.map((reply) => reply.id) ?? []
      same(named.apart, topic + ' thread', got, want)
      steps++
    }

    const view = Drive.view(self)
    for (const item of view?.items ?? []) {
      const want = tagged.get('item:' + item.id)?.length ?? 0
      same(named.counted, 'item ' + item.id + ' replies', item.replies ?? 0, want)
    }

    const ended = new Set(
      sql
        .exec("SELECT id FROM board_items WHERE state IN ('done', 'dead')")
        .toArray()
        .map((row) => Number(row['id'])),
    )
    const seen = new Set<number>()
    for (const item of view?.items ?? []) if (ended.has(item.id)) seen.add(item.id)
    let cursor = Math.min(...[...seen], Number.MAX_SAFE_INTEGER)
    for (let page = 0; page < ended.size + 1; page++) {
      const more = Drive.earlier(self, cursor, random.int(1, 7))
      if (!more.length) break
      for (let k = 1; k < more.length; k++) if ((more[k]?.id ?? 0) >= (more[k - 1]?.id ?? 0)) fail(named.paged, 'a page is not newest first')
      for (const item of more) {
        if (item.id >= cursor) fail(named.paged, 'item ' + item.id + ' is not before ' + cursor)
        if (seen.has(item.id)) fail(named.paged, 'item ' + item.id + ' came twice')
        if (!ended.has(item.id)) fail(named.paged, 'item ' + item.id + ' is not finished')
        seen.add(item.id)
      }
      cursor = Math.min(...more.map((item) => item.id))
      steps++
    }
    same(named.paged, 'finished items read', seen.size, ended.size)

    const order = Drive.order(self, { choice: { lost: null, source: 'credit' }, n: 1, now })
    if (!('halt' in order)) {
      const taken = new Set(order.items.map((item) => item.id))
      const lines = order.text.split('\n')
      const heard = (text: string) =>
        lines.some((line) => {
          const said = 'a rider wrote: ' + text
          const at = line.indexOf(said)
          const rest = at < 0 ? null : line.slice(at + said.length)
          return rest === '' || !!rest?.startsWith(' ')
        })
      if (order.text.includes('user:token')) fail(named.told, 'a secret reached the turn')
      for (const [id, list] of texts) {
        const last = list.at(-1)?.replace(/ via https:\/\/\S+/, '') ?? ''
        if (taken.has(id) && !heard(last)) fail(named.told, 'item ' + id + ' was taken without its thread')
        if (!taken.has(id) && list.some((text) => heard(text.replace(/ via https:\/\/\S+/, ''))))
          fail(named.told, 'item ' + id + "'s thread reached a turn that did not take it")
      }
    }
  } catch (error) {
    fail(named.apart, String((error as Error)?.stack ?? error).slice(0, 400))
  } finally {
    restore()
  }
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { topics }

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant('topics.apart', 'src/worker/Chat.ts', 'WHERE parent = ? AND node IS NULL AND id > ?', 'WHERE parent = ? AND id > ?'),
    invariant: named.apart,
    name: 'topics.apart',
    scenario: 'topics',
    seeds,
  },
  {
    flip: mutant(
      'topics.item',
      'src/worker/Drive.ts',
      '|| said.parent === undefined || said.node !== undefined) return undefined',
      '|| said.parent === undefined) return undefined',
    ),
    invariant: named.item,
    name: 'topics.item',
    scenario: 'topics',
    seeds,
  },
  {
    flip: mutant(
      'topics.paged',
      'src/worker/Drive.ts',
      "state IN ('done', 'dead') AND id < ? ORDER BY id DESC",
      "state IN ('done', 'dead') AND id <= ? ORDER BY id DESC",
    ),
    invariant: named.paged,
    name: 'topics.paged',
    scenario: 'topics',
    seeds,
  },
  {
    flip: mutant('topics.told', 'src/worker/Drive.ts', "'a rider wrote: ' + redact(message.text)", "'a rider wrote: ' + message.text"),
    invariant: named.told,
    name: 'topics.told',
    scenario: 'topics',
    seeds,
  },
  {
    flip: mutant(
      'topics.counted',
      'src/worker/Drive.ts',
      "WHERE parent = ? AND node LIKE 'item:%' GROUP BY node",
      "WHERE parent = ? AND node LIKE 'item:1%' GROUP BY node",
    ),
    invariant: named.counted,
    name: 'topics.counted',
    scenario: 'topics',
    seeds,
  },
]
