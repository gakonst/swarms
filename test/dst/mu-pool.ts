import { registerHooks } from 'node:module'
import type * as PoolModule from '../../src/worker/Pool.ts'
import type * as OperationsModule from '../../src/worker/Operations.ts'
import type * as SetupModule from '../../src/shared/Setup.ts'
import type * as StoreModule from '../../src/worker/Store.ts'
import type * as RunModule from '../run.ts'
import * as Limits from '../../src/shared/Limits.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = {
  lendersMost: 5,
  ridersPool: 7,
  signedChance: 0.75,
  limitChance: 0.15,
  ringsLeast: 20,
  ringsMost: 60,
  ringMostMinutes: 4,
  opsMost: 80,
  restMostMs: 3 * 60 * 60_000,
  strangerChance: 0.3,
}

const named = {
  rotate: 'turns rotate across lent subscriptions: none runs twice in a row while another can run',
  lent: 'only a rider who lent their AI, the host or the creator runs a turn, and only with their own credentials',
  rest: 'a subscription at its limit rests until its reset and the next one takes the turn',
  free: 'a swarm with lent subscriptions runs with no money, and with none and no money it runs nothing',
  pick: 'the pool picks the next rider after the last one who can run and is not resting',
  shown: 'the swarm page counts every subscription that runs it, the host and each lender, once',
  recoverJoin: 'a new lender joining a rate-limited swarm wakes it onto their subscription without retrying the resting lender',
  recoverLeave: 'a lender taking back a rate-limited subscription wakes the swarm onto backers money or clears the stale limit',
  rotateUncached: 'a resting lender rotates immediately to a ready lender even when pool:read is uncached',
  fallbackCredit: 'a sole resting lender falls back to swarm credit immediately when balance meets reserve',
  drivenCredit: 'a limited swarm with balance meeting reserve resumes on credit without waiting for reset',
}

function address(n: number) {
  return ('0x' + (n + 1).toString(16).repeat(40).slice(0, 40)) as `0x${string}`
}

function hooked() {
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'cloudflare:workers'
        ? { shortCircuit: true, url: 'data:text/javascript,export const waitUntil = () => {}; export class DurableObject {}; export class WorkerEntrypoint {}' }
        : next(specifier, context),
  })
}

async function picks(seed: string): Promise<Outcome> {
  const random = rng('pool', 'picks', seed)
  const { fail, violations } = recorder()
  hooked()
  const Pool = await load<typeof PoolModule>('src/worker/Pool.ts')
  applied()
  const kept = new Map<string, unknown>()
  const kv = {
    delete: (key: string) => void kept.delete(key),
    get: <T>(key: string) => kept.get(key) as T | undefined,
    put: (key: string, value: unknown) => void kept.set(key, value),
  }
  const riders = Array.from({ length: limits.ridersPool }, (_, k) => address(k))
  const runs = new Map(riders.map((rider) => [rider, random.chance(limits.signedChance)]))
  const env = {
    RUNTIME_FETCH: {
      fetch: async (request: Request) => {
        const rider = decodeURIComponent(new URL(request.url).pathname.split('/')[3] ?? '').replace('rider:', '')
        return Response.json({
          keys: [],
          plans: { claude: { state: runs.get(rider as `0x${string}`) ? 'authenticated' : 'signed_out' } },
          subject: 'rider:' + rider,
        })
      },
    },
    GATEWAY_URL: 'https://gateway.test',
    SWARMS_WALLET_SEED: 'test',
  } as unknown as Cloudflare.Env
  let now = 1_800_000_000_000
  const row = { ai: random.chance(0.3) ? random.pick(riders) : null, creator: random.chance(0.3) ? random.pick(riders) : null }
  let steps = 0
  const rests = new Map<string, number>()
  const lent: string[] = []
  let last: string | undefined
  for (let op = 0; op < limits.opsMost; op++) {
    steps++
    now += random.int(1, 10) * 60_000
    const roll = random.next()
    if (roll < 0.25) {
      const rider = random.pick(riders)
      const on = random.chance(0.7)
      if (Pool.lend(kv as never, rider, on, now)) {
        if (on) lent.push(rider)
        else lent.splice(lent.indexOf(rider), 1)
      }
    } else if (roll < 0.35) {
      const rider = random.pick(riders)
      const until = now + random.int(1, limits.restMostMs)
      Pool.rest(kv as never, rider, until)
      rests.set(rider, until)
    } else if (roll < 0.4) runs.set(random.pick(riders), random.chance(limits.signedChance))
    else {
      kept.forEach((_, key) => key.startsWith('pool:read:') && kept.delete(key))
      const got = await Pool.pick(kv as never, env, row, 'claude', now)
      const pool = [...new Set([...lent, ...(row.ai ? [row.ai] : []), ...(row.creator ? [row.creator] : [])])] as `0x${string}`[]
      const at = last === undefined ? -1 : pool.indexOf(last as `0x${string}`)
      const order = at < 0 ? pool : [...pool.slice(at + 1), ...pool.slice(0, at + 1)]
      const rest = (rider: string) => ((rests.get(rider) ?? 0) > now ? (rests.get(rider) ?? 0) : null)
      const want = order.find((rider) => runs.get(rider) && rest(rider) === null)
      const restingRunners = order.filter((rider) => runs.get(rider) && rest(rider) !== null)
      if (want) {
        if (!got || !('rider' in got) || got.rider !== want) fail(named.pick, 'picked ' + JSON.stringify(got) + ', want ' + want)
        else {
          Pool.used(kv as never, got.rider)
          last = got.rider
        }
      } else if (restingRunners.length) {
        const soonest = Math.min(...restingRunners.map((rider) => rest(rider) ?? 0))
        if (!got || !('resting' in got) || got.resting !== soonest) fail(named.pick, 'all runners rest, picked ' + JSON.stringify(got))
      } else if (got) fail(named.pick, 'nobody can run, picked ' + JSON.stringify(got))
      if (got && 'rider' in got && !pool.includes(got.rider)) fail(named.lent, got.rider + ' never lent')
    }
  }
  return { steps, violations }
}

async function world(seed: string): Promise<Outcome> {
  const random = rng('pool', 'world', seed)
  const { fail, violations } = recorder()
  let steps = 0
  const Run = await load<typeof RunModule>('test/run.ts')
  const Operations = await load<typeof OperationsModule>('src/worker/Operations.ts')
  const Setup = await load<typeof SetupModule>('src/shared/Setup.ts')
  const Store = await load<typeof StoreModule>('src/worker/Store.ts')
  applied()
  const riders = Array.from({ length: random.int(0, limits.lendersMost) }, (_, k) => address(k))
  const signed = new Set(riders.filter(() => random.chance(limits.signedChance)))
  const limited = new Map<string, number>()
  const sent: { at: number; credentials: string | undefined; ok: boolean; until?: number }[] = []
  let now = 0
  const w = Run.world(async (request, url) => {
    now = Date.now()
    if (url.pathname === '/v1/models')
      return Response.json({ data: [{ capabilities: { tools: true }, id: Setup.fable, kind: 'generate', pricing: { input: 1, output: 1 } }] })
    if (url.pathname.startsWith('/v1/credentials/')) {
      const rider = decodeURIComponent(url.pathname.split('/')[3] ?? '').replace('rider:', '')
      return Response.json({
        keys: [],
        plans: { claude: { state: signed.has(rider as `0x${string}`) ? 'authenticated' : 'signed_out' } },
        subject: 'rider:' + rider,
      })
    }
    if (url.pathname === '/v1/agents/agt_1/turns' && request.method === 'POST') {
      const body = (await request.clone().json()) as Record<string, unknown>
      const credentials = typeof body['credentials'] === 'string' ? body['credentials'] : undefined
      const rider = credentials?.replace('rider:', '') ?? ''
      const capped = random.chance(limits.limitChance) || (limited.get(rider) ?? 0) > now
      if (capped) {
        const until = Math.ceil((now + random.int(10, 120) * 60_000) / 1000) * 1000
        if ((limited.get(rider) ?? 0) <= now) limited.set(rider, until)
        sent.push({ at: now, credentials, ok: false, until: Math.min(limited.get(rider) ?? until, now + Limits.Drive.limitMostMs) })
        return Response.json(
          { detail: 'Claude plan rate limit reached; resets_at: ' + Math.floor((limited.get(rider) ?? until) / 1000), status: 429 },
          { status: 429 },
        )
      }
      sent.push({ at: now, credentials, ok: true })
      return Response.json({ request_id: String(body['id']), status: 'queued' })
    }
    const turned = /^\/v1\/agents\/agt_1\/turns\/([^/]+)$/.exec(url.pathname)
    if (turned) return Response.json({ ok: { message: 'Worked on it.' }, request_id: turned[1], status: 'completed' })
    return undefined
  })
  try {
    ;(w.env as unknown as Record<string, unknown>)['SWARMS'] = { get: () => w.swarm, idFromName: (name: string) => name }
    await w.seed('0')
    for (const rider of riders) {
      const lent = await Operations.hostAi(w.env, { on: true, swarm: Run.id }, rider)
      if (signed.has(rider) && !lent.ok) fail(named.lent, rider + ' could not lend: ' + JSON.stringify(lent).slice(0, 200))
    }
    const lenders = new Set(riders.filter((rider) => signed.has(rider)).map((rider) => 'rider:' + rider))
    await w.swarm.wake('money')
    const rings = random.int(limits.ringsLeast, limits.ringsMost)
    for (let k = 0; k < rings; k++) {
      steps++
      w.pass(random.int(1, limits.ringMostMinutes) * 60_000)
      await w.ring()
    }
    for (const one of sent)
      if (one.credentials === undefined || !lenders.has(one.credentials)) fail(named.lent, 'a turn went out with ' + String(one.credentials))
    if (!lenders.size && sent.length) fail(named.free, sent.length + ' turns ran with no lent subscription and no money')
    if (lenders.size && !sent.length) fail(named.free, lenders.size + ' lent subscriptions and no turn ran')
    for (let k = 1; k < sent.length; k++) {
      const before = sent[k - 1]!
      const one = sent[k]!
      const free = [...lenders].filter((lender) => (limited.get(lender.replace('rider:', '')) ?? 0) <= one.at)
      if (one.credentials === before.credentials && free.some((lender) => lender !== one.credentials))
        fail(named.rotate, one.credentials + ' ran twice in a row while ' + free.join(',') + ' could run')
    }
    for (let k = 0; k < sent.length; k++) {
      const one = sent[k]!
      const rested = sent.slice(0, k).some((other) => other.credentials === one.credentials && !other.ok && (other.until ?? 0) > one.at)
      if (rested) fail(named.rest, String(one.credentials) + ' ran before its reset')
    }
    const host = random.chance(limits.strangerChance) || !riders.length ? address(limits.ridersPool) : riders[random.int(0, riders.length - 1)]!
    await Store.rehost(w.env, Run.id, null, host)
    const shown = await Operations.detail(w.env, { swarm: Run.id }, false)
    const counted = shown.ok ? (shown.value.lenders ?? []).map((one) => one.toLowerCase()) : []
    if (!shown.ok) fail(named.shown, 'the swarm page did not load: ' + JSON.stringify(shown).slice(0, 200))
    for (const rider of [host, ...riders.filter((one) => signed.has(one))])
      if (!counted.includes(rider.toLowerCase())) fail(named.shown, rider + ' runs it but the page counts ' + counted.join(','))
    if (new Set(counted).size !== counted.length) fail(named.shown, 'the page counts a subscription twice: ' + counted.join(','))
  } catch (error) {
    fail(named.free, String((error as Error)?.stack ?? error).slice(0, 400))
  } finally {
    w.restore()
  }
  return { steps, violations }
}

async function recover(seed: string): Promise<Outcome> {
  const random = rng('pool', 'recover', seed)
  const { fail, violations } = recorder()
  let steps = 0
  const Run = await load<typeof RunModule>('test/run.ts')
  const Operations = await load<typeof OperationsModule>('src/worker/Operations.ts')
  const Setup = await load<typeof SetupModule>('src/shared/Setup.ts')
  applied()
  const lenderA = address(random.int(0, 1))
  const lenderB = address(random.int(2, 3))
  const mode = random.pick(['join', 'leave-funded', 'leave-unfunded'] as const)
  const sent: { credentials: string | undefined; ok: boolean }[] = []
  let now = 0
  let funded = false
  const w = Run.world(async (request, url) => {
    now = Date.now()
    if (url.pathname === '/v1/models')
      return Response.json({ data: [{ capabilities: { tools: true }, id: Setup.fable, kind: 'generate', pricing: { input: 1, output: 1 } }] })
    if (url.pathname === '/api/keys/credit') {
      const has = funded ? '5' : '0'
      return Response.json({ deposited: has, left: has, spent: '0' })
    }
    if (url.pathname.startsWith('/v1/credentials/')) {
      const rider = decodeURIComponent(url.pathname.split('/')[3] ?? '').replace('rider:', '')
      const ok = rider === lenderA || rider === lenderB
      return Response.json({ keys: [], plans: { claude: { state: ok ? 'authenticated' : 'signed_out' } }, subject: 'rider:' + rider })
    }
    if (url.pathname === '/v1/agents/agt_1/turns' && request.method === 'POST') {
      const body = (await request.clone().json()) as Record<string, unknown>
      const credentials = typeof body['credentials'] === 'string' ? body['credentials'] : undefined
      if (credentials === 'rider:' + lenderA) {
        const until = Math.ceil((now + 2 * 60 * 60_000) / 1000)
        sent.push({ credentials, ok: false })
        return Response.json({ detail: 'Claude plan rate limit reached; resets_at: ' + until, status: 429 }, { status: 429 })
      }
      sent.push({ credentials, ok: true })
      return Response.json({ request_id: String(body['id']), status: 'queued' })
    }
    const turned = /^\/v1\/agents\/agt_1\/turns\/([^/]+)$/.exec(url.pathname)
    if (turned) return Response.json({ ok: { message: 'Worked on it.' }, request_id: turned[1], status: 'completed' })
    return undefined
  })
  try {
    ;(w.env as unknown as Record<string, unknown>)['SWARMS'] = { get: () => w.swarm, idFromName: (name: string) => name }
    await w.seed('0')
    const lentA = await Operations.hostAi(w.env, { on: true, swarm: Run.id }, lenderA)
    if (!lentA.ok) fail(named.recoverJoin, 'lender A could not lend: ' + JSON.stringify(lentA))
    await w.swarm.wake('money')
    for (let k = 0; k < 4; k++) {
      steps++
      w.pass(60_000)
      await w.ring()
    }
    const halted = w.swarm.kv.get<{ halt?: { why?: string } | null }>('board')?.halt
    if (halted?.why !== 'limited') fail(named.recoverJoin, 'expected limited pause after lender A 429, got ' + JSON.stringify(halted))
    const before = sent.length
    if (mode === 'join') {
      const lentB = await Operations.hostAi(w.env, { on: true, swarm: Run.id }, lenderB)
      if (!lentB.ok) fail(named.recoverJoin, 'lender B could not lend: ' + JSON.stringify(lentB))
      if (w.swarm.run().state === 'paused') fail(named.recoverJoin, 'lender B joined a limited swarm but it stayed paused')
      for (let k = 0; k < 4; k++) {
        steps++
        w.pass(60_000)
        await w.ring()
        if (k === 0 && !sent.slice(before).some((one) => one.credentials === 'rider:' + lenderB && one.ok))
          fail(named.recoverJoin, 'lender B did not immediately take a turn after joining: ' + JSON.stringify(sent.slice(before)))
      }
      const after = sent.slice(before)
      if (!after.some((one) => one.credentials === 'rider:' + lenderB && one.ok))
        fail(named.recoverJoin, 'lender B joined a limited swarm but never ran a turn: ' + JSON.stringify(after))
      if (after.some((one) => one.credentials === 'rider:' + lenderA))
        fail(named.recoverJoin, 'resting lender A was retried after lender B joined: ' + JSON.stringify(after))
    } else {
      if (mode === 'leave-funded') {
        funded = true
        await w.give('5000000')
      }
      const left = await Operations.hostAi(w.env, { on: false, swarm: Run.id }, lenderA)
      if (!left.ok) fail(named.recoverLeave, 'lender A could not unlend: ' + JSON.stringify(left))
      for (let k = 0; k < 4; k++) {
        steps++
        w.pass(60_000)
        await w.ring()
      }
      const after = sent.slice(before)
      const board = w.swarm.kv.get<{ halt?: { why?: string } | null; source?: string | null }>('board')
      if (mode === 'leave-funded') {
        if (!after.some((one) => one.credentials === undefined && one.ok))
          fail(named.recoverLeave, 'funded swarm did not switch to backers money after lender A left: ' + JSON.stringify(after))
        if (board?.halt) fail(named.recoverLeave, 'funded swarm kept stale board halt after lender A left: ' + JSON.stringify(board))
      } else {
        if (board?.halt?.why === 'limited') fail(named.recoverLeave, 'unfunded swarm kept stale limited halt after lender A left: ' + JSON.stringify(board))
        if (board?.source === 'plan') fail(named.recoverLeave, 'unfunded swarm kept stale board source plan after lender A left: ' + JSON.stringify(board))
      }
    }
  } catch (error) {
    fail(named.recoverJoin, String((error as Error)?.stack ?? error).slice(0, 400))
  } finally {
    w.restore()
  }
  return { steps, violations }
}

async function rotateUncached(seed: string): Promise<Outcome> {
  const random = rng('pool', 'rotateUncached', seed)
  const { fail, violations } = recorder()
  let steps = 0
  const Run = await load<typeof RunModule>('test/run.ts')
  const Operations = await load<typeof OperationsModule>('src/worker/Operations.ts')
  const Setup = await load<typeof SetupModule>('src/shared/Setup.ts')
  applied()
  const lenderA = address(random.int(0, 1))
  const lenderB = address(random.int(2, 3))
  const sent: { credentials: string | undefined; ok: boolean }[] = []
  let now = 0
  const w = Run.world(async (request, url) => {
    now = Date.now()
    if (url.pathname === '/v1/models')
      return Response.json({ data: [{ capabilities: { tools: true }, id: Setup.fable, kind: 'generate', pricing: { input: 1, output: 1 } }] })
    if (url.pathname.startsWith('/v1/credentials/')) {
      const rider = decodeURIComponent(url.pathname.split('/')[3] ?? '').replace('rider:', '')
      const ok = rider === lenderA || rider === lenderB
      return Response.json({ keys: [], plans: { claude: { state: ok ? 'authenticated' : 'signed_out' } }, subject: 'rider:' + rider })
    }
    if (url.pathname === '/v1/agents/agt_1/turns' && request.method === 'POST') {
      const body = (await request.clone().json()) as Record<string, unknown>
      const credentials = typeof body['credentials'] === 'string' ? body['credentials'] : undefined
      if (credentials === 'rider:' + lenderA) {
        w.swarm.kv.delete('pool:read:' + lenderB)
        const until = Math.ceil((now + 2 * 60 * 60_000) / 1000)
        sent.push({ credentials, ok: false })
        return Response.json({ detail: 'Claude plan rate limit reached; resets_at: ' + until, status: 429 }, { status: 429 })
      }
      sent.push({ credentials, ok: true })
      return Response.json({ request_id: String(body['id']), status: 'queued' })
    }
    const turned = /^\/v1\/agents\/agt_1\/turns\/([^/]+)$/.exec(url.pathname)
    if (turned) return Response.json({ ok: { message: 'Worked on it.' }, request_id: turned[1], status: 'completed' })
    return undefined
  })
  try {
    ;(w.env as unknown as Record<string, unknown>)['SWARMS'] = { get: () => w.swarm, idFromName: (name: string) => name }
    await w.seed('0')
    const lentA = await Operations.hostAi(w.env, { on: true, swarm: Run.id }, lenderA)
    const lentB = await Operations.hostAi(w.env, { on: true, swarm: Run.id }, lenderB)
    if (!lentA.ok || !lentB.ok) fail(named.rotateUncached, 'lenders could not lend')
    await w.swarm.wake('money')
    for (let k = 0; k < 6; k++) {
      steps++
      w.pass(60_000)
      await w.ring()
      const halted = w.swarm.kv.get<{ halt?: { why?: string } | null }>('board')?.halt
      if (halted?.why === 'limited') fail(named.rotateUncached, 'halted on limited instead of rotating to uncached lender B')
    }
    if (!sent.some((one) => one.credentials === 'rider:' + lenderB && one.ok))
      fail(named.rotateUncached, 'lender B never took over after lender A hit 429: ' + JSON.stringify(sent))
  } catch (error) {
    fail(named.rotateUncached, String((error as Error)?.stack ?? error).slice(0, 400))
  } finally {
    w.restore()
  }
  return { steps, violations }
}

async function fallbackCredit(seed: string): Promise<Outcome> {
  const random = rng('pool', 'fallbackCredit', seed)
  const { fail, violations } = recorder()
  let steps = 0
  const Run = await load<typeof RunModule>('test/run.ts')
  const Operations = await load<typeof OperationsModule>('src/worker/Operations.ts')
  const Setup = await load<typeof SetupModule>('src/shared/Setup.ts')
  applied()
  const lenderA = address(random.int(0, 1))
  const sent: { credentials: string | undefined; ok: boolean }[] = []
  let now = 0
  const w = Run.world(async (request, url) => {
    now = Date.now()
    if (url.pathname === '/v1/models')
      return Response.json({ data: [{ capabilities: { tools: true }, id: Setup.fable, kind: 'generate', pricing: { input: 1, output: 1 } }] })
    if (url.pathname === '/api/keys/credit') return Response.json({ deposited: '5', left: '5', spent: '0' })
    if (url.pathname.startsWith('/v1/credentials/')) {
      const rider = decodeURIComponent(url.pathname.split('/')[3] ?? '').replace('rider:', '')
      return Response.json({ keys: [], plans: { claude: { state: rider === lenderA ? 'authenticated' : 'signed_out' } }, subject: 'rider:' + rider })
    }
    if (url.pathname === '/v1/agents/agt_1/turns' && request.method === 'POST') {
      const body = (await request.clone().json()) as Record<string, unknown>
      const credentials = typeof body['credentials'] === 'string' ? body['credentials'] : undefined
      if (credentials === 'rider:' + lenderA) {
        const until = Math.ceil((now + 2 * 60 * 60_000) / 1000)
        sent.push({ credentials, ok: false })
        return Response.json({ detail: 'Claude plan rate limit reached; resets_at: ' + until, status: 429 }, { status: 429 })
      }
      sent.push({ credentials, ok: true })
      return Response.json({ request_id: String(body['id']), status: 'queued' })
    }
    const turned = /^\/v1\/agents\/agt_1\/turns\/([^/]+)$/.exec(url.pathname)
    if (turned) return Response.json({ ok: { message: 'Worked on it.' }, request_id: turned[1], status: 'completed' })
    return undefined
  })
  try {
    ;(w.env as unknown as Record<string, unknown>)['SWARMS'] = { get: () => w.swarm, idFromName: (name: string) => name }
    await w.seed('5000000')
    const lentA = await Operations.hostAi(w.env, { on: true, swarm: Run.id }, lenderA)
    if (!lentA.ok) fail(named.fallbackCredit, 'lender A could not lend')
    await w.swarm.wake('money')
    for (let k = 0; k < 6; k++) {
      steps++
      w.pass(60_000)
      await w.ring()
      const halted = w.swarm.kv.get<{ halt?: { why?: string } | null }>('board')?.halt
      if (halted?.why === 'limited') fail(named.fallbackCredit, 'halted on limited instead of falling back to credit')
    }
    if (!sent.some((one) => one.credentials === undefined && one.ok))
      fail(named.fallbackCredit, 'swarm never fell back to credit after sole lender hit 429: ' + JSON.stringify(sent))
  } catch (error) {
    fail(named.fallbackCredit, String((error as Error)?.stack ?? error).slice(0, 400))
  } finally {
    w.restore()
  }
  return { steps, violations }
}

async function drivenCredit(seed: string): Promise<Outcome> {
  const random = rng('pool', 'drivenCredit', seed)
  const { fail, violations } = recorder()
  let steps = 0
  const Run = await load<typeof RunModule>('test/run.ts')
  const Operations = await load<typeof OperationsModule>('src/worker/Operations.ts')
  const Setup = await load<typeof SetupModule>('src/shared/Setup.ts')
  applied()
  const lenderA = address(random.int(0, 1))
  const sent: { credentials: string | undefined; ok: boolean }[] = []
  let now = 0
  let funded = false
  const w = Run.world(async (request, url) => {
    now = Date.now()
    if (url.pathname === '/v1/models')
      return Response.json({ data: [{ capabilities: { tools: true }, id: Setup.fable, kind: 'generate', pricing: { input: 1, output: 1 } }] })
    if (url.pathname === '/api/keys/credit') {
      const has = funded ? '5' : '0'
      return Response.json({ deposited: has, left: has, spent: '0' })
    }
    if (url.pathname.startsWith('/v1/credentials/')) {
      const rider = decodeURIComponent(url.pathname.split('/')[3] ?? '').replace('rider:', '')
      return Response.json({ keys: [], plans: { claude: { state: rider === lenderA ? 'authenticated' : 'signed_out' } }, subject: 'rider:' + rider })
    }
    if (url.pathname === '/v1/agents/agt_1/turns' && request.method === 'POST') {
      const body = (await request.clone().json()) as Record<string, unknown>
      const credentials = typeof body['credentials'] === 'string' ? body['credentials'] : undefined
      if (credentials === 'rider:' + lenderA) {
        const until = Math.ceil((now + 2 * 60 * 60_000) / 1000)
        sent.push({ credentials, ok: false })
        return Response.json({ detail: 'Claude plan rate limit reached; resets_at: ' + until, status: 429 }, { status: 429 })
      }
      sent.push({ credentials, ok: true })
      return Response.json({ request_id: String(body['id']), status: 'queued' })
    }
    const turned = /^\/v1\/agents\/agt_1\/turns\/([^/]+)$/.exec(url.pathname)
    if (turned) return Response.json({ ok: { message: 'Worked on it.' }, request_id: turned[1], status: 'completed' })
    return undefined
  })
  try {
    ;(w.env as unknown as Record<string, unknown>)['SWARMS'] = { get: () => w.swarm, idFromName: (name: string) => name }
    await w.seed('0')
    const lentA = await Operations.hostAi(w.env, { on: true, swarm: Run.id }, lenderA)
    if (!lentA.ok) fail(named.drivenCredit, 'lender A could not lend')
    await w.swarm.wake('money')
    for (let k = 0; k < 4; k++) {
      steps++
      w.pass(60_000)
      await w.ring()
      if (w.swarm.kv.get<{ halt?: { why?: string } | null }>('board')?.halt?.why === 'limited') break
    }
    const halted = w.swarm.kv.get<{ halt?: { why?: string } | null }>('board')?.halt
    if (halted?.why !== 'limited') fail(named.drivenCredit, 'expected limited pause while unfunded, got ' + JSON.stringify(halted))
    const before = sent.length
    funded = true
    await w.give('5000000')
    for (let k = 0; k < 4; k++) {
      steps++
      w.pass(60_000)
      await w.ring()
    }
    const after = sent.slice(before)
    if (!after.some((one) => one.credentials === undefined && one.ok))
      fail(named.drivenCredit, 'limited swarm did not resume on credit after receiving funds: ' + JSON.stringify(after))
    const board = w.swarm.kv.get<{ halt?: { why?: string } | null }>('board')
    if (board?.halt) fail(named.drivenCredit, 'limited swarm kept stale board halt after resuming on credit: ' + JSON.stringify(board))
  } catch (error) {
    fail(named.drivenCredit, String((error as Error)?.stack ?? error).slice(0, 400))
  } finally {
    w.restore()
  }
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = {
  pool_driven_credit: drivenCredit,
  pool_fallback_credit: fallbackCredit,
  pool_picks: picks,
  pool_recover: recover,
  pool_rotate_uncached: rotateUncached,
  pool_world: world,
}

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant('pool.shown', 'src/worker/Operations.ts', '  const lenders = host && !lent.some', '  const lenders = !host && !lent.some'),
    invariant: named.shown,
    name: 'pool.shown',
    scenario: 'pool_world',
    seeds,
  },
  {
    flip: mutant('pool.pick', 'src/worker/Pool.ts', 'return at < 0 ? [...list] : [...list.slice(at + 1), ...list.slice(0, at + 1)]', 'return [...list]'),
    invariant: named.pick,
    name: 'pool.pick',
    scenario: 'pool_picks',
    seeds,
  },
  {
    flip: mutant('pool.rest', 'src/worker/Pool.ts', 'return until !== undefined && until > now ? until : null', 'return null'),
    invariant: named.pick,
    name: 'pool.rest',
    scenario: 'pool_picks',
    seeds,
  },
  {
    flip: mutant('pool.rotate', 'src/worker/Turns.ts', '  if (rider && sent.ok) Pool.used(self.kv, rider)\n', ''),
    invariant: named.rotate,
    name: 'pool.rotate',
    scenario: 'pool_world',
    seeds,
  },
  {
    flip: mutant(
      'pool.resting',
      'src/worker/Turns.ts',
      "Pool.rest(self.kv, rider, turned.why === 'limited' ? turned.until :",
      "Pool.rest(self.kv, rider, turned.why === 'limited' ? Date.now() :",
    ),
    invariant: named.rest,
    name: 'pool.resting',
    scenario: 'pool_world',
    seeds,
  },
  {
    flip: mutant(
      'pool.lent',
      'src/worker/Turns.ts',
      '  const credentials = rider\n    ? Runtime.subject(rider)\n',
      '  const credentials = rider\n    ? Runtime.subject(rider.slice(0, -1) + "0")\n',
    ),
    invariant: named.lent,
    name: 'pool.lent',
    scenario: 'pool_world',
    seeds,
  },
  {
    flip: mutant(
      'pool.wake.join',
      'src/worker/Drive.ts',
      "if (held?.why === 'limited' && input.now < held.until && input.choice.source === 'plan' && !input.choice.rider) return { halt: held }",
      "if (held?.why === 'limited' && input.now < held.until && input.choice.source === 'plan') return { halt: held }",
    ),
    invariant: named.recoverJoin,
    name: 'pool.wake.join',
    scenario: 'pool_recover',
    seeds: ['1', '2', '3', '4', '5', '6'],
  },
  {
    flip: mutant('pool.wake.leave', 'src/worker/Swarm.ts', "if (on || changed) await this.wake('money')", "if (on) await this.wake('money')"),
    invariant: named.recoverLeave,
    name: 'pool.wake.leave',
    scenario: 'pool_recover',
    seeds: ['1', '2', '3', '4', '5', '6'],
  },
  {
    flip: mutant(
      'pool.wake.money',
      'src/worker/machines/Drive.ts',
      "return (found.why === 'limited' || found.why === 'revoked') && credited(found.plan)",
      'return false',
    ),
    invariant: named.recoverJoin,
    name: 'pool.wake.money',
    scenario: 'pool_recover',
    seeds: ['1', '2', '3', '4', '5', '6'],
  },
  {
    flip: mutant('pool.unhalt.money', 'src/worker/Turns.ts', "Drive.unhalt(self, pause.why === 'money' || pause.why === 'unfunded')", 'void 0'),
    invariant: named.recoverLeave,
    name: 'pool.unhalt.money',
    scenario: 'pool_recover',
    seeds: ['1', '2', '3', '4', '5', '6'],
  },
  {
    flip: mutant(
      'pool.rest.alone',
      'src/worker/Turns.ts',
      "    Pool.rest(self.kv, rider, turned.why === 'limited' ? turned.until : Date.now() + Limits.Drive.revokedReadMs)\n    const next = await Pool.pick(self.kv, self.env, money.row, Store.setup(money.row)?.harness ?? 'claude', Date.now())\n    if (next && 'rider' in next) {",
      "    const next = await Pool.pick(self.kv, self.env, money.row, Store.setup(money.row)?.harness ?? 'claude', Date.now())\n    if (next && 'rider' in next && next.rider !== rider) {\n      Pool.rest(self.kv, rider, turned.why === 'limited' ? turned.until : Date.now() + Limits.Drive.revokedReadMs)",
    ),
    invariant: named.recoverJoin,
    name: 'pool.rest.alone',
    scenario: 'pool_recover',
    seeds: ['1', '2', '3', '4', '5', '6'],
  },
  {
    flip: mutant(
      'pool.rotate.uncached',
      'src/worker/Turns.ts',
      "const next = await Pool.pick(self.kv, self.env, money.row, Store.setup(money.row)?.harness ?? 'claude', Date.now())",
      "const next = Pool.spare(self.kv, money.row, rider, Store.setup(money.row)?.harness ?? 'claude', Date.now()) ? { plan: lender.plan, rider } : null",
    ),
    invariant: named.rotateUncached,
    name: 'pool.rotate.uncached',
    scenario: 'pool_rotate_uncached',
    seeds,
  },
  {
    flip: mutant(
      'pool.fallback.credit',
      'src/worker/Turns.ts',
      'if (Machine.credited(lender.plan) && money.left >= Store.reserveOf(money.row)) {',
      'if (false && Machine.credited(lender.plan) && money.left >= Store.reserveOf(money.row)) {',
    ),
    invariant: named.fallbackCredit,
    name: 'pool.fallback.credit',
    scenario: 'pool_fallback_credit',
    seeds,
  },
  {
    flip: mutant(
      'pool.driven.credit',
      'src/worker/Turns.ts',
      "  if (halt.why === 'limited' && now < halt.until) {",
      "  if (halt.why === 'limited' && now < halt.until) return halt.until\n  if (false) {",
    ),
    invariant: named.drivenCredit,
    name: 'pool.driven.credit',
    scenario: 'pool_driven_credit',
    seeds,
  },
]
