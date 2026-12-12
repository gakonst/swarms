import { registerHooks } from 'node:module'
import type * as M1 from '../../src/worker/Page.ts'
import type * as M2 from '../../src/worker/Watch.ts'
import type * as M3 from '../../src/worker/Edge.ts'
import type * as Run from '../run.ts'
import type * as Site from '../../src/worker/site.ts'
import type * as Operations from '../../src/worker/Operations.ts'
import * as Limits from '../../src/shared/Limits.ts'
import { applied, load, mutant, reload } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

type Stubs = { called: (name: string) => Promise<unknown>; calls: string[]; find: () => Promise<unknown>; trace: string[] }

const stubs =
  (globalThis as unknown as { __edges: Stubs }).__edges ??
  ((globalThis as unknown as { __edges: Stubs }).__edges = { called: async () => null, calls: [], find: async () => null, trace: [] })

const failed = '{ ok: false, status: 500, detail: "down" }'

const modules: Record<string, string> = {
  'cloudflare:workers': 'export const waitUntil = () => {}',
  '#ssr': 'export async function render() { return new ReadableStream({ start(c) { c.close() } }) }',
  './Artifacts.ts': 'export async function read() { return undefined }',
  './Edge.ts': 'export const anonymous = () => true; export async function page() { throw new Error("unused") }',
  './Og.ts': 'export async function warm() {} export async function head() { return undefined }',
  './Operations.ts': ['config', 'list', 'listed', 'general', 'rider', 'updates', 'artifacts', 'progress', 'code', 'team', 'tree', 'node', 'burn', 'proofs']
    .map((name) => 'export async function ' + name + '() { return ' + (name === 'config' ? '{}' : failed) + ' }')
    .concat([
      'export async function branches() { const log = globalThis.__edges.trace; log.push("start"); await Promise.resolve(); log.push("end"); return { ok: true, value: { branches: [{ parent: null, state: "running", who: "solver" }] } } }',
      'export async function traces(env, query) { globalThis.__edges.trace.push(...query.whos); return ' + failed + ' }',
      'export async function detail() { globalThis.__edges.calls.push("detail"); return { ok: false, status: 404, detail: "gone" } }',
      'export async function room() { globalThis.__edges.calls.push("room"); return ' + failed + ' }',
    ])
    .join('\n'),
  './Store.ts': [
    'export function calledRecently(env, name) { return globalThis.__edges.called(name) }',
    'export async function nicknamedRecently() { return null }',
    'export async function find() { const row = await globalThis.__edges.find(); globalThis.__edges.calls.push("found"); return row }',
    'export async function exists() { return true }',
  ].join('\n'),
}

const html = '<!doctype html><html><head><title>x</title></head><body><div id="root"></div></body></html>'

function socket() {
  const listeners = new Map<string, ((event: { data?: unknown }) => void)[]>()
  return {
    accept: () => {},
    addEventListener: (type: string, fn: (event: { data?: unknown }) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    close: () => {},
    fire: (type: string, data?: unknown) => {
      for (const fn of listeners.get(type) ?? []) fn({ data })
    },
    send: () => {},
  }
}

async function edges(seed: string): Promise<Outcome> {
  const random = rng('edges', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  registerHooks({
    resolve(specifier, context, next) {
      const parent = (context.parentURL ?? '').split('?')[0] ?? ''
      const source = parent.endsWith('/src/worker/Page.ts')
        ? modules[specifier]
        : specifier === 'cloudflare:workers' && parent.endsWith('/src/worker/Edge.ts')
          ? modules[specifier]
          : undefined
      return source === undefined ? next(specifier, context) : { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) }
    },
  })
  const Page = await reload<typeof M1>('src/worker/Page.ts', 'edges')
  const Watch = await reload<typeof M2>('src/worker/Watch.ts', 'edges')
  const Edge = await reload<typeof M3>('src/worker/Edge.ts', 'edges')
  const Replica = await load<typeof import('../../src/worker/Replica.ts')>('src/worker/Replica.ts')
  const env = { ASSETS: { fetch: async () => new Response(html) }, SWARMS_URL: 'https://swarms.test' } as unknown as Cloudflare.Env
  const drawn = async (path: string) => {
    const response = await Page.lost(new Request(new URL(path, 'https://swarms.test')), env)
    return { body: await response.text(), status: response.status }
  }
  applied()
  const dstCases: [string, () => Promise<void> | void][] = [
    [
      'a nickname lookup that runs late answers 503 with the plain head, and an unknown name keeps 404 with a tail',
      async () => {
        stubs.called = () => new Promise(() => {})
        const late = await drawn('/pequalsnp')
        a.equal(late.status, 503, 'late')
        a.doesNotMatch(late.body, /Not found|Start a swarm/, 'late head')
        a.match(late.body, /<title>Swarms/, 'late title')
        stubs.called = async () => null
        const free = await drawn(random.chance(0.5) ? '/pequalsnp' : '/pequalsnp/')
        a.equal(free.status, 200, 'unclaimed')
        a.match(free.body, /Start a swarm/, 'unclaimed head')
        const gone = await drawn('/pequalsnp/chat')
        a.equal(gone.status, 404, 'unclaimed with a tail')
        a.match(gone.body, /Not found/, 'unclaimed tail head')
      },
    ],
    [
      'a swarm page starts its detail and room reads before the row lookup lands',
      async () => {
        stubs.calls.splice(0)
        stubs.find = () => new Promise((resolve) => setTimeout(() => resolve(null), random.int(5, 30)))
        await drawn('/s/abc123abc123')
        a.deepEqual(stubs.calls, ['detail', 'room', 'found'])
      },
    ],
    [
      'the traces page reads only the lead before the branch lookup finishes',
      async () => {
        stubs.trace.splice(0)
        stubs.find = async () => ({ form: 'agent' })
        await drawn('/s/abc123abc123/traces')
        a.deepEqual(stubs.trace, ['start', 'agent', 'end'])
      },
    ],
    [
      'only reads of trace and rider pages can use replicas',
      () => {
        for (const path of ['/api/swarms/abc/traces', '/example/traces', '/example/riders', '/s/abc/traces', '/s/abc/riders']) {
          a.ok(Replica.readable('GET', path))
          a.ok(Replica.readable('HEAD', path))
          a.equal(Replica.readable('POST', path), false)
        }
        a.equal(Replica.readable('GET', '/api/swarms/abc/traces/edit'), false)
      },
    ],
    [
      'room signals are parsed: unknown, malformed and wire-closed signals never reach the stream, and newer fields pass',
      () => {
        const wire = socket()
        const heard: M2.Signal[] = []
        const tapped = Watch.tap({ status: 101, webSocket: wire } as unknown as Response, (signal) => void heard.push(signal))
        a.ok(!(tapped instanceof Response), 'tapped')
        const good = [
          { message: { id: 1, text: 'hi' }, mood: 'new', type: 'said' },
          { parts: ['detail'], type: 'changed', version: 'v' },
          { delta: { event: 'ended', node: { id: 'aaaaaaaaaa' }, seq: 3 }, type: 'delta' },
        ]
        const bad = [
          { type: 'nope' },
          { type: 'said' },
          { type: 'closed' },
          { delta: { event: 'ended', node: { id: 'a' }, seq: '3' }, type: 'delta' },
          { parts: 'detail', type: 'changed' },
          7,
          null,
        ]
        const all = [...good.map((one) => JSON.stringify(one)), ...bad.map((one) => JSON.stringify(one)), 'not json', 'pong']
        for (const text of [...all].sort(() => random.next() - 0.5)) wire.fire('message', text)
        a.equal(heard.length, good.length, 'only valid signals')
        a.ok(
          heard.every((one) => one.type !== 'closed'),
          'no closed from the wire',
        )
        a.deepEqual(
          heard.find((one) => one.type === 'said'),
          good[0],
          'newer fields pass',
        )
        wire.fire('close')
        a.equal(heard.at(-1)?.type, 'closed', 'socket close')
        a.equal(Watch.received(JSON.stringify(bad[random.int(0, bad.length - 1)])), undefined, 'received drops')
      },
    ],
    [
      'only listed routes stream: unknown /v1 paths and swarm subpaths have no topic',
      () => {
        const cases: [string, string | undefined, string | undefined][] = [
          ['/v1/constructor', undefined, undefined],
          ['/v1/toString', undefined, undefined],
          ['/v1/nope/deeper', undefined, undefined],
          ['/v1/swarms/s1/picture', undefined, undefined],
          ['/v1/swarms/s1/wat', undefined, undefined],
          ['/v1/swarms/s1/tree/x', undefined, undefined],
          ['/v1/swarms/s1/team/x', undefined, undefined],
          ['/v1/health', 'health', 'lobby'],
          ['/v1/config', 'config', 'lobby'],
          ['/v1/me/ai', 'me', 'lobby'],
          ['/v1/names/foo', 'names', 'lobby'],
          ['/v1/riders/0xabc', 'riders', 'lobby'],
          ['/v1/swarms/s1/answer', 'answer', 'swarm'],
          ['/v1/swarms/s1/updates', 'updates', 'swarm'],
          ['/v1/swarms/s1/chat/12', 'chat', 'swarm'],
          ['/v1/swarms/s1/machines/box/logs', 'machines', 'swarm'],
        ]
        for (const [path, name, scope] of [...cases].sort(() => random.next() - 0.5)) {
          const found = Watch.topic(path)
          a.equal(found?.name, name, path)
          a.equal(found?.scope.kind, scope, path)
        }
      },
    ],
    [
      'a cached entry is fresh, then stale, then expired',
      () => {
        const fresh = random.int(10, 100)
        const stale = fresh + random.int(10, 100)
        const at = random.int(1000, 5000)
        a.equal(Edge.classify(undefined, at, fresh, stale).kind, 'expired', 'none')
        a.equal(Edge.classify({ at }, at + fresh - 1, fresh, stale).kind, 'fresh', 'young')
        a.equal(Edge.classify({ at }, at + fresh, fresh, stale).kind, 'stale', 'old')
        a.equal(Edge.classify({ at }, at + stale - 1, fresh, stale).kind, 'stale', 'older')
        a.equal(Edge.classify({ at }, at + stale, fresh, stale).kind, 'expired', 'gone')
      },
    ],
  ]
  for (const [dstName, dstRun] of [...dstCases].sort(() => random.next() - 0.5)) {
    a.as(dstName)
    try {
      await dstRun()
    } catch (error) {
      fail(dstName, String((error as Error)?.stack ?? error).slice(0, 400))
    }
  }
  return { steps: steps() + checked, violations }
}

const cursor = 'a busy room returns the requested Board cursor and tags the version it served'
const burst = 'warm overlapping reads issue one refresh, but an expired fallback never answers'
const forms = 'warm branches use the settled swarm form without masking missing, tree or archived swarms'
const newer = 'a late refresh cannot overwrite a newer explicit result'
const local = 'a stale L1 hit does not wait for the shared cache'
const warm = 'warm public projections skip D1 and a write invalidates them'
const direct = 'personal, bookmarked and paginated reads never borrow a public projection'

async function hot(seed: string): Promise<Outcome> {
  const random = rng('hot-reads', seed)
  const { holds, same, steps, violations } = recorder()
  const { id, rider, world } = await load<typeof Run>('test/run.ts')
  const Store = await load<typeof import('../../src/worker/Store.ts')>('src/worker/Store.ts')
  const site = (await load<typeof Site>('src/worker/site.ts')).default
  const ops = await load<typeof Operations>('src/worker/Operations.ts')
  const Edge = await load<typeof M3>('src/worker/Edge.ts')
  applied()
  const w = world(() => undefined)
  try {
    await w.seed()
    const db = w.env.DB as unknown as Record<string, unknown>
    db['withSession'] = () => db
    let version = 'old'
    let calls = 0
    let down = false
    const room = {
      chat: async ({ items }: { items: number }) => {
        calls++
        if (down) throw new Error('busy')
        return { items: [items], messages: [], stamp: room.version() }
      },
      version: () => ({ quiet: true, version }),
    }
    ;(w.env as unknown as Record<string, unknown>)['SWARMS'] = { get: () => room, idFromName: (name: string) => name }
    const read = (items: number, tag = '') =>
      site.fetch(new Request('https://swarms.test/api/swarms/' + id + '/chat?items=' + items, { headers: { 'if-none-match': tag } }), w.env, {
        waitUntil() {},
      } as never)
    const items = random.int(2, 100)
    const tag = (await read(items)).headers.get('etag') ?? ''
    await read(items + 1)
    version = 'new'
    down = true
    const fallback = await read(items, tag)
    same(cursor, ((await fallback.json()) as { items: number[] }).items, [items], 'Board items')
    same(cursor, fallback.headers.get('etag'), tag, 'the tag of the fallback')
    down = false
    const recovered = await read(items, fallback.headers.get('etag') ?? '')
    same(cursor, recovered.status, 200, 'the next poll after recovery')
    holds(cursor, recovered.headers.get('etag') !== tag, 'the recovered room kept the old validator')
    calls = 0
    const listen = () => ops.listened(w.env, { items, swarm: id })
    const answers = await Promise.all(Array.from({ length: random.int(3, 20) }, listen))
    holds(
      burst,
      answers.every((one) => one.ok),
      'a warm read failed',
    )
    same(burst, calls, 1, 'overlapping chat RPCs')
    w.pass(Limits.Operations.roomStaleSeconds * 1000)
    down = true
    same(
      burst,
      await listen().then(
        () => 'old',
        () => 'busy',
      ),
      'busy',
      'expired chat',
    )
    const { open } = await load<typeof import('../d1.ts')>('test/d1.ts')
    const data = open()
    const env = { ...w.env, DB: data.env.DB }
    const seedRow = data.sqlite.prepare('insert into swarms (id, title, goal, created_at, updated_at, form) values (?, ?, ?, 1, 1, ?)')
    seedRow.run('plain', 'plain', 'plain', 'agent')
    seedRow.run('tree', 'tree', 'tree', 'tree')
    Edge.put(env, 'branches/plain', [], 60)
    const readBranches = async (swarm: string) => {
      const result = await ops.branches(env, { swarm })
      return result.ok ? Limits.Http.ok : result.status
    }
    same(forms, await readBranches('plain'), Limits.Http.ok, 'cold branch list')
    same(
      forms,
      data.log.map((one) => one.query),
      ['select form from swarms where id = ?'],
      'cold lookup',
    )
    data.log.length = 0
    same(forms, await readBranches('plain'), Limits.Http.ok, 'warm branch list')
    same(forms, data.log.length, 0, 'warm D1 reads')
    same(forms, await readBranches('tree'), Limits.Http.gone, 'tree')
    same(forms, await readBranches('absent'), Limits.Http.missing, 'missing')
    data.sqlite.exec("update swarms set archived_at = 1 where id = 'plain'")
    const stopped = await ops.stop(env, { branch: 1, swarm: 'plain' })
    same(forms, stopped.ok ? Limits.Http.ok : stopped.status, Limits.Http.gone, 'archived write')
    down = false
    const view = w.swarm.view({ feed: 0 })
    const viewed = async () => ({ ...view, stamp: room.version() })
    Object.assign(room, { view: viewed, viewed })
    Object.assign(env.DB, { withSession: () => env.DB })
    const swarm = 'funded'
    await Store.insert(env, { creator: rider, goal: swarm, id: swarm, problem: null, title: swarm })
    const fetch = (path: string, headers: Record<string, string> = {}) =>
      site.fetch(new Request('https://swarms.test/api/swarms/' + swarm + path, { headers }), env, { waitUntil() {} } as never)
    const detail = '?feed=0'
    const chat = '/chat'
    const tags = async () => {
      const shown = await fetch(detail)
      const heard = await fetch(chat)
      return [shown.headers.get('etag') ?? '', heard.headers.get('etag') ?? ''] as const
    }
    const initial = await tags()
    data.log.length = 0
    same(warm, await tags(), initial, 'warm tags')
    same(warm, data.log.length, 0, 'warm D1 reads')
    same(warm, (await fetch(detail, { 'if-none-match': initial[0] })).status, Limits.Http.notModified, 'conditional detail')
    same(warm, (await fetch(chat, { 'if-none-match': initial[1] })).status, Limits.Http.notModified, 'conditional chat')
    same(warm, data.log.length, 0, 'conditional D1 reads')
    await Store.give(env, { amount: '1', channel: null, contributor: rider, id: swarm, note: 'go', note_id: 'go', swarm, token: 'pathusd' })
    const shown = await fetch(detail, { 'if-none-match': initial[0] })
    const heard = await fetch(chat, { 'if-none-match': initial[1] })
    same(warm, shown.status, Limits.Http.ok, 'detail after contribution')
    same(warm, heard.status, Limits.Http.ok, 'chat after contribution')
    if (shown.ok) same(warm, (await shown.json<{ notes: unknown[] }>()).notes.length, 1, 'new note')
    if (heard.ok) same(warm, (await heard.json<{ members: unknown[] }>()).members.length, 1, 'new member')
    await Store.rename(env, rider, 'ada')
    const named = await tags()
    same(warm, (await fetch(detail)).status, Limits.Http.ok, 'detail after rename')
    same(warm, (await (await fetch(detail)).json<{ handles: Record<string, string> }>()).handles?.[rider], 'ada', 'roster handle')
    same(warm, (await (await fetch(chat)).json<{ members: { handle: string }[] }>()).members[0]?.handle, 'ada', 'chat handle')
    data.sqlite.exec("update names set name = 'grace'")
    const marked = { 'x-d1-bookmark': '01234567-01234567-01234567-01234567' }
    const booked = await fetch(detail, { ...marked, 'if-none-match': named[0] })
    same(direct, booked.status, Limits.Http.ok, 'bookmarked detail')
    if (booked.ok) same(direct, (await booked.json<{ handles: Record<string, string> }>()).handles[rider], 'grace', 'bookmarked handle')
    const heardAgain = await fetch(chat, { ...marked, 'if-none-match': named[1] })
    same(direct, heardAgain.status, Limits.Http.ok, 'bookmarked chat')
    if (heardAgain.ok) same(direct, (await heardAgain.json<{ members: { handle: string }[] }>()).members[0]?.handle, 'grace', 'bookmarked member')
    const own = await ops.room(env, { swarm }, rider)
    same(direct, own.ok && own.value.me?.handle, 'grace', 'signed in')
    const page = await ops.room(env, { after: 1, swarm })
    same(direct, page.ok && page.value.members[0]?.handle, 'grace', 'paginated')
    data.sqlite.close()
    const key = 'branches/' + id
    Edge.put(w.env, key, 'old', 60)
    w.pass(2500)
    const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
    const shared = caches.default.match
    let matched = false
    caches.default.match = async () => {
      await tick()
      matched = true
      return undefined
    }
    const stale = await Edge.cached(
      w.env,
      key,
      1,
      async () => {
        Edge.put(w.env, key, 'new', 60)
        return 'late'
      },
      60,
      100,
    )
    same(local, [stale, matched], ['old', false], 'before the shared cache responds')
    await tick()
    caches.default.match = shared
    same(local, matched, true, 'background cache lookup')
    same(newer, await Edge.cached(w.env, key, 1, async () => 'miss', 60), 'new', 'after refresh')
  } finally {
    w.restore()
  }
  return { steps: steps(), violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { edges, 'hot-reads': hot }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('edge.warm', 'src/worker/Operations.ts', 'cacheable && query.items === undefined', 'false'),
    invariant: warm,
    name: 'edge.warm',
    scenario: 'hot-reads',
    seeds: ['1'],
  },
  {
    flip: mutant('edge.direct', 'src/worker/Operations.ts', 'anonymous && !address && query.after === 0', 'anonymous && query.after === 0'),
    invariant: direct,
    name: 'edge.direct',
    scenario: 'hot-reads',
    seeds: ['1'],
  },
  {
    flip: mutant(
      'edge.local',
      'src/worker/Edge.ts',
      "if (near.kind === 'expired') await consult()",
      "if (near.kind === 'expired' || seconds > 0) await consult()",
    ),
    invariant: local,
    name: 'edge.local',
    scenario: 'hot-reads',
    seeds: ['1'],
  },
  {
    flip: mutant('edge.form', 'src/worker/Store.ts', 'const cached = known.get(id)', 'const cached = undefined'),
    invariant: forms,
    name: 'edge.form',
    scenario: 'hot-reads',
    seeds: ['1'],
  },
  {
    flip: mutant('edge.trace', 'src/worker/Page.ts', "whos: ['agent']", "whos: ['agent', 'solver']"),
    invariant: 'the traces page reads only the lead before the branch lookup finishes',
    name: 'edge.trace',
    scenario: 'edges',
    seeds: ['1'],
  },
  {
    flip: mutant('edge.replica', 'src/worker/Replica.ts', "'/about', '/traces', '/riders'", "'/about'"),
    invariant: 'only reads of trace and rider pages can use replicas',
    name: 'edge.replica',
    scenario: 'edges',
    seeds: ['1'],
  },
  {
    flip: mutant('edge.cursor', 'src/worker/Operations.ts', 'query.items ?? 0', 'query.items ? 1 : 0'),
    invariant: cursor,
    name: 'edge.cursor',
    scenario: 'hot-reads',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('edge.validator', 'src/worker/site.ts', 'heard.value.stamp.quiet ? Edge.tag', 'heard.value.stamp.quiet ? early || Edge.tag'),
    invariant: cursor,
    name: 'edge.validator',
    scenario: 'hot-reads',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('edge.burst', 'src/worker/Edge.ts', 'const token = refreshing.set(key, Symbol())', 'const token = Symbol()'),
    invariant: burst,
    name: 'edge.burst',
    scenario: 'hot-reads',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('edge.expiry', 'src/worker/Edge.ts', 'const staleMs = stale * 1000', 'const staleMs = limits.edge.ms'),
    invariant: burst,
    name: 'edge.expiry',
    scenario: 'hot-reads',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('edge.newer', 'src/worker/Edge.ts', 'if (!current || current === before)', 'if (true)'),
    invariant: newer,
    name: 'edge.newer',
    scenario: 'hot-reads',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('edge.late', 'src/worker/Page.ts', "if (found === undefined) return { at: 'late' }", "if (found === undefined) return { at: 'unclaimed' }"),
    invariant: 'a nickname lookup that runs late answers 503 with the plain head, and an unknown name keeps 404 with a tail',
    name: 'edge.late',
    scenario: 'edges',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant(
      'edge.signal',
      'src/worker/Watch.ts',
      'return parsed.success ? (parsed.data as Signal) : undefined',
      'return parsed.success ? (parsed.data as Signal) : (raw as Signal)',
    ),
    invariant: 'room signals are parsed: unknown, malformed and wire-closed signals never reach the stream, and newer fields pass',
    name: 'edge.signal',
    scenario: 'edges',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant(
      'edge.topic',
      'src/worker/Watch.ts',
      "if (first === undefined || !lobbied.test(parts.slice(1).join('/'))) return undefined",
      'if (first === undefined) return undefined',
    ),
    invariant: 'only listed routes stream: unknown /v1 paths and swarm subpaths have no topic',
    name: 'edge.topic',
    scenario: 'edges',
    seeds: ['1', '2', '3'],
  },
]
