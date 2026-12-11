import { registerHooks } from 'node:module'
import type * as Api from '../../src/shared/Api.ts'
import * as Limits from '../../src/shared/Limits.ts'
import type * as CrewModule from '../../src/shared/Crew.ts'
import type * as SetupModule from '../../src/shared/Setup.ts'
import type * as TraceModule from '../../src/shared/Trace.ts'
import type * as TopicModule from '../../src/shared/Topic.ts'
import type * as ActivityModule from '../../src/web/activity.ts'
import type * as BranchingModule from '../../src/worker/Branching.ts'
import type * as E2bModule from '../../src/worker/E2b.ts'
import type * as FollowModule from '../../src/worker/Follow.ts'
import type * as ShelfModule from '../../src/worker/Shelf.ts'
import type * as FairEgressModule from '../../src/worker/FairEgress.ts'
import type * as FilledModule from '../../src/worker/Filled.ts'
import type * as PoolModule from '../../src/worker/Pool.ts'
import type * as StoreModule from '../../src/worker/Store.ts'
import type * as TurnsModule from '../../src/worker/Turns.ts'
import type * as WorkersModule from '../../src/worker/Workers.ts'
import type * as RunModule from '../run.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const named = {
  vaultDedupe: 'concurrent Filled.secret calls share one VAULT.secrets RPC and recover after failure',
  vaultWarm: 'a request warms the vault before any secret is read, and the first read joins that one RPC',
  egressShortCircuit: 'FairEgress short-circuits with HTTP 402 when acquire returns null instead of calling Boundless',
  workersFailClosed: 'Workers.dispatch fails closed when Runtime.credit errors and cached pool_left is below reserve',
  workersRelease404: 'Workers.poll immediately releases a worker whose turn returns HTTP 404',
  workersCapRetries: 'Workers.poll marks a repeatedly failing item dead at Limits.Drive.attemptsMost',
  workersRateLimit: 'Workers.poll caps worker follow-up proposals by Limits.Drive.generatedPerHour and posts Board messages',
  riderPlanLabel: 'Pool.view and Activity.roster report each lender actual connected plan instead of stamping swarm harness',
  fundedClearsRest: 'Swarm.funded clears creditRest so freshly funded credit is spendable immediately',
  ignoreBillingStuck: 'Turns.stuck does not classify repeated billing or rate-limit pauses as stuck',
  workersRespectHold: 'Workers.dispatch refuses to spawn workers when SWARMS_HELD includes the swarm',
  workersStopArchive: 'Swarm.archive cancels all running parallel workers and clears board_workers',
  storeListFreePlans: 'Store.list includes free plan-powered or running swarms with zero balance while still hiding unfunded idle drafts',
  flightNotStalled: 'Turns.progress does not mark a working turn stalled while a live model call is in flight',
  followActiveSignals: 'Follow.advanced advances on active model/tool/reasoning signals without advancing on subagent.added',
  e2bExpireSandboxes: 'E2b.sandboxes marks expired running sandboxes as expired before returning',
  shelfSafeDecode: 'Shelf.code returns HTTP 400 on malformed URI sequences instead of throwing URIError',
  branchingUnspent: 'Branching.unspent handles non-finite or negative budget/spent values without throwing',
  topicTitles: 'Topic.splitTitle and Topic.subagentTask extract crisp single-line titles and strip boilerplate prefixes',
  crewSanitize: 'Crew.member strips internal submit_result recovery prompt boilerplate from failed subagent summaries',
  agentModelThinking: 'Setup.agentSpec, Crew.member, and Activity.activeThreads expose model and thinking level for every agent',
  egress429Resting: 'FairEgress returns HTTP 429 with Retry-After instead of 402 when lent accounts are resting',
  traceLaneFilter: 'Trace.matchesLane isolates each Threads lane so live events from other agents never bleed across lanes',
  nanoversionTools: 'Shelf exposes nanoversion_* host tools for code cells and validates repository names',
}

function hooked() {
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'cloudflare:workers'
        ? {
            shortCircuit: true,
            url: 'data:text/javascript,export const waitUntil = () => {}; export class DurableObject {}; export class WorkerEntrypoint {}',
          }
        : next(specifier, context),
  })
}

function addr(n: number): `0x${string}` {
  return ('0x' + n.toString(16).padStart(40, '0')) as `0x${string}`
}

function makeKv() {
  const map = new Map<string, unknown>()
  return {
    delete: (key: string) => map.delete(key),
    get: <T>(key: string) => map.get(key) as T | undefined,
    put: (key: string, value: unknown) => void map.set(key, value),
  }
}

async function liveHardening(seed: string): Promise<Outcome> {
  const random = rng('live-hardening', seed)
  const { fail, violations } = recorder()
  hooked()
  const Filled = await load<typeof FilledModule>('src/worker/Filled.ts')
  const FairEgress = await load<typeof FairEgressModule>('src/worker/FairEgress.ts')
  const Pool = await load<typeof PoolModule>('src/worker/Pool.ts')
  const Crew = await load<typeof CrewModule>('src/shared/Crew.ts')
  const Setup = await load<typeof SetupModule>('src/shared/Setup.ts')
  const Trace = await load<typeof TraceModule>('src/shared/Trace.ts')
  const Topic = await load<typeof TopicModule>('src/shared/Topic.ts')
  const Activity = await load<typeof ActivityModule>('src/web/activity.ts')
  const Turns = await load<typeof TurnsModule>('src/worker/Turns.ts')
  const Branching = await load<typeof BranchingModule>('src/worker/Branching.ts')
  const E2b = await load<typeof E2bModule>('src/worker/E2b.ts')
  const Follow = await load<typeof FollowModule>('src/worker/Follow.ts')
  const Shelf = await load<typeof ShelfModule>('src/worker/Shelf.ts')
  const Workers = await load<typeof WorkersModule>('src/worker/Workers.ts')
  const Store = await load<typeof StoreModule>('src/worker/Store.ts')
  const { id: swarmId, world } = await load<typeof RunModule>('test/run.ts')
  applied()

  let steps = 0
  const now = 1_796_860_000_000 + random.int(0, 60_000)

  steps++
  Filled.reset()
  let vaultCalls = 0
  let releaseVault!: () => void
  const vaultGate = new Promise<void>((resolve) => {
    releaseVault = resolve
  })
  const vaultEnv = {
    VAULT: {
      secrets: async () => {
        vaultCalls += 1
        await vaultGate
        return { SWARMS_WALLET_SEED: 'deduped-seed-' + seed }
      },
    },
  }
  const parallelReads = Promise.all([
    Filled.secret(vaultEnv, 'SWARMS_WALLET_SEED'),
    Filled.secret(vaultEnv, 'SWARMS_WALLET_SEED'),
    Filled.secret(vaultEnv, 'SWARMS_WALLET_SEED'),
    Filled.secret(vaultEnv, 'SWARMS_WALLET_SEED'),
  ])
  releaseVault()
  const gotSecrets = await parallelReads
  if (vaultCalls !== 1 || gotSecrets.some((one) => one !== 'deduped-seed-' + seed)) {
    fail(named.vaultDedupe, 'expected 1 VAULT RPC for 4 concurrent reads, got ' + vaultCalls)
  }
  Filled.reset()
  let warmCalls = 0
  const warmEnv = {
    VAULT: {
      secrets: async () => {
        warmCalls += 1
        return { SWARMS_WALLET_SEED: 'warmed-seed-' + seed }
      },
    },
  }
  const warming = Filled.warm(warmEnv)
  const startedBeforeRead = warmCalls
  const warmedSecret = await Filled.secret(warmEnv, 'SWARMS_WALLET_SEED')
  await warming
  if (startedBeforeRead !== 1 || warmCalls !== 1 || warmedSecret !== 'warmed-seed-' + seed || Filled.warm(warmEnv) !== undefined) {
    fail(named.vaultWarm, 'warm started ' + startedBeforeRead + ' RPCs before the read and ' + warmCalls + ' in all')
  }
  Filled.reset()
  let flaked = false
  const flakyEnv = {
    VAULT: {
      secrets: async () => {
        if (!flaked) {
          flaked = true
          throw new Error('transient vault failure')
        }
        return { SWARMS_WALLET_SEED: 'recovered-seed' }
      },
    },
  }
  await Filled.secret(flakyEnv, 'SWARMS_WALLET_SEED').catch(() => undefined)
  const recovered = await Filled.secret(flakyEnv, 'SWARMS_WALLET_SEED')
  if (recovered !== 'recovered-seed') {
    fail(named.vaultDedupe, 'Filled.secret did not recover after rejected VAULT RPC')
  }
  Filled.reset()

  steps++
  let boundlessTouched = 0
  const egress = FairEgress.binding({} as Cloudflare.Env, {
    acquire: async () => null,
    sendCredit: async () => {
      boundlessTouched += 1
      return new Response('should not reach boundless', { status: Limits.Http.paymentRequired })
    },
    sendPlan: async () => new Response('unused', { status: Limits.Http.ok }),
    settle: async () => undefined,
  })
  const exhaustReq = new Request('https://egress.internal/model', {
    body: JSON.stringify({ max_tokens: 64, messages: [{ content: 'hi', role: 'user' }], model: 'boundless/anthropic/claude-fable-5.2', stream: true }),
    headers: {
      'content-type': 'application/json',
      'x-nanocode-model': JSON.stringify({
        authority: { account_id: 'swarm-exhausted' },
        endpoint: 'https://api.anthropic.com/v1/messages',
        headers: [['content-type', 'application/json']],
        model: 'boundless/anthropic/claude-fable-5.2',
        provider: 'claude',
      }),
    },
    method: 'POST',
  })
  const exhaustRes = await egress.fetch(exhaustReq.clone())
  if (exhaustRes.status !== Limits.Http.paymentRequired || boundlessTouched !== 0) {
    fail(named.egressShortCircuit, 'expected 402 with 0 Boundless calls, got status=' + exhaustRes.status + ' calls=' + boundlessTouched)
  }

  steps++
  const restingEgress = FairEgress.binding({} as Cloudflare.Env, {
    acquire: async () => null,
    restUntil: async () => Date.now() + 120_000,
    sendCredit: async () => new Response('should not call credit', { status: Limits.Http.paymentRequired }),
    sendPlan: async () => new Response('unused', { status: Limits.Http.ok }),
    settle: async () => undefined,
  })
  const restingRes = await restingEgress.fetch(exhaustReq.clone())
  if (restingRes.status !== Limits.Http.tooMany || !restingRes.headers.get('retry-after')) {
    fail(named.egress429Resting, 'expected 429 with Retry-After when lenders rest, got status=' + restingRes.status)
  }

  steps++
  if (
    !Trace.matchesLane('agent', null) ||
    Trace.matchesLane('agent', 'experiment runner') ||
    !Trace.matchesLane('experiment runner', 'experiment runner') ||
    Trace.matchesLane('experiment runner', null) ||
    Trace.matchesLane('experiment runner', 'proof writer')
  ) {
    fail(named.traceLaneFilter, 'Trace.matchesLane leaked events across agent lanes')
  }

  steps++
  const badNv = (await Shelf.runTool({} as Cloudflare.Env, 'abc123', 'nanoversion_refs', { repo: '../evil' })) as { ok?: boolean; status?: number }
  const nvToolNames = Shelf.toolDefinitions.map((t) => t.name)
  if (
    badNv.ok !== false ||
    badNv.status !== Limits.Http.invalid ||
    !nvToolNames.includes('nanoversion_write') ||
    !nvToolNames.includes('nanoversion_read') ||
    !nvToolNames.includes('nanoversion_refs') ||
    !nvToolNames.includes('nanoversion_merge')
  ) {
    fail(named.nanoversionTools, 'Shelf nanoversion_* tools missing or accepted invalid repo: ' + JSON.stringify({ badNv, nvToolNames }))
  }

  steps++
  const kv = makeKv()
  const claudeRider = addr(101)
  const codexRider = addr(102)
  Pool.lend(kv, claudeRider, true, now)
  Pool.lend(kv, codexRider, true, now)
  kv.put('pool:read:' + claudeRider, { at: now, runs: ['claude'] })
  kv.put('pool:read:' + codexRider, { at: now, runs: ['codex'] })
  const view = Pool.view(kv, now)
  const codexMember = view.members.find((one) => one.rider === codexRider)
  const claudeMember = view.members.find((one) => one.rider === claudeRider)
  if (codexMember?.plans?.[0] !== 'codex' || claudeMember?.plans?.[0] !== 'claude') {
    fail(named.riderPlanLabel, 'Pool.view omitted per-rider plans: ' + JSON.stringify(view.members))
  }
  const detail: Pick<Api.Detail, 'board' | 'contributions' | 'creator' | 'handles' | 'lenderPool' | 'lenders' | 'setup'> = {
    board: null,
    contributions: [],
    creator: claudeRider,
    handles: {},
    lenderPool: view,
    lenders: [claudeRider, codexRider],
    setup: { harness: 'claude', model: 'boundless/anthropic/claude-fable-5.2' } as Api.Detail['setup'],
  }
  const roster = Activity.roster(detail, [], [], now)
  const codexEntry = roster.riders.find((one) => one.address === codexRider)
  const claudeEntry = roster.riders.find((one) => one.address === claudeRider)
  if (codexEntry?.plan?.plan !== 'ChatGPT' || claudeEntry?.plan?.plan !== 'Claude') {
    fail(named.riderPlanLabel, 'Activity.roster mislabeled plans: ' + JSON.stringify({ claude: claudeEntry?.plan?.plan, codex: codexEntry?.plan?.plan }))
  }

  steps++
  let workerTurnMode: 'missing' | 'failed' | 'completed' = 'missing'
  let spawned = 0
  const failCreditWorld = world((req) => {
    const u = new URL(req.url)
    if (u.pathname.includes('credit')) return new Response('upstream error', { status: Limits.Http.upstream })
    if (req.method === 'POST' && u.pathname === '/v1/agents') {
      spawned += 1
      return Response.json({ id: 'agt_hard_' + spawned })
    }
    if (req.method === 'POST' && u.pathname.endsWith('/turns')) {
      return Response.json({ request_id: 'turn_hard_' + spawned, status: 'running' })
    }
    if (req.method === 'GET' && u.pathname.includes('/turns/')) {
      if (workerTurnMode === 'missing') return new Response('not found', { status: Limits.Http.missing })
      if (workerTurnMode === 'failed') return Response.json({ error: 'worker crashed', status: 'failed' })
      const lines = Array.from({ length: Limits.Drive.generatedPerHour + 4 }, (_, i) => '- Follow-up worker task ' + i).join('\n')
      return Response.json({ ok: { message: 'Finished cleanly.\nDone: #1\n\nNext items:\n' + lines }, status: 'completed' })
    }
    return undefined
  })
  try {
    await failCreditWorld.seed('5000000')
    await Store.update(failCreditWorld.env, swarmId, { pool_left: 10_000, sponsor_left: 0 })
    const row = await Store.find(failCreditWorld.env, swarmId)
    if (!row) throw new Error('missing seeded swarm')
    const seeded = failCreditWorld.swarm.peerConnect(swarmId, { model: 'claude', name: 'seed', owner: addr(88) })
    if (seeded.ok) {
      failCreditWorld.swarm.peerPropose(swarmId, { agent: seeded.value.id, owner: addr(88), titles: ['Hardening task alpha'] })
    }
    const denied = await Workers.dispatch(failCreditWorld.swarm, row, now)
    if (denied !== 0) {
      fail(named.workersFailClosed, 'Workers.dispatch spawned ' + denied + ' workers while Runtime.credit failed and pool_left < reserve')
    }

    steps++
    Pool.restCredit(failCreditWorld.swarm.kv, now + Limits.Pool.creditRestMs)
    await failCreditWorld.swarm.funded(swarmId)
    if (Pool.creditResting(failCreditWorld.swarm.kv, now) !== null) {
      fail(named.fundedClearsRest, 'Swarm.funded left creditRest active after new funding')
    }

    steps++
    await Store.update(failCreditWorld.env, swarmId, { pool_left: 5_000_000, sponsor_left: 0 })
    const fundedRow = (await Store.find(failCreditWorld.env, swarmId))!
    const started = await Workers.dispatch(failCreditWorld.swarm, fundedRow, now)
    if (started !== 1) fail(named.workersRelease404, 'expected 1 worker started, got ' + started)
    workerTurnMode = 'missing'
    await Workers.poll(failCreditWorld.swarm, fundedRow, now + 1000)
    const after404 = failCreditWorld.swarm.ctx.storage.sql
      .exec<{ attempts: number; state: string }>('SELECT state, attempts FROM board_items WHERE id = 1')
      .toArray()[0]
    if (!after404 || after404.attempts < 1) {
      fail(named.workersRelease404, 'Workers.poll left 404 worker stuck running: ' + JSON.stringify(after404))
    }

    steps++
    workerTurnMode = 'failed'
    for (let i = 0; i < Limits.Drive.attemptsMost; i++) {
      await Workers.poll(failCreditWorld.swarm, fundedRow, now + 2000 + i * 1000)
      if (Workers.runningCount(failCreditWorld.swarm) === 0) {
        await Workers.dispatch(failCreditWorld.swarm, fundedRow, now + 2500 + i * 1000)
      }
    }
    await Workers.poll(failCreditWorld.swarm, fundedRow, now + 20_000)
    const afterCap = failCreditWorld.swarm.ctx.storage.sql
      .exec<{ attempts: number; state: string }>('SELECT state, attempts FROM board_items WHERE id = 1')
      .toArray()[0]
    if (!afterCap || afterCap.state !== 'dead' || afterCap.attempts > Limits.Drive.attemptsMost) {
      fail(named.workersCapRetries, 'failed item was not marked dead at attemptsMost: ' + JSON.stringify(afterCap))
    }

    steps++
    if (seeded.ok) {
      failCreditWorld.swarm.peerPropose(swarmId, { agent: seeded.value.id, owner: addr(88), titles: ['Hardening task beta'] })
    }
    failCreditWorld.swarm.ctx.storage.sql.exec("UPDATE board_items SET state = 'open', attempts = 0 WHERE id = 1")
    const startedBeta = await Workers.dispatch(failCreditWorld.swarm, fundedRow, now + 30_000)
    if (startedBeta < 1) fail(named.workersRateLimit, 'expected worker started for proposal rate-limit check')
    workerTurnMode = 'completed'
    await Workers.poll(failCreditWorld.swarm, fundedRow, now + 31_000)
    const leadItems = failCreditWorld.swarm.ctx.storage.sql
      .exec<{ id: number; message: number | null }>("SELECT id, message FROM board_items WHERE source = 'lead'")
      .toArray()
    if (leadItems.length === 0 || leadItems.some((item) => item.message === null)) {
      fail(named.workersRateLimit, 'worker proposals lacked Board message: ' + JSON.stringify(leadItems))
    }
    for (let k = leadItems.length; k < Limits.Drive.generatedPerHour; k++) {
      failCreditWorld.swarm.ctx.storage.sql.exec(
        "INSERT INTO board_items (at, key, title, source, state, message) VALUES (?, ?, ?, 'lead', 'done', 1)",
        now + 31_000,
        'seed-cap-' + k,
        'Seed cap ' + k,
      )
    }
    failCreditWorld.swarm.ctx.storage.sql.exec("UPDATE board_items SET state = 'open', attempts = 0 WHERE id = 2")
    await Workers.dispatch(failCreditWorld.swarm, fundedRow, now + 32_000)
    await Workers.poll(failCreditWorld.swarm, fundedRow, now + 33_000)
    const afterCapLeads = failCreditWorld.swarm.ctx.storage.sql.exec<{ id: number }>("SELECT id FROM board_items WHERE source = 'lead'").toArray()
    if (afterCapLeads.length > Limits.Drive.generatedPerHour) {
      fail(named.workersRateLimit, 'worker proposals exceeded hourly cap: ' + afterCapLeads.length + ' > ' + Limits.Drive.generatedPerHour)
    }

    steps++
    failCreditWorld.swarm.ctx.storage.sql.exec('DELETE FROM turns')
    for (let n = 1; n <= Limits.Turns.failsToStick; n++) {
      failCreditWorld.swarm.ctx.storage.sql.exec(
        "INSERT INTO turns (n, turn, started_at, ended_at, status, spent_before, spent, message, commits) VALUES (?, ?, ?, ?, 'failed', '0', '0', ?, '[]')",
        n,
        'turn-' + n,
        now + n * 1000,
        now + n * 1000 + 500,
        'Messages HTTP 402: No lent account or spendable swarm credit available for this request.',
      )
    }
    failCreditWorld.swarm.set({ since: now, state: 'waiting', until: now + 1000 }, failCreditWorld.swarm.run().rev ?? 0)
    if (Turns.stuck(failCreditWorld.swarm)) {
      fail(named.ignoreBillingStuck, 'Turns.stuck classified billing/rate-limit 402 failures as stuck')
    }

    steps++
    const envHeld = failCreditWorld.env as unknown as { SWARMS_HELD?: string | undefined }
    const prevHeld = envHeld.SWARMS_HELD
    envHeld.SWARMS_HELD = swarmId
    failCreditWorld.swarm.ctx.storage.sql.exec("UPDATE board_items SET state = 'open', attempts = 0 WHERE id = 1")
    const heldSpawned = await Workers.dispatch(failCreditWorld.swarm, fundedRow, now + 40_000)
    envHeld.SWARMS_HELD = prevHeld
    if (heldSpawned !== 0) {
      fail(named.workersRespectHold, 'Workers.dispatch spawned ' + heldSpawned + ' workers while swarm was in SWARMS_HELD')
    }

    steps++
    const beforeArchive = await Workers.dispatch(failCreditWorld.swarm, fundedRow, now + 41_000)
    if (beforeArchive < 1 || Workers.runningCount(failCreditWorld.swarm) < 1) {
      fail(named.workersStopArchive, 'expected running worker before archive')
    }
    await failCreditWorld.swarm.archive(swarmId, now + 42_000)
    if (Workers.runningCount(failCreditWorld.swarm) !== 0) {
      fail(named.workersStopArchive, 'Swarm.archive left ' + Workers.runningCount(failCreditWorld.swarm) + ' running workers behind')
    }
    steps++
    await failCreditWorld.env.DB.prepare(
      "INSERT INTO swarms (id, title, goal, status, pool_left, pool_spent, sponsor_left, sponsor_spent, spent_before, rounds, created_at, updated_at, hidden, form, ai) VALUES ('free-plan-1', 'Free plan swarm', 'Test free plan', 'paused', 0, 0, 0, 0, 0, 0, ?, ?, 0, 'agent', ?)",
    )
      .bind(now, now, claudeRider)
      .run()
    await failCreditWorld.env.DB.prepare(
      "INSERT INTO swarms (id, title, goal, status, pool_left, pool_spent, sponsor_left, sponsor_spent, spent_before, rounds, created_at, updated_at, hidden, form, ai) VALUES ('idle-draft-1', 'Idle draft', 'Unfunded draft', 'funding', 0, 0, 0, 0, 0, 0, ?, ?, 0, 'agent', NULL)",
    )
      .bind(now, now)
      .run()
    const listed = await Store.list(failCreditWorld.env)
    const listedIds = listed.map((one) => one.id)
    if (!listedIds.includes('free-plan-1') || listedIds.includes('idle-draft-1')) {
      fail(named.storeListFreePlans, 'Store.list wrong visibility for free plan vs idle draft: ' + JSON.stringify(listedIds))
    }

    steps++
    const flightKv = makeKv()
    const stalledNow = Date.now()
    flightKv.put('lease', { task: 'turn:99', untilMs: stalledNow + 1000 })
    const activeFlights = new Map<string, { at: number; key: string; resource: { kind: 'credit' } }>([
      ['lease-flight', { at: stalledNow, key: 'credit', resource: { kind: 'credit' } }],
    ])
    const mockWorkingSwarm = { flights: activeFlights, kv: flightKv } as never
    const workingRun = {
      claim: 'c1',
      from: 0,
      n: 99,
      since: stalledNow - 600_000,
      started: stalledNow - 600_000,
      state: 'working' as const,
      task: 'turn:99',
      turn: 'agt_1:99',
    }
    if (Turns.progress(mockWorkingSwarm, workingRun).stalled) {
      fail(named.flightNotStalled, 'Turns.progress marked turn stalled while an active model flight was in progress')
    }

    steps++
    const advKv = makeKv()
    const advSwarm = { kv: advKv } as never
    Follow.advanced(advSwarm, 'subagent.added', now + 100)
    if (advKv.get<number>('advanced') !== undefined) {
      fail(named.followActiveSignals, 'Follow.advanced should ignore subagent.added')
    }
    Follow.advanced(advSwarm, 'tool.call', now + 200)
    Follow.advanced(advSwarm, 'reasoning.summary', now + 300)
    Follow.advanced(advSwarm, 'model.call.started', now + 400)
    if (advKv.get<number>('advanced') !== now + 400) {
      fail(named.followActiveSignals, 'Follow.advanced did not record active signals: ' + String(advKv.get('advanced')))
    }

    steps++
    const expiredAt = Date.now() - 60_000
    await failCreditWorld.env.DB.prepare(
      "INSERT OR REPLACE INTO swarm_sandboxes (id, swarm, template, domain, access_token, started_at, expires_at, ended_at, status) VALUES ('sbx_expired', ?, 'base', 'e2b.app', 'tok', ?, ?, NULL, 'running')",
    )
      .bind(swarmId, expiredAt - 60_000, expiredAt)
      .run()
    const sbxList = await E2b.sandboxes(failCreditWorld.env, swarmId)
    const expRow = sbxList.ok ? sbxList.value.sandboxes.find((one) => one.sandboxId === 'sbx_expired') : undefined
    if (!expRow || expRow.status !== 'expired') {
      fail(named.e2bExpireSandboxes, 'E2b.sandboxes left expired sandbox running: ' + JSON.stringify(expRow))
    }

    steps++
    try {
      const badCode = await Shelf.code(failCreditWorld.env, swarmId, '%ZZ/branches')
      if (badCode.ok || badCode.status !== Limits.Http.invalid) {
        fail(named.shelfSafeDecode, 'Shelf.code did not return 400 for malformed URI: ' + JSON.stringify(badCode))
      }
    } catch (error) {
      fail(named.shelfSafeDecode, 'Shelf.code threw on malformed URI: ' + (error instanceof Error ? error.message : String(error)))
    }

    steps++
    const badNan = Branching.unspent({ budget_usd: Number.NaN, spent_usd: 1 })
    const badNeg = Branching.unspent({ budget_usd: -5, spent_usd: 0 })
    const clampedSpent = Branching.unspent({ budget_usd: 2, spent_usd: Number.NaN })
    if (badNan !== null || badNeg !== null || clampedSpent !== 2_000_000n) {
      fail(named.branchingUnspent, 'Branching.unspent returned unexpected values: ' + JSON.stringify({ badNan, badNeg, clampedSpent: String(clampedSpent) }))
    }

    steps++
    const parsedLead = Topic.splitTitle(
      'P versus NP is not solved and remains open. This turn measured learned-clause ablations on 200 random 3-SAT instances. The forget variant keeps speed.',
    )
    const parsedExplicit = Topic.splitTitle('**Symmetry + backjumping on bipartite matching**: Extended G(k) to k = 12.')
    const parsedSubagent = Topic.subagentTask(
      'Context: a public research swarm on "P vs NP" (not solved, remains open; never claim otherwise).\nAll prior artifacts are in the swarm bucket.\n\nRun learned-clause ablation on 200 3-SAT instances.',
    )
    if (
      /P versus NP is not solved/i.test(parsedLead.title) ||
      parsedExplicit.title !== 'Symmetry + backjumping on bipartite matching' ||
      /Context: a public research swarm/i.test(parsedSubagent) ||
      !parsedSubagent.includes('Run learned-clause ablation')
    ) {
      fail(named.topicTitles, 'Topic title extraction kept boilerplate: ' + JSON.stringify({ parsedExplicit, parsedLead, parsedSubagent }))
    }

    steps++
    const failedMember = Crew.member({
      budget: null,
      funded: '0',
      funders: [],
      left: '0',
      error:
        'subagent turn ended without a valid submit_result call Inspect child evidence before assigning recovery. A plain final answer is not an accepted result; do not replay task side effects.',
      id: 1,
      parent: null,
      result: '',
      role: 'proof audit',
      spent: null,
      starved: false,
      state: 'failed',
      task: 'Audit proof',
      who: 'proof audit',
    })
    if (/Inspect child evidence|do not replay task side effects/i.test(failedMember.summary ?? '') || /Inspect child evidence/i.test(failedMember.told ?? '')) {
      fail(named.crewSanitize, 'Crew.member leaked internal recovery prompt text: ' + JSON.stringify(failedMember))
    }

    steps++
    const dotParsed = Topic.splitTitle('**Cache reuse on general CNF** · P versus NP is not solved.')
    if (dotParsed.title !== 'Cache reuse on general CNF' || dotParsed.detail.startsWith('·')) {
      fail(named.topicTitles, 'Topic.splitTitle left stray middle dot: ' + JSON.stringify(dotParsed))
    }
    const specFable = Setup.agentSpec(Setup.fable)
    const specCodex = Setup.agentSpec('boundless/openai/gpt-6.2-sol', 'xhigh')
    const specFlash = Setup.agentSpec(Setup.flash)
    const typedBranch = Crew.member({
      budget: null,
      error: null,
      funded: '0',
      funders: [],
      id: 7,
      left: '0',
      model: 'boundless/openai/gpt-6.2-sol',
      parent: null,
      result: '',
      role: 'solver',
      spent: null,
      starved: false,
      state: 'running',
      task: 'Test sparse seeds',
      thinking: 'xhigh',
      who: 'solver',
    })
    const active = Activity.activeThreads(
      {
        board: {
          cap: null,
          counts: { dead: 0, done: 1, flying: 0, held: 0, open: 0 },
          halt: null,
          items: [],
          peers: [],
          plan: 'claude',
          root: 1,
          source: 'plan',
          state: 'driving',
          turns: 1,
        },
        setup: { harness: 'claude', model: Setup.fable } as Api.Detail['setup'],
        status: 'running',
        working: { since: now },
      },
      [
        {
          budget: null,
          error: null,
          funded: '0',
          funders: [],
          id: 7,
          left: '0',
          model: 'boundless/openai/gpt-6.2-sol',
          parent: null,
          result: '',
          role: 'solver',
          spent: null,
          starved: false,
          state: 'running',
          task: 'Test sparse seeds',
          thinking: 'xhigh',
          who: 'solver',
        },
      ],
    )
    const leadThread = active.threads.find((t) => t.kind === 'lead')
    const branchThread = active.threads.find((t) => t.kind === 'branch')
    if (
      specFable !== 'claude-fable-5.2 · high' ||
      specCodex !== 'gpt-6.2-sol · xhigh' ||
      specFlash !== 'deepseek-v4.1-flash-1017 · medium' ||
      typedBranch.model !== 'boundless/openai/gpt-6.2-sol' ||
      typedBranch.thinking !== 'xhigh' ||
      leadThread?.model !== 'claude-fable-5.2' ||
      leadThread?.thinking !== 'high' ||
      branchThread?.model !== 'gpt-6.2-sol' ||
      branchThread?.thinking !== 'xhigh'
    ) {
      fail(
        named.agentModelThinking,
        'agent model/thinking missing: ' + JSON.stringify({ branchThread, leadThread, specCodex, specFable, specFlash, typedBranch }),
      )
    }
    steps++
    const strippedRepo = Topic.subagentTask(
      '\nCONTEXT: You work in a public swarm repo "solve-p-np" on nanoversion (read with tools.nanoversion_read({repo:"solve-p-np", pa',
    )
    const strippedDetail = Topic.splitTitle(
      '**Completed: Formalize why decision+UP fails**\nP versus NP is not solved, and nothing here bears on it. This turn completed two board items (#146, #147) and isolated the missing separation.',
    )
    if (strippedRepo !== '' || /not solved|nothing here bears/i.test(strippedDetail.detail)) {
      fail(named.topicTitles, 'topic cleanup leaked boilerplate: ' + JSON.stringify({ strippedDetail, strippedRepo }))
    }

    steps++
    failCreditWorld.swarm.log('status', 'lead step', 'L'.repeat(120), { who: null })
    failCreditWorld.swarm.log('status', 'subagent step', 'S'.repeat(120), { who: 'solver' })
    const batched = failCreditWorld.swarm.lanes(['agent', 'solver'], 10, 40)
    const leadRow = batched.lanes['agent']?.at(-1)
    const solverRow = batched.lanes['solver']?.at(-1)
    if (
      batched.last < 2 ||
      !leadRow ||
      leadRow.text !== 'lead step' ||
      (leadRow.detail?.length ?? 0) > 40 ||
      !solverRow ||
      solverRow.text !== 'subagent step' ||
      (solverRow.detail?.length ?? 0) > 40
    ) {
      fail(named.traceLaneFilter, 'Swarm.lanes batch failed: ' + JSON.stringify({ batched }))
    }
  } finally {
    failCreditWorld.restore()
  }

  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = {
  live_hardening: liveHardening,
}

const seeds = ['1', '2']

export const canaries: Canary[] = [
  {
    flip: mutant(
      'hardening.vault-dedupe',
      'src/worker/Filled.ts',
      'export const guards = { dedupeVault: true, warmVault: true }',
      'export const guards = { dedupeVault: false, warmVault: true }',
    ),
    invariant: named.vaultDedupe,
    name: 'hardening.vault-dedupe',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant(
      'hardening.vault-warm',
      'src/worker/Filled.ts',
      'export const guards = { dedupeVault: true, warmVault: true }',
      'export const guards = { dedupeVault: true, warmVault: false }',
    ),
    invariant: named.vaultWarm,
    name: 'hardening.vault-warm',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.egress-short-circuit', 'src/worker/FairEgress.ts', '  shortCircuitExhausted: true,', '  shortCircuitExhausted: false,'),
    invariant: named.egressShortCircuit,
    name: 'hardening.egress-short-circuit',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.workers-fail-closed', 'src/worker/Workers.ts', '  failClosedCredit: true,', '  failClosedCredit: false,'),
    invariant: named.workersFailClosed,
    name: 'hardening.workers-fail-closed',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.workers-release-404', 'src/worker/Workers.ts', '  releaseMissingWorker: true,', '  releaseMissingWorker: false,'),
    invariant: named.workersRelease404,
    name: 'hardening.workers-release-404',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.workers-cap-retries', 'src/worker/Workers.ts', '  capFailedRetries: true,', '  capFailedRetries: false,'),
    invariant: named.workersCapRetries,
    name: 'hardening.workers-cap-retries',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.workers-rate-limit', 'src/worker/Workers.ts', '  rateLimitProposals: true,', '  rateLimitProposals: false,'),
    invariant: named.workersRateLimit,
    name: 'hardening.workers-rate-limit',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant(
      'hardening.rider-plan-label',
      'src/web/activity.ts',
      "  const memberPlan = member.plans?.length ? member.plans.map((one) => planLabels[one]).join(' / ') : label",
      '  const memberPlan = label',
    ),
    invariant: named.riderPlanLabel,
    name: 'hardening.rider-plan-label',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.funded-clears-rest', 'src/worker/Swarm.ts', "    Pool.clearCreditRest(this.kv)\n    this.cue('credit')", "    this.cue('credit')"),
    invariant: named.fundedClearsRest,
    name: 'hardening.funded-clears-rest',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.ignore-billing-stuck', 'src/worker/Turns.ts', 'ignoreBillingStuck: true,', 'ignoreBillingStuck: false,'),
    invariant: named.ignoreBillingStuck,
    name: 'hardening.ignore-billing-stuck',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.workers-respect-hold', 'src/worker/Workers.ts', '  respectHold: true,', '  respectHold: false,'),
    invariant: named.workersRespectHold,
    name: 'hardening.workers-respect-hold',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.workers-stop-archive', 'src/worker/Workers.ts', '  stopOnArchive: true,', '  stopOnArchive: false,'),
    invariant: named.workersStopArchive,
    name: 'hardening.workers-stop-archive',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.store-list-free-plans', 'src/worker/Store.ts', 'listFreePlans: true', 'listFreePlans: false'),
    invariant: named.storeListFreePlans,
    name: 'hardening.store-list-free-plans',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.flight-not-stalled', 'src/worker/Turns.ts', '  flightNotStalled: true,', '  flightNotStalled: false,'),
    invariant: named.flightNotStalled,
    name: 'hardening.flight-not-stalled',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.follow-active-signals', 'src/worker/Follow.ts', 'activeSignals: true,', 'activeSignals: false,'),
    invariant: named.followActiveSignals,
    name: 'hardening.follow-active-signals',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.e2b-expire-sandboxes', 'src/worker/E2b.ts', 'expireSandboxes: true,', 'expireSandboxes: false,'),
    invariant: named.e2bExpireSandboxes,
    name: 'hardening.e2b-expire-sandboxes',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant(
      'hardening.shelf-safe-decode',
      'src/worker/Shelf.ts',
      'export const guards = { safeDecode: true }',
      'export const guards = { safeDecode: false }',
    ),
    invariant: named.shelfSafeDecode,
    name: 'hardening.shelf-safe-decode',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.topic-titles', 'src/shared/Topic.ts', '  stripBoilerplate: true,', '  stripBoilerplate: false,'),
    invariant: named.topicTitles,
    name: 'hardening.topic-titles',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.crew-sanitize', 'src/shared/Crew.ts', '  sanitizeInternalError: true,', '  sanitizeInternalError: false,'),
    invariant: named.crewSanitize,
    name: 'hardening.crew-sanitize',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.agent-model-thinking', 'src/shared/Setup.ts', '  includeThinking: true,', '  includeThinking: false,'),
    invariant: named.agentModelThinking,
    name: 'hardening.agent-model-thinking',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.egress-429-resting', 'src/worker/FairEgress.ts', '  rateLimitWhenResting: true,', '  rateLimitWhenResting: false,'),
    invariant: named.egress429Resting,
    name: 'hardening.egress-429-resting',
    scenario: 'live_hardening',
    seeds,
  },
  {
    flip: mutant('hardening.trace-lane-filter', 'src/shared/Trace.ts', '  filterLaneByWho: true,', '  filterLaneByWho: false,'),
    invariant: named.traceLaneFilter,
    name: 'hardening.trace-lane-filter',
    scenario: 'live_hardening',
    seeds,
  },
]
