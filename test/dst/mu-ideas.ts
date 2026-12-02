import { DatabaseSync } from 'node:sqlite'
import type * as M1 from '../run.ts'
import type * as AskModule from '../../src/shared/Ask.ts'
import type * as LobbyModule from '../../src/worker/Lobby.ts'
import type * as OperationsModule from '../../src/worker/Operations.ts'
import type * as StoreModule from '../../src/worker/Store.ts'
import * as Limits from '../../src/shared/Limits.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

const limits = {
  swarmsLeast: 2,
  swarmsMost: 8,
  archivedChance: 0.3,
  asksMost: 30,
  garbageChance: 0.15,
  downChance: 0.1,
  strangerChance: 0.3,
  askersMost: 3,
  pickMost: 4,
}

const words = ['rust', 'json', 'proof', 'battery', 'protein', 'compiler', 'kernel', 'solar']

async function ideas(seed: string): Promise<Outcome> {
  const random = rng('ideas', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  const { world } = await load<typeof M1>('test/run.ts')
  const { Lobby } = await load<typeof LobbyModule>('src/worker/Lobby.ts')
  const Operations = await load<typeof OperationsModule>('src/worker/Operations.ts')
  const Store = await load<typeof StoreModule>('src/worker/Store.ts')
  const Ask = await load<typeof AskModule>('src/shared/Ask.ts')
  applied()

  const db = new DatabaseSync(':memory:')
  const kv = new Map<string, unknown>()
  const sql = {
    exec(query: string, ...values: unknown[]) {
      const statement = db.prepare(query)
      const rows = statement.columns().length ? statement.all(...(values as never[])).map((row) => ({ ...row })) : (statement.run(...(values as never[])), [])
      return { one: () => rows[0], toArray: () => rows }
    },
  }
  const ctx = {
    getWebSockets: () => [],
    setWebSocketAutoResponse: () => undefined,
    storage: {
      kv: { delete: (key: string) => kv.delete(key), get: (key: string) => kv.get(key), put: (key: string, value: unknown) => void kv.set(key, value) },
      sql,
    },
  }
  let mode: 'good' | 'garbage' | 'down' = 'good'
  let offered: string[] = []
  const w = world(async (request, url) => {
    if (url.pathname !== '/v1/chat/completions') return undefined
    if (mode === 'down') return new Response('down', { status: 503 })
    const body = (await request.json()) as { messages: { content: string }[] }
    const seen = [...(body.messages.at(-1)?.content ?? '').matchAll(/"id":"([^"]+)"/g)].map((found) => found[1] ?? '')
    const picks = Array.from({ length: random.int(0, limits.pickMost) }, () => random.pick([...seen, ...offered]))
    const content =
      mode === 'garbage'
        ? 'Sure! Here are some ideas: build a faster parser.'
        : JSON.stringify({
            ideas: [{ goal: 'A parser that beats simdjson, checked on the suite.', title: 'Parse JSON faster' }],
            matches: picks.slice(0, Limits.Ideas.matchesMost),
            reply: 'Here is what I found.',
          })
    return Response.json({ choices: [{ message: { content } }] })
  })
  const lobby = new Lobby(ctx as never, w.env)
  ;(w.env as unknown as Record<string, unknown>)['LOBBY'] = { getByName: () => lobby }
  try {
    const count = random.int(limits.swarmsLeast, limits.swarmsMost)
    const ids: string[] = []
    for (let k = 0; k < count; k++) {
      const id = 'sw' + k
      ids.push(id)
      await Store.insert(w.env, {
        creator: null,
        goal: 'Make the ' + random.pick(words) + ' faster',
        id,
        problem: null,
        setup: null,
        steering: 'open',
        title: random.pick(words) + ' ' + k,
      })
      if (random.chance(limits.archivedChance)) await w.env.DB.prepare('update swarms set archived_at = 1 where id = ?').bind(id).run()
    }
    offered = [...ids, 'nope', 'sw-missing']
    const listed = await Operations.list(w.env, {})
    a.ok(listed.ok)
    const known = new Set(Ask.listed(listed.ok ? listed.value : undefined).map((swarm) => swarm.id))

    a.as('ideas.who')
    const nobody = await Operations.ideas(w.env, { text: 'ideas about rust' })
    a.equal(nobody.ok ? 0 : nobody.status, Limits.Http.unauthorized)

    const askers = Array.from({ length: random.int(1, limits.askersMost) }, (_, index) => ('0x' + String(index + 1).repeat(40)) as `0x${string}`)
    const used = new Map<string, number>()
    for (let k = 0; k < limits.asksMost; k++) {
      mode = random.chance(limits.downChance) ? 'down' : random.chance(limits.garbageChance) ? 'garbage' : 'good'
      const stranger = random.chance(limits.strangerChance)
      const who = stranger ? 'ip:203.0.113.' + random.int(1, limits.askersMost) : random.pick(askers).toLowerCase()
      const got = stranger
        ? await Operations.ideas(w.env, { text: 'ideas about ' + random.pick(words) }, undefined, who.slice('ip:'.length))
        : await Operations.ideas(w.env, { text: 'ideas about ' + random.pick(words) }, who as `0x${string}`)
      const before = used.get(who) ?? 0
      a.as('ideas.paced')
      if (before >= Limits.Ideas.perHour) {
        a.equal(got.ok ? '' : got.code, 'rate_limited', who + ' asked past the hourly limit')
        continue
      }
      a.ok(got.ok || got.code !== 'rate_limited', who + ' was limited after ' + before + ' asks')
      used.set(who, before + 1)
      a.as('ideas.shape')
      if (mode !== 'good') a.ok(!got.ok && got.code === 'upstream_failed', mode + ' answered ' + JSON.stringify(got).slice(0, 200))
      else a.ok(got.ok, 'a good answer failed: ' + JSON.stringify(got).slice(0, 200))
      a.as('ideas.known')
      if (got.ok) for (const id of got.value.matches) a.ok(known.has(id), 'matched ' + id + ', not an open swarm')
    }
    w.pass(Limits.Ideas.hourMs)
    a.as('ideas.paced')
    const later = await Operations.ideas(w.env, { text: 'ideas about rust' }, askers[0])
    a.ok(later.ok || later.code !== 'rate_limited', 'still limited an hour later')
  } catch (error) {
    fail('ideas', String((error as Error)?.stack ?? error).slice(0, 400))
  } finally {
    w.restore()
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { ideas }

const seeds = ['1', '2', '3']

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('ideas.known', 'src/worker/Ideas.ts', '.filter((id) => known.has(id))', '.filter((id) => id.length > 0)'),
    invariant: 'ideas.known',
    name: 'ideas.known',
    scenario: 'ideas',
    seeds,
  },
  {
    flip: mutant('ideas.paced', 'src/worker/Lobby.ts', 'if (mine.length >= Limits.Ideas.perHour ||', 'if (mine.length >= Limits.Ideas.perHour * 2 ||'),
    invariant: 'ideas.paced',
    name: 'ideas.paced',
    scenario: 'ideas',
    seeds,
  },
  {
    flip: mutant(
      'ideas.shape',
      'src/worker/Ideas.ts',
      '  } catch {\n    return null\n  }',
      '  } catch {\n    value = { ideas: [], matches: [], reply: body }\n  }',
    ),
    invariant: 'ideas.shape',
    name: 'ideas.shape',
    scenario: 'ideas',
    seeds,
  },
]
