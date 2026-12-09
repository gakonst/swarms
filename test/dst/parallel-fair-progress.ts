import { registerHooks } from 'node:module'
import type { Address } from 'viem'
import * as Limits from '../../src/shared/Limits.ts'
import type * as BoundlessModule from '../../src/worker/Boundless.ts'
import type * as ChannelsModule from '../../src/worker/Channels.ts'
import type * as FairEgressModule from '../../src/worker/FairEgress.ts'
import type * as PoolModule from '../../src/worker/Pool.ts'
import type * as TurnsModule from '../../src/worker/Turns.ts'
import { applied, load, pin, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const cfg = {
  burstExtra: 3,
  fairRounds: 28,
  heavyTokens: 24_000,
  lateJoinAfter: 14,
  lendersMax: 6,
  lendersMin: 3,
  lightTokens: 400,
  lowBalanceMicro: 230_000n,
  maxRequestedTokens: 16_384,
  start: Date.UTC(2027, 2, 10, 12),
  stepMs: 1_000,
}

const inv = {
  adaptiveMaxTokens: 'low balance scales max_tokens down below defaultMaxTokens',
  burstOverflow: 'concurrent bursts saturate lent plans and overflow onto credit in parallel',
  fairBalance: 'cumulative charge across healthy contributors stays fairly balanced',
  dispatchHeaders: 'lent plan calls forward anthropic-version and dispatch headers and support cross-plan codex translation',
  failoverOnLimit: '429 and 401 failures mid-call transparently fail over to healthy contributors or credit',
  parallelWorkers: 'open sub-board items immediately spawn separate parallel worker threads instead of sitting queued',
  monotonicChannel: 'concurrent channel writes never regress cumulativeAmount or deposit',
  parallelSpread: 'concurrent model calls spread across all ready contributors in parallel',
  peerProgress: 'a swarm with connected agents actively makes progress and projects running status',
  rotateStalled: 'consecutive stalled turns trigger session rotation and clear stuck state',
  routeLentPlans: 'lent plans receive native translated model ids',
}

function hookCf() {
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'cloudflare:workers'
        ? { shortCircuit: true, url: 'data:text/javascript,export const waitUntil = () => {}; export class DurableObject {}; export class WorkerEntrypoint {}' }
        : next(specifier, context),
  })
}

function makeKv() {
  const store = new Map<string, unknown>()
  return {
    delete: (key: string) => store.delete(key),
    get: <T>(key: string) => (store.has(key) ? (structuredClone(store.get(key)) as T) : undefined),
    put: (key: string, value: unknown) => void store.set(key, structuredClone(value)),
  }
}

function addr(n: number): Address {
  return ('0x' + n.toString(16).padStart(40, '0')) as Address
}

function modelRequest(swarm: string, model: string, stream = true): Request {
  return new Request('https://egress.internal/model', {
    body: JSON.stringify({ max_tokens: cfg.maxRequestedTokens, messages: [{ content: 'hi', role: 'user' }], model, stream }),
    headers: {
      'content-type': 'application/json',
      'x-nanocode-model': JSON.stringify({ authority: { account_id: 'swarm-' + swarm }, model, provider: 'claude' }),
    },
    method: 'POST',
  })
}

function sseUsageStream(inputTokens: number, outputTokens: number, release: Promise<void>): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(enc.encode('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":' + inputTokens + '}}}\n\n'))
      await release
      controller.enqueue(enc.encode('event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":' + outputTokens + '}}\n\n'))
      controller.close()
    },
  })
}

async function drain(response: Response) {
  if (!response.body) return ''
  return response.text()
}

const flips = {
  adaptiveMaxTokens: false,
  fairBalance: false,
  dispatchHeaders: false,
  failoverOnLimit: false,
  parallelWorkers: false,
  monotonicChannel: false,
  parallelSpread: false,
  peerProgress: false,
  rotateStalled: false,
  routeLentPlans: false,
}

function flip(key: keyof typeof flips) {
  return () => {
    flips[key] = true
    return () => void (flips[key] = false)
  }
}

async function scenario(seed: string): Promise<Outcome> {
  const random = rng('parallel-fair-progress', seed)
  const { fail, violations } = recorder()
  hookCf()
  const restore = pin(random, cfg.start)
  let now = cfg.start
  Date.now = () => now
  let steps = 0

  try {
    const Pool = await load<typeof PoolModule>('src/worker/Pool.ts')
    const FairEgress = await load<typeof FairEgressModule>('src/worker/FairEgress.ts')
    const Boundless = await load<typeof BoundlessModule>('src/worker/Boundless.ts')
    const Channels = await load<typeof ChannelsModule>('src/worker/Channels.ts')
    const Turns = await load<typeof TurnsModule>('src/worker/Turns.ts')
    const { id: swarmId, world } = await import('../run.ts')
    const Store = await import('../../src/worker/Store.ts')
    const Status = await import('../../src/shared/Status.ts')
    const SwarmModule = await import('../../src/worker/Swarm.ts')
    applied()

    const prevGuards = {
      adaptive: Boundless.guards.adaptiveMaxTokens,
      balance: Pool.guards.fairBalance,
      dispatchHeaders: FairEgress.guards.forwardDispatchHeaders,
      failover: FairEgress.guards.failoverOnLimit,
      monotonic: Channels.guards.monotonicChannel,
      peerProgress: SwarmModule.guards.peerProgress,
      rotateStalled: Turns.guards.rotateStalled,
      routePlans: FairEgress.guards.routeLentPlans,
      spread: Pool.guards.parallelSpread,
    }

    if (flips.parallelSpread) Pool.guards.parallelSpread = false
    if (flips.fairBalance) Pool.guards.fairBalance = false
    if (flips.routeLentPlans) FairEgress.guards.routeLentPlans = false
    if (flips.dispatchHeaders) FairEgress.guards.forwardDispatchHeaders = false
    if (flips.failoverOnLimit) FairEgress.guards.failoverOnLimit = false
    if (flips.adaptiveMaxTokens) Boundless.guards.adaptiveMaxTokens = false
    if (flips.monotonicChannel) Channels.guards.monotonicChannel = false
    if (flips.peerProgress) SwarmModule.guards.peerProgress = false
    if (flips.rotateStalled) Turns.guards.rotateStalled = false

    try {
      const kv = makeKv()
      const flights: PoolModule.Flights = new Map()
      const k = random.int(cfg.lendersMin, cfg.lendersMax)
      const riders = Array.from({ length: k }, (_, i) => addr(i + 1))
      for (const rider of riders) Pool.lend(kv, rider, true, now)

      const seenModels: string[] = []
      const seenHeaders: [string, string][][] = []
      const concurrentRiders = new Set<string>()
      let creditCalls = 0
      const gates: (() => void)[] = []

      const makeEgress = (creditEligible: boolean, responder?: (rider: Address) => 'ok' | '429' | '401' | '503') =>
        FairEgress.binding({} as Cloudflare.Env, {
          acquire: async (_swarm, input) =>
            Pool.acquire(kv, flights, {
              candidates: Pool.lenders(kv).map((one) => one.rider),
              creditEligible,
              exclude: new Set(input.exclude),
              now,
              plan: 'claude',
            }),
          sendCredit: async () => {
            creditCalls += 1
            const gate = new Promise<void>((resolve) => void gates.push(resolve))
            return new Response(sseUsageStream(cfg.lightTokens, cfg.lightTokens, gate), {
              headers: { 'content-type': 'text/event-stream' },
              status: Limits.Http.ok,
            })
          },
          sendPlan: async ({ body, headers, rider }) => {
            seenHeaders.push(headers)
            const parsed = JSON.parse(new TextDecoder().decode(body)) as { model?: string }
            if (parsed.model) seenModels.push(parsed.model)
            const mode = responder ? responder(rider) : 'ok'
            if (mode === '429') {
              return new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
                headers: { 'content-type': 'application/json', 'retry-after': '120' },
                status: Limits.Http.tooMany,
              })
            }
            if (mode === '401') {
              return new Response(JSON.stringify({ error: { message: 'revoked' } }), {
                headers: { 'content-type': 'application/json' },
                status: Limits.Http.unauthorized,
              })
            }
            if (mode === '503') {
              return new Response(JSON.stringify({ error: { message: 'unavailable' } }), {
                headers: { 'content-type': 'application/json' },
                status: Limits.Http.unavailable,
              })
            }
            concurrentRiders.add(rider)
            const gate = new Promise<void>((resolve) => void gates.push(resolve))
            return new Response(sseUsageStream(cfg.lightTokens, cfg.lightTokens, gate), {
              headers: { 'content-type': 'text/event-stream' },
              status: Limits.Http.ok,
            })
          },
          settle: async (_swarm, leaseId, outcome) => {
            Pool.settle(kv, flights, leaseId, outcome)
          },
        })

      const egressSpread = makeEgress(false)
      const spreadResponses = await Promise.all(riders.map(() => egressSpread.fetch(modelRequest('sw1', 'boundless/anthropic/claude-fable-5.2', true))))
      steps += riders.length
      if (concurrentRiders.size !== k) {
        fail(inv.parallelSpread, 'expected ' + k + ' concurrent lenders active, got ' + concurrentRiders.size)
      }
      if (!seenModels.length || seenModels.some((model) => model !== 'claude-fable-5-2')) {
        fail(inv.routeLentPlans, 'expected translated native model claude-fable-5-2, got ' + JSON.stringify(seenModels))
      }
      if (!seenHeaders.length || seenHeaders.some((hdrs) => !hdrs.some(([k]) => k.toLowerCase() === 'anthropic-version'))) {
        fail(inv.dispatchHeaders, 'expected anthropic-version header forwarded to PlanVault sendPlan')
      }
      const codexKv = makeKv()
      const codexFlights: PoolModule.Flights = new Map()
      let codexBody: Record<string, unknown> | null = null
      const codexEgress = FairEgress.binding({} as Cloudflare.Env, {
        acquire: async () =>
          Pool.acquire(codexKv, codexFlights, {
            candidates: [{ plan: 'codex', rider: addr(77) }],
            creditEligible: false,
            now,
            plan: 'claude',
          }),
        sendPlan: async ({ body }) => {
          codexBody = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>
          const enc = new TextEncoder()
          const stream = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(enc.encode('data: {"type":"response.output_text.delta","delta":"hello"}\n\n'))
              c.enqueue(enc.encode('data: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":5}}}\n\n'))
              c.close()
            },
          })
          return new Response(stream, { headers: { 'content-type': 'text/event-stream' }, status: Limits.Http.ok })
        },
        settle: async (_swarm, leaseId, outcome) => {
          Pool.settle(codexKv, codexFlights, leaseId, outcome)
        },
      })
      const codexResp = await codexEgress.fetch(modelRequest('sw-cross', 'boundless/anthropic/claude-fable-5.2', true))
      const codexText = await drain(codexResp)
      if (!codexResp.ok || !codexBody || !Array.isArray((codexBody as Record<string, unknown>)['input']) || !codexText.includes('text_delta')) {
        fail(inv.dispatchHeaders, 'cross-plan claude->codex translation failed: ' + codexText.slice(0, 120))
      }
      for (const release of gates.splice(0)) release()
      await Promise.all(spreadResponses.map(drain))
      now += cfg.stepMs

      const burstKv = makeKv()
      const burstFlights: PoolModule.Flights = new Map()
      const burstRiders = [addr(10), addr(11)]
      for (const rider of burstRiders) Pool.lend(burstKv, rider, true, now)
      let burstCredit = 0
      const burstGates: (() => void)[] = []
      const burstEgress = FairEgress.binding({} as Cloudflare.Env, {
        acquire: async (_swarm, input) =>
          Pool.acquire(burstKv, burstFlights, {
            candidates: burstRiders,
            creditEligible: true,
            exclude: new Set(input.exclude),
            now,
            plan: 'claude',
          }),
        sendCredit: async () => {
          burstCredit += 1
          const gate = new Promise<void>((resolve) => void burstGates.push(resolve))
          return new Response(sseUsageStream(cfg.lightTokens, cfg.lightTokens, gate), {
            headers: { 'content-type': 'text/event-stream' },
            status: Limits.Http.ok,
          })
        },
        sendPlan: async () => {
          const gate = new Promise<void>((resolve) => void burstGates.push(resolve))
          return new Response(sseUsageStream(cfg.lightTokens, cfg.lightTokens, gate), {
            headers: { 'content-type': 'text/event-stream' },
            status: Limits.Http.ok,
          })
        },
        settle: async (_swarm, leaseId, outcome) => {
          Pool.settle(burstKv, burstFlights, leaseId, outcome)
        },
      })
      const totalBurst = burstRiders.length * Limits.Pool.planConcurrency + cfg.burstExtra
      const burstResponses = await Promise.all(
        Array.from({ length: totalBurst }, () => burstEgress.fetch(modelRequest('sw-burst', 'boundless/anthropic/claude-fable-5.2', true))),
      )
      steps += totalBurst
      if (burstCredit < cfg.burstExtra) {
        fail(inv.burstOverflow, 'expected at least ' + cfg.burstExtra + ' overflow credit calls, got ' + burstCredit)
      }
      for (const release of burstGates.splice(0)) release()
      await Promise.all(burstResponses.map(drain))
      now += cfg.stepMs

      const fairKv = makeKv()
      const fairFlights: PoolModule.Flights = new Map()
      const fairRiders = [addr(20), addr(21), addr(22)]
      for (const rider of fairRiders) Pool.lend(fairKv, rider, true, now)
      for (let round = 0; round < cfg.fairRounds; round++) {
        now += cfg.stepMs
        const activeRiders = round >= cfg.lateJoinAfter ? [...fairRiders, addr(23)] : fairRiders
        if (round === cfg.lateJoinAfter) Pool.lend(fairKv, addr(23), true, now)
        const got = Pool.acquire(fairKv, fairFlights, {
          candidates: activeRiders,
          creditEligible: false,
          now,
          plan: 'claude',
        })
        steps += 1
        if (!got || got.resource.kind !== 'plan') {
          fail(inv.fairBalance, 'expected plan acquisition at round ' + round)
          break
        }
        const heavy = got.resource.rider === fairRiders[0] && round % 2 === 0
        const costMicro = Pool.estimateCostMicro({
          input_tokens: heavy ? cfg.heavyTokens : cfg.lightTokens,
          output_tokens: heavy ? cfg.heavyTokens : cfg.lightTokens,
        })
        Pool.settle(fairKv, fairFlights, got.lease.id, { costMicro, now, ok: true })
      }
      const ledger = Pool.ledger(fairKv)
      const originalCosts = fairRiders.map((rider) => ledger['plan:' + rider.toLowerCase()]?.costMicro ?? 0)
      const spread = Math.max(...originalCosts) - Math.min(...originalCosts)
      const maxSingle = Pool.estimateCostMicro({ input_tokens: cfg.heavyTokens, output_tokens: cfg.heavyTokens })
      if (spread > maxSingle * 2) {
        fail(inv.fairBalance, 'disparity ' + spread + ' exceeded 2x single call (' + maxSingle + '): ' + JSON.stringify(originalCosts))
      }
      const lateEntry = ledger['plan:' + addr(23).toLowerCase()]
      if (!lateEntry || lateEntry.calls < 1) {
        fail(inv.fairBalance, 'late-joining contributor received no calls')
      }

      const failKv = makeKv()
      const failFlights: PoolModule.Flights = new Map()
      const failRiders = [addr(30), addr(31), addr(32)]
      for (const rider of failRiders) Pool.lend(failKv, rider, true, now)
      let failCreditCalls = 0
      const failEgress = FairEgress.binding({} as Cloudflare.Env, {
        acquire: async (_swarm, input) =>
          Pool.acquire(failKv, failFlights, {
            candidates: failRiders,
            creditEligible: true,
            exclude: new Set(input.exclude),
            now,
            plan: 'claude',
          }),
        sendCredit: async () => {
          failCreditCalls += 1
          return Response.json({
            content: [{ text: 'ok', type: 'text' }],
            id: 'm1',
            model: 'claude',
            role: 'assistant',
            usage: { input_tokens: 100, output_tokens: 100 },
          })
        },
        sendPlan: async ({ rider }) => {
          if (rider === failRiders[0]) {
            return new Response(JSON.stringify({ error: { message: 'rate limit' } }), {
              headers: { 'content-type': 'application/json', 'retry-after': '120' },
              status: Limits.Http.tooMany,
            })
          }
          if (rider === failRiders[1]) {
            return new Response(JSON.stringify({ error: { message: 'revoked' } }), {
              headers: { 'content-type': 'application/json' },
              status: Limits.Http.unauthorized,
            })
          }
          return Response.json({
            content: [{ text: 'ok', type: 'text' }],
            id: 'm2',
            model: 'claude',
            role: 'assistant',
            usage: { input_tokens: 100, output_tokens: 100 },
          })
        },
        settle: async (_swarm, leaseId, outcome) => {
          Pool.settle(failKv, failFlights, leaseId, outcome)
        },
      })
      const failResp1 = await failEgress.fetch(modelRequest('sw-fail', 'boundless/anthropic/claude-fable-5.2', false))
      steps += 1
      if (!failResp1.ok) {
        fail(inv.failoverOnLimit, 'mid-call failover returned HTTP ' + failResp1.status + ' instead of 200')
      }
      Pool.rest(failKv, failRiders[2]!, now + Limits.Drive.limitFirstMs)
      const failResp2 = await failEgress.fetch(modelRequest('sw-fail', 'boundless/anthropic/claude-fable-5.2', false))
      steps += 1
      if (!failResp2.ok || failCreditCalls < 1) {
        fail(inv.failoverOnLimit, 'when all plans rested, expected failover to credit, got status=' + failResp2.status + ' credit=' + failCreditCalls)
      }

      const scaledTokens = Boundless.effectiveMaxTokens(cfg.maxRequestedTokens, cfg.lowBalanceMicro)
      steps += 1
      if (scaledTokens >= Limits.Boundless.defaultMaxTokens || scaledTokens < Limits.Boundless.minMaxTokens) {
        fail(
          inv.adaptiveMaxTokens,
          'expected scaled tokens in [' + Limits.Boundless.minMaxTokens + ', ' + Limits.Boundless.defaultMaxTokens + '), got ' + scaledTokens,
        )
      }
      if (!Turns.broke('Requested deposit 2650000 exceeds local maxDeposit 230000')) {
        fail(inv.adaptiveMaxTokens, 'Turns.broke did not classify exceeds local maxDeposit as billing error')
      }

      const prevCh = JSON.stringify({ channelId: 'ch-1', cumulativeAmount: '500000', deposit: '1000000', opened: true })
      const staleCh = JSON.stringify({ channelId: 'ch-1', cumulativeAmount: '200000', deposit: '500000', opened: true })
      const merged = Channels.guards.monotonicChannel ? Channels.mergeChannel(prevCh, staleCh) : staleCh
      const mergedObj = JSON.parse(merged) as { cumulativeAmount: string; deposit: string }
      steps += 1
      if (mergedObj.cumulativeAmount !== '500000' || mergedObj.deposit !== '1000000') {
        fail(inv.monotonicChannel, 'channel regressed to ' + merged)
      }

      const w = world(() => undefined)
      try {
        await w.seed('0')
        const owner = addr(99)
        const conn = w.swarm.peerConnect(swarmId, { model: 'claude-opus-5-5', name: 'byo-1', owner })
        steps += 1
        if (!conn.ok) {
          fail(inv.peerProgress, 'peerConnect failed: ' + conn.detail)
        } else {
          const prop = w.swarm.peerPropose(swarmId, {
            agent: conn.value.id,
            owner,
            titles: ['Verify parallel peer progress', 'Reclaim expired lease on alarm'],
          })
          const taken = w.swarm.peerNext(swarmId, { agent: conn.value.id, most: 1, owner })
          steps += 2
          if (!prop.ok || !taken.ok || !taken.value.item) {
            fail(inv.peerProgress, 'peer could not propose and claim item')
          } else {
            await w.swarm.syncPeerState(swarmId)
            const liveRow = await Store.find(w.env, swarmId)
            const liveWhy = w.swarm.why()
            if (liveRow) Status.standing({ ...Store.summary(liveRow), why: liveWhy })
            steps += 1
            if (!liveRow || liveRow.status !== 'running' || liveRow.why !== null) {
              fail(
                inv.peerProgress,
                'expected active-peer swarm to project running/null, got ' + JSON.stringify({ status: liveRow?.status, why: liveRow?.why }),
              )
            }
            const sub = w.swarm.peerSubmit(swarmId, {
              agent: conn.value.id,
              item: taken.value.item.id,
              lease: taken.value.lease,
              next: [],
              owner,
              result: 'Verified peer work completes end to end.',
            })
            steps += 1
            if (!sub.ok) fail(inv.peerProgress, 'peerSubmit failed: ' + sub.detail)
            await w.swarm.syncPeerState(swarmId, { answer: JSON.stringify({ at: now, done: false, text: 'Verified peer work completes end to end.' }) })
            const doneRow = await Store.find(w.env, swarmId)
            const doneSummary = doneRow ? Store.summary(doneRow) : null
            if (!doneSummary?.answer?.text.includes('Verified peer work')) {
              fail(inv.peerProgress, 'peer submit did not update swarm answer')
            }
            const legacySummary = doneRow ? Store.summary({ ...doneRow, answer: 'Plain text legacy answer' }) : null
            if (legacySummary?.answer?.text !== 'Plain text legacy answer') {
              fail(inv.peerProgress, 'Store.summary did not handle legacy plain-text answer')
            }
            const second = w.swarm.peerNext(swarmId, { agent: conn.value.id, most: 1, owner })
            if (second.ok && second.value.item) {
              w.pass(Limits.Peers.leaseMs + cfg.stepMs)
              await w.ring()
              const reclaimed = w.sql.exec('SELECT state FROM board_items WHERE id = ?', second.value.item.id).toArray()[0] as { state?: string } | undefined
              steps += 1
              if (reclaimed?.state !== 'open') {
                fail(inv.peerProgress, 'expired peer lease was not reclaimed by alarm(): state=' + String(reclaimed?.state))
              }
            }
          }
        }
      } finally {
        w.restore()
      }

      const wakeKv = makeKv()
      wakeKv.put('pool:read:' + riders[0]!, { at: now, runs: [] })
      Pool.rest(wakeKv, riders[0]!, now + Limits.Drive.limitFirstMs)
      Pool.forgetRead(wakeKv, riders[0]!)
      if (wakeKv.get('pool:read:' + riders[0]!) !== undefined || Pool.resting(wakeKv, riders[0]!, now) !== null) {
        fail(inv.failoverOnLimit, 'Pool.forgetRead did not clear cached read and rest state')
      }

      const Workers = await import('../../src/worker/Workers.ts')
      const prevWorkers = Workers.guards.spawnParallelThreads
      if (flips.parallelWorkers) Workers.guards.spawnParallelThreads = false
      try {
        let spawned = 0
        const ww = world((req) => {
          const u = new URL(req.url)
          if (req.method === 'POST' && u.pathname === '/v1/agents') {
            spawned += 1
            return Response.json({ id: 'agt_wrk_' + spawned })
          }
          if (req.method === 'POST' && u.pathname.endsWith('/turns')) {
            return Response.json({ request_id: 'turn_' + spawned, status: 'running' })
          }
          if (req.method === 'GET' && u.pathname.includes('/turns/')) {
            return Response.json({ ok: { message: 'Worker completed YAML module cleanly.\nDone: #1' }, status: 'completed' })
          }
          if (u.pathname.includes('credit')) {
            return Response.json({ left: '5.000000', reserved: '0', spent: '0' })
          }
          return undefined
        })
        try {
          await ww.seed('5000000')
          const sRow = await Store.find(ww.env, swarmId)
          if (sRow) {
            const seeded = ww.swarm.peerConnect(swarmId, { model: 'claude', name: 'seed', owner: addr(88) })
            if (seeded.ok) {
              ww.swarm.peerPropose(swarmId, { agent: seeded.value.id, owner: addr(88), titles: ['Build YAML lexer module', 'Build YAML parser module'] })
              ww.swarm.peerPropose(swarmId, { agent: seeded.value.id, owner: addr(88), titles: ['Build YAML emitter module', 'Build YAML fuzzing suite'] })
            }
            const count = await Workers.dispatch(ww.swarm, sRow, now)
            steps += 1
            if (count < 4 || Workers.runningCount(ww.swarm) < 4) {
              fail(inv.parallelWorkers, 'expected 4 open items spawned in parallel worker threads, got ' + count)
            }
            await Workers.poll(ww.swarm, sRow, now + 1000)
            const polledRow = await Store.find(ww.env, swarmId)
            const polledSummary = polledRow ? Store.summary(polledRow) : null
            if (!polledRow?.answer?.startsWith('{') || !polledSummary?.answer?.text.includes('Worker completed YAML module cleanly.')) {
              fail(inv.parallelWorkers, 'Workers.poll did not persist JSON answer cleanly')
            }
          }
        } finally {
          ww.restore()
        }
      } finally {
        Workers.guards.spawnParallelThreads = prevWorkers
      }

      const stallKv = makeKv()
      const stalledMsg = 'The agent made no model call or tool call for 30 minutes, so the swarm stopped the turn to start another.'
      const stallRows = [
        { message: stalledMsg, started_at: now - 10, status: 'failed' },
        { message: stalledMsg, started_at: now - 20, status: 'failed' },
      ]
      const fakeSelf = {
        agent: () => ({ at: now - 100, briefed: true, cursor: 0, id: 'agt_stalled', instructed: true, url: '' }),
        ctx: {
          storage: {
            sql: {
              exec: (_query: string, since: number, limit: number) => ({
                toArray: () => stallRows.filter((row) => row.started_at >= since).slice(0, limit),
              }),
            },
          },
        },
        kv: stallKv,
      } as never
      const streak = Turns.guards.rotateStalled ? Turns.stalledStreak(fakeSelf) : 0
      steps += 1
      if (streak < Limits.Session.stallsToRotate) {
        fail(inv.rotateStalled, 'expected stalledStreak >= ' + Limits.Session.stallsToRotate + ', got ' + streak)
      }
    } finally {
      Boundless.guards.adaptiveMaxTokens = prevGuards.adaptive
      Pool.guards.fairBalance = prevGuards.balance
      FairEgress.guards.forwardDispatchHeaders = prevGuards.dispatchHeaders
      FairEgress.guards.failoverOnLimit = prevGuards.failover
      Channels.guards.monotonicChannel = prevGuards.monotonic
      SwarmModule.guards.peerProgress = prevGuards.peerProgress
      Turns.guards.rotateStalled = prevGuards.rotateStalled
      FairEgress.guards.routeLentPlans = prevGuards.routePlans
      Pool.guards.parallelSpread = prevGuards.spread
    }
  } finally {
    restore()
  }

  return { steps, violations }
}

export const scenarios = {
  'parallel-fair-progress': scenario,
}

export const canaries: Canary[] = [
  { flip: flip('parallelSpread'), invariant: inv.parallelSpread, name: 'fair.parallelSpread', scenario: 'parallel-fair-progress', seeds: ['1', '2'] },
  { flip: flip('fairBalance'), invariant: inv.fairBalance, name: 'fair.balance', scenario: 'parallel-fair-progress', seeds: ['1', '2'] },
  { flip: flip('routeLentPlans'), invariant: inv.routeLentPlans, name: 'fair.routeLentPlans', scenario: 'parallel-fair-progress', seeds: ['1', '2'] },
  { flip: flip('failoverOnLimit'), invariant: inv.failoverOnLimit, name: 'fair.failoverOnLimit', scenario: 'parallel-fair-progress', seeds: ['1', '2'] },
  { flip: flip('adaptiveMaxTokens'), invariant: inv.adaptiveMaxTokens, name: 'fair.adaptiveMaxTokens', scenario: 'parallel-fair-progress', seeds: ['1', '2'] },
  { flip: flip('monotonicChannel'), invariant: inv.monotonicChannel, name: 'fair.monotonicChannel', scenario: 'parallel-fair-progress', seeds: ['1', '2'] },
  { flip: flip('peerProgress'), invariant: inv.peerProgress, name: 'fair.peerProgress', scenario: 'parallel-fair-progress', seeds: ['1', '2'] },
  { flip: flip('rotateStalled'), invariant: inv.rotateStalled, name: 'fair.rotateStalled', scenario: 'parallel-fair-progress', seeds: ['1', '2'] },
  { flip: flip('dispatchHeaders'), invariant: inv.dispatchHeaders, name: 'fair.dispatchHeaders', scenario: 'parallel-fair-progress', seeds: ['1', '2'] },
  { flip: flip('parallelWorkers'), invariant: inv.parallelWorkers, name: 'fair.parallelWorkers', scenario: 'parallel-fair-progress', seeds: ['1', '2'] },
]
