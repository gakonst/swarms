import * as Transport from 'nanocode-ts/cloudflare/transport'
import { recorder, rng, type Outcome, type Rng } from './mi.ts'

export const limits = { attemptsLeast: 2, attemptsMost: 8, cases: 12, deadlineMs: 400, hardMs: 5_000, reconnectMs: 1, slackMs: 2_000, stretch: 4 }

type Server = 'fails' | 'finds' | 'forgets'

type Probe = 'failed' | 'found' | 'missing' | 'route'

const impl = { stretch: 1 }

function flip() {
  const was = impl.stretch
  impl.stretch = limits.stretch
  return () => void (impl.stretch = was)
}

function stream(text = '') {
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } })
}

function failure(random: Rng): Response {
  return random.pick([new Response('unavailable', { status: 503 }), new Response('failed', { status: 500 })])
}

async function one(random: Rng, check: ReturnType<typeof recorder>, index: number) {
  const server = random.pick<Server>(['fails', 'finds', 'forgets'])
  const attempts = random.int(limits.attemptsLeast, limits.attemptsMost)
  const missingFor = random.int(1, attempts - 1)
  const posts: string[] = []
  let id = ''
  let last: Probe = 'failed'
  let probes = 0
  const real = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError')
    const url = new URL(String(input))
    if (init.method === 'POST') {
      posts.push(String(init.body))
      if (posts.length === 1) {
        id = (JSON.parse(String(init.body)) as { request_id: string }).request_id
        return stream()
      }
      check.holds('repost only after not found', last === 'missing', 'case ' + index + ' posted the turn again after a ' + last + ' probe')
      if (random.chance(0.2)) throw new TypeError('network connection lost')
      return random.chance(0.3) ? failure(random) : stream()
    }
    if (url.pathname.includes('/turns/')) {
      probes += 1
      last = (() => {
        if (server === 'forgets') return 'missing'
        if (server === 'finds') return probes <= missingFor ? 'missing' : 'found'
        return random.pick<Probe>(['failed', 'route'])
      })()
      if (last === 'missing') return Response.json({ error: 'request not found' }, { status: 404 })
      if (last === 'route') return Response.json({ error: 'route not found' }, { status: 404 })
      if (last === 'found') return Response.json({ request_id: id })
      if (random.chance(0.3)) throw new TypeError('network connection lost')
      return failure(random)
    }
    if (server === 'finds' && last === 'found')
      return stream('id: ' + probes + '\ndata: ' + JSON.stringify({ event: { type: 'result' }, request_id: id }) + '\n\n')
    return random.chance(0.5) ? failure(random) : stream()
  }) as typeof fetch
  const client = Transport.create({
    model: () => ({ model: 'model', provider: 'claude' }),
    reconnect: { attempts: attempts * impl.stretch, deadlineMs: limits.deadlineMs },
    reconnectMs: limits.reconnectMs,
    url: 'http://swarms.test/',
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), limits.hardMs)
  const error = await client
    .send({ note: () => undefined, prompt: 'case ' + index, push: () => undefined, signal: controller.signal })
    .then(
      () => undefined,
      (thrown: unknown) => thrown as { name?: string; reposts?: number; turnId?: string; waitedMs?: number },
    )
    .finally(() => {
      clearTimeout(timer)
      globalThis.fetch = real
    })
  const reposts = posts.length - 1
  check.holds(
    'reconnect ends',
    !controller.signal.aborted,
    'case ' + index + ' (' + server + ') still reconnected after ' + limits.hardMs + ' ms with ' + reposts + ' reposts',
  )
  check.holds(
    'repost bound',
    reposts <= attempts,
    'case ' + index + ' (' + server + ') posted the turn again ' + reposts + ' times past the bound of ' + attempts,
  )
  check.holds(
    'same turn',
    posts.every((body) => body === posts[0]),
    'case ' + index + ' posted a different body',
  )
  if (server === 'finds') {
    check.same('found turn stops reposting', { error: error?.name ?? null, reposts }, { error: null, reposts: missingFor }, 'case ' + index)
    return
  }
  check.same(
    'typed refusal',
    { name: error?.name ?? null, turnId: error?.turnId ?? null },
    { name: 'Transport.ReconnectExhaustedError', turnId: id },
    'case ' + index + ' (' + server + ')',
  )
  check.holds('refusal within deadline', (error?.waitedMs ?? 0) <= limits.deadlineMs + limits.slackMs, 'case ' + index + ' waited ' + error?.waitedMs + ' ms')
  if (server === 'fails') check.same('no repost without not found', reposts, 0, 'case ' + index)
}

async function reconnect(seed: string): Promise<Outcome> {
  const random = rng('reconnect', seed)
  const check = recorder()
  for (let index = 0; index < limits.cases; index++) await one(random, check, index)
  return { steps: check.steps(), violations: check.violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { nanocode_reconnect: reconnect }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  { flip, invariant: 'repost bound', name: 'nanocode.reconnect.bound', scenario: 'nanocode_reconnect', seeds: ['1', '2', '3'] },
]
