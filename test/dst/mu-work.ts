import { registerHooks } from 'node:module'
import type * as DriveModule from '../../src/worker/Drive.ts'
import type * as OperationsModule from '../../src/worker/Operations.ts'
import type * as RunModule from '../run.ts'
import type * as SiteModule from '../../src/worker/site.ts'
import type * as WorkModule from '../../src/web/work.ts'
import type * as Shared from '../../src/shared/Drive.ts'
import * as Limits from '../../src/shared/Limits.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = {
  itemsLeast: 1,
  itemsMost: 6,
  ringsLeast: 12,
  ringsMost: 30,
  ringMostSeconds: 90,
  stepsMost: 4,
  looseChance: 0.4,
  addChance: 0.3,
  doneChance: 0.6,
  deadChance: 0.2,
  wordsRounds: 300,
  wordsItemsMost: 8,
  turnsMost: 5,
}

const named = {
  steps: "an item's steps are every step the AI took in the turn that worked it",
  only: "an item's steps hold no step from before or after its turn",
  web: "the web reads an item's steps through the site exactly as the API serves them",
  words:
    'an item says it is being worked only while a turn or an agent has it, shows steps exactly when a turn worked it, and names the other items of that turn',
}

function hooked() {
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'cloudflare:workers'
        ? { shortCircuit: true, url: 'data:text/javascript,export const waitUntil = () => {}; export class DurableObject {}; export class WorkerEntrypoint {}' }
        : next(specifier, context),
  })
}

function judged(Work: typeof WorkModule, item: Shared.Item, items: readonly Shared.Item[], fail: (invariant: string, detail: string) => void) {
  const work = Work.of(item, items)
  const said = Work.said(work)
  const working = /working on it now|is working on it/.test(said)
  if (working !== (item.state === 'flying' || item.state === 'held')) fail(named.words, '#' + item.id + ' is ' + item.state + ' and says: ' + said)
  if ((work.at === 'turn') !== (item.turn !== null && item.state !== 'open' && item.state !== 'held'))
    fail(named.words, '#' + item.id + ' turn ' + item.turn + ' shows ' + work.at)
  if (work.at === 'turn') {
    const others = items.filter((other) => other.id !== item.id && other.turn === item.turn).map((other) => other.id)
    if (work.with.includes(item.id)) fail(named.words, '#' + item.id + ' names itself among ' + work.with.join(','))
    if (others.join() !== work.with.join())
      fail(named.words, '#' + item.id + ' names ' + work.with.join(',') + ' but turn ' + item.turn + ' also worked ' + others.join(','))
    for (const id of work.with) if (!said.includes('#' + id)) fail(named.words, '#' + item.id + ' does not say #' + id)
  }
}

async function words(seed: string): Promise<Outcome> {
  const random = rng('work', 'words', seed)
  const { fail, violations } = recorder()
  const Work = await load<typeof WorkModule>('src/web/work.ts')
  applied()
  const states: Shared.ItemState[] = ['open', 'flying', 'held', 'done', 'dead']
  let steps = 0
  for (let round = 0; round < limits.wordsRounds; round++) {
    const items: Shared.Item[] = Array.from({ length: random.int(1, limits.wordsItemsMost) }, (_, k) => {
      const state = random.pick(states)
      const turn = state === 'open' || state === 'held' || (state !== 'flying' && random.chance(limits.looseChance)) ? null : random.int(1, limits.turnsMost)
      return {
        at: k,
        id: k + 1,
        message: null,
        source: random.pick(['human', 'lead', 'agent'] as const),
        state,
        title: 'Item ' + (k + 1),
        turn,
        why: null,
        ...(state === 'held' ? { holder: { agent: 1, name: 'peer', until: 1 } } : {}),
      }
    })
    for (const item of items) {
      steps++
      judged(Work, item, items, fail)
    }
  }
  return { steps, violations }
}

async function world(seed: string): Promise<Outcome> {
  const random = rng('work', 'world', seed)
  const { fail, violations } = recorder()
  hooked()
  let steps = 0
  const Run = await load<typeof RunModule>('test/run.ts')
  const Operations = await load<typeof OperationsModule>('src/worker/Operations.ts')
  const Drive = await load<typeof DriveModule>('src/worker/Drive.ts')
  const Work = await load<typeof WorkModule>('src/web/work.ts')
  const site = (await load<typeof SiteModule>('src/worker/site.ts')).default
  applied()
  const owned = new Map<number, number[]>()
  const loose: number[] = []
  const asked = new Map<string, number[]>()
  let made = 0
  const w = Run.world(async (request, url) => {
    if (url.pathname === '/v1/agents/agt_1/turns' && request.method === 'POST') {
      const body = (await request.clone().json()) as Record<string, unknown>
      const id = String(body['id'])
      asked.set(
        id,
        [...JSON.stringify(body).matchAll(/\\n#(\d+)/g)].map((found) => Number(found[1])),
      )
      return Response.json({ request_id: id, status: 'queued' })
    }
    const turned = /^\/v1\/agents\/agt_1\/turns\/([^/]+)$/.exec(url.pathname)
    if (turned) {
      step('tool')
      for (let k = random.int(0, limits.stepsMost); k > 0; k--) step(random.pick(['tool', 'output', 'thinking', 'message'] as const))
      const lines = (asked.get(turned[1] ?? '') ?? []).flatMap((id) =>
        random.chance(limits.doneChance) ? ['Done: #' + id] : random.chance(limits.deadChance) ? ['Dead end: #' + id + ' it cannot work'] : [],
      )
      return Response.json({ ok: { message: ['Worked on it.', ...lines].join('\n') }, request_id: turned[1], status: 'completed' })
    }
    return undefined
  })
  const step = (kind: 'tool' | 'output' | 'thinking' | 'message' | 'status') => {
    const running = w.sql.exec("SELECT n FROM turns WHERE status = 'running' ORDER BY n DESC LIMIT 1").toArray()[0]
    w.swarm.log(kind, 'step ' + ++made)
    const seq = Number(w.sql.exec('SELECT MAX(seq) AS seq FROM feed').one()?.['seq'])
    if (running) owned.set(Number(running['n']), [...(owned.get(Number(running['n'])) ?? []), seq])
    else loose.push(seq)
  }
  const add = () => Drive.insert(w.swarm, { message: null, source: random.pick(['human', 'lead'] as const), title: 'Port module ' + ++made })
  try {
    ;(w.env as unknown as Record<string, unknown>)['SWARMS'] = { get: () => w.swarm, idFromName: (name: string) => name }
    await w.seed()
    const db = w.env.DB as unknown as Record<string, unknown>
    db['withSession'] = () => db
    Drive.ensure(w.swarm)
    for (let k = random.int(limits.itemsLeast, limits.itemsMost); k > 0; k--) add()
    const rings = random.int(limits.ringsLeast, limits.ringsMost)
    for (let k = 0; k < rings; k++) {
      steps++
      w.pass(random.int(1, limits.ringMostSeconds) * 1000)
      if (random.chance(limits.looseChance)) step('status')
      if (random.chance(limits.addChance)) add()
      await w.ring()
    }
    const turns = w.sql
      .exec('SELECT n FROM turns ORDER BY n')
      .toArray()
      .map((row) => Number(row['n']))
    if (!turns.length) fail(named.steps, 'no turn ran in ' + rings + ' rings')
    const pages = new Map<number, Set<number>>()
    for (const n of turns) {
      const page = await Operations.feed(w.env, { after: '0', limit: String(Limits.Operations.pageMost), swarm: Run.id, turn: String(n) } as never)
      if (!page.ok) {
        fail(named.steps, 'turn ' + n + ' steps did not load: ' + JSON.stringify(page).slice(0, 200))
        continue
      }
      pages.set(n, new Set(page.value.entries.map((entry) => entry.seq)))
      const read = await site.fetch(
        new Request('https://swarms.test/api/swarms/' + Run.id + '/feed?after=0&limit=' + Limits.Operations.pageMost + '&turn=' + n),
        w.env,
        { passThroughOnException() {}, props: {}, waitUntil() {} } as never,
      )
      const got = read.ok ? ((await read.json()) as { entries: { seq: number }[] }).entries.map((entry) => entry.seq) : null
      const want = page.value.entries.map((entry) => entry.seq)
      if (got === null) fail(named.web, 'the site answered ' + read.status + ' for turn ' + n + ': ' + (await read.clone().text()).slice(0, 300))
      else if (got.join() !== want.join()) fail(named.web, 'turn ' + n + ' reads ' + got.length + ' steps on the site and ' + want.length + ' from the API')
    }
    for (const [n, seqs] of owned)
      for (const seq of seqs) if (!pages.get(n)?.has(seq)) fail(named.steps, 'turn ' + n + ' took step ' + seq + ' but its items do not show it')
    for (const [n, shown] of pages) {
      for (const seq of shown) {
        const other = [...owned].find(([m, seqs]) => m !== n && seqs.includes(seq))
        if (other) fail(named.only, 'turn ' + n + ' shows step ' + seq + ' from turn ' + other[0])
        if (loose.includes(seq)) fail(named.only, 'turn ' + n + ' shows step ' + seq + ', taken while no turn ran')
      }
    }
    const shown = await Operations.detail(w.env, { swarm: Run.id }, false)
    const items = shown.ok ? (shown.value.board?.items ?? []) : []
    if (!shown.ok) fail(named.words, 'the swarm page did not load: ' + JSON.stringify(shown).slice(0, 200))
    if (!items.some((item) => item.turn !== null && item.state !== 'flying')) fail(named.words, 'no turn finished an item in ' + rings + ' rings')
    for (const item of items) {
      judged(Work, item, items, fail)
      if (item.turn !== null && !pages.has(item.turn)) fail(named.steps, '#' + item.id + ' names turn ' + item.turn + ', which has no steps page')
    }
  } catch (error) {
    fail(named.steps, String((error as Error)?.stack ?? error).slice(0, 400))
  } finally {
    w.restore()
  }
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { work_words: words, work_world: world }

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant(
      'work.web',
      'src/worker/site.ts',
      "{ ...c.req.query(), swarm: c.req.param('id') })",
      "{ ...c.req.query(), turn: undefined, swarm: c.req.param('id') })",
    ),
    invariant: named.web,
    name: 'work.web',
    scenario: 'work_world',
    seeds,
  },
  {
    flip: mutant('work.only', 'src/worker/Feed.ts', '  return { from, to }\n', '  return { from, to: null }\n'),
    invariant: named.only,
    name: 'work.only',
    scenario: 'work_world',
    seeds,
  },
  {
    flip: mutant(
      'work.steps',
      'src/worker/Turns.ts',
      'commits = ?, feed_to = (SELECT COALESCE(MAX(seq), 0) FROM feed) WHERE n = ?',
      'commits = ?, feed_from = (SELECT COALESCE(MAX(seq), 0) FROM feed), feed_to = (SELECT COALESCE(MAX(seq), 0) FROM feed) WHERE n = ?',
    ),
    invariant: named.steps,
    name: 'work.steps',
    scenario: 'work_world',
    seeds,
  },
  {
    flip: mutant(
      'work.passed',
      'src/worker/Operations.ts',
      'limit: query.limit,\n    turn: query.turn,\n    who: query.who,',
      'limit: query.limit,\n    who: query.who,',
    ),
    invariant: named.only,
    name: 'work.passed',
    scenario: 'work_world',
    seeds,
  },
  {
    flip: mutant('work.live', 'src/web/work.ts', "live: item.state === 'flying'", "live: item.state !== 'dead'"),
    invariant: named.words,
    name: 'work.live',
    scenario: 'work_words',
    seeds,
  },
  {
    flip: mutant('work.with', 'src/web/work.ts', 'other.id !== item.id && other.turn === n', 'other.turn === n'),
    invariant: named.words,
    name: 'work.with',
    scenario: 'work_words',
    seeds,
  },
]
