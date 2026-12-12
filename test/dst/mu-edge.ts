import { registerHooks } from 'node:module'
import type * as M1 from '../../src/worker/Page.ts'
import type * as M2 from '../../src/worker/Watch.ts'
import type * as M3 from '../../src/worker/Edge.ts'
import { applied, mutant, reload } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

type Stubs = { called: (name: string) => Promise<unknown>; calls: string[]; find: () => Promise<unknown> }

const stubs =
  (globalThis as unknown as { __edges: Stubs }).__edges ??
  ((globalThis as unknown as { __edges: Stubs }).__edges = { called: async () => null, calls: [], find: async () => null })

const failed = '{ ok: false, status: 500, detail: "down" }'

const modules: Record<string, string> = {
  'cloudflare:workers': 'export const waitUntil = () => {}',
  '#ssr': 'export async function render() { return new ReadableStream({ start(c) { c.close() } }) }',
  './Artifacts.ts': 'export async function read() { return undefined }',
  './Edge.ts': 'export async function page() { throw new Error("unused") }',
  './Og.ts': 'export async function warm() {} export async function head() { return undefined }',
  './Operations.ts': [
    'config',
    'list',
    'listed',
    'general',
    'rider',
    'updates',
    'artifacts',
    'branches',
    'progress',
    'code',
    'traces',
    'team',
    'tree',
    'node',
    'burn',
    'proofs',
  ]
    .map((name) => 'export async function ' + name + '() { return ' + (name === 'config' ? '{}' : failed) + ' }')
    .concat([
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

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { edges }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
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
