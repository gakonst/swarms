import type { Detail } from '../../src/shared/Api.ts'
import type * as Drive from '../../src/shared/Drive.ts'
import type * as NowModule from '../../src/web/now.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = { rounds: 400 }

const named = {
  consistent: 'every swarm state yields one consistent badge and headline that never contradict each other or mention a non-existent thread',
  money: 'a swarm that needs money never shows a stale session-unusable pause message and offers backing on hosted swarms',
  working: 'a working swarm names its active board item when one is in flight and links to live traces',
  actionable: 'every blocked or halted non-archived swarm says what happened and offers a valid next action when one exists',
  pool: 'a resting solo lender never gets unlend as the primary CTA and rotating pools report rotation clearly',
}

function makeDetail(parts: Partial<Detail>): Detail {
  return {
    about: null,
    ai: null,
    answer: null,
    archivedAt: null,
    balance: '7.000000',
    board: null,
    code: null,
    contributions: [],
    contributors: 2,
    cover: null,
    createdAt: 1_700_000_000_000,
    failure: null,
    feed: [],
    form: 'agent',
    goal: 'Port libyaml to safe Rust.',
    hands: [],
    id: '15b9068e09f8',
    lenders: [],
    machines: 0,
    nickname: 'port-libyaml-to-safe-rust',
    notes: [],
    picture: null,
    pool: '4.525729',
    problem: null,
    reason: null,
    remaining: '4.525729',
    setup: null,
    spent: '2.474271',
    status: 'paused',
    title: 'Port libyaml to safe Rust',
    updatedAt: 1_700_000_000_000,
    updates: [],
    waiting: null,
    why: null,
    working: null,
    ...parts,
  }
}

async function describe(seed: string): Promise<Outcome> {
  const random = rng('now', 'describe', seed)
  const { fail, violations } = recorder()
  const Now = await load<typeof NowModule>('src/web/now.ts')
  applied()
  let steps = 0
  const stalePause =
    "Paused: the agent's session became unusable again (its turns keep failing with restarts or host crashes), and the swarm already started 3 fresh sessions in the last 24 hours, its daily limit. Reply in this thread to start it again."
  for (let round = 0; round < limits.rounds; round++) {
    steps++
    const archived = random.chance(0.1)
    const status = archived ? 'archived' : random.pick(['running', 'paused', 'funding'] as const)
    const why =
      status === 'running'
        ? random.pick([null, 'stuck'] as const)
        : status === 'paused'
          ? random.pick(['stuck', 'money', 'provider', 'idle', 'rest', null] as const)
          : random.pick([null, 'unfunded'] as const)
    const broke = random.chance(0.25)
    const remaining = broke ? '0.000000' : '4.525729'
    const balance = status === 'funding' && broke ? '0.000000' : '7.000000'
    const crew = random.pick(['both', 'hosted', 'connected'] as const)
    const hasHalt = status === 'paused' && random.chance(0.5)
    const haltKind = random.pick(['limited', 'revoked', 'met', 'capped', 'stuck'] as const)
    const halt: Drive.Halt | null = !hasHalt
      ? null
      : haltKind === 'limited'
        ? { from: 'reset', plan: 'claude', tries: 1, until: 1_700_003_600_000, why: 'limited' }
        : haltKind === 'revoked'
          ? { plan: 'claude', why: 'revoked' }
          : haltKind === 'met'
            ? { why: 'met' }
            : haltKind === 'capped'
              ? { cap: 40, turns: 40, why: 'capped' }
              : { misses: 3, question: stalePause, why: 'stuck' }
    const activeItem: Drive.Item = {
      at: 1_700_000_000_000,
      id: 21,
      message: 10,
      source: 'lead',
      state: 'flying',
      title: 'Move scanner to bytes',
      turn: 10,
      why: null,
    }
    const items: Drive.Item[] = status === 'running' && !why ? [activeItem] : []
    const board: Drive.Board = {
      cap: haltKind === 'capped' ? 40 : null,
      counts: { dead: 1, done: 10, flying: items.length, held: 0, open: 0 },
      crew,
      ...(halt ? { halt, state: 'paused' as const } : { halt: null, state: 'driving' as const }),
      items,
      peers: [],
      plan: 'claude',
      root: 1,
      source: random.pick(['plan', 'credit'] as const),
      turns: 12,
    }
    const me: `0x${string}` = '0x00000000000000000000000000000000000000a1'
    const lenders = random.chance(0.5) ? [me] : []
    const swarm = makeDetail({
      archivedAt: archived ? 1_700_000_000_000 : null,
      balance,
      board,
      lenders,
      reason: random.pick([stalePause, "Stuck, here's why: four runs failed. Reply in this thread to start it again.", null] as const),
      remaining,
      status,
      why,
    })
    const out = Now.describe(swarm, { canSteer: true, me, ownAi: true, waiting: random.int(0, 3) })
    if (!out.badge.trim() || !out.headline.trim() || !out.runsOn.trim()) fail(named.consistent, 'empty fields in ' + JSON.stringify(out))
    if (/reply in this thread/i.test(out.headline)) fail(named.consistent, 'headline still says reply in this thread: ' + out.headline)
    if (out.phase === 'stuck' && /^paused:/i.test(out.headline)) fail(named.consistent, 'stuck badge contradicts Paused: headline: ' + out.headline)
    if (out.headline.includes('queued for AI') && /send a message to the ai to restart/i.test(out.headline))
      fail(named.consistent, 'told user to send a message to restart while messages are already queued: ' + out.headline)
    if (out.phase === 'needs-money') {
      if (/session became unusable/i.test(out.headline)) fail(named.money, 'needs-money leaked stale session pause: ' + out.headline)
      if (crew !== 'connected' && out.cta?.action !== 'back') fail(named.money, 'hosted needs-money lacks back cta: ' + JSON.stringify(out.cta))
    }
    if (out.phase === 'working') {
      if (items.length && !out.headline.includes('#21')) fail(named.working, 'working headline missed active item #21: ' + out.headline)
      if (out.cta?.action !== 'traces') fail(named.working, 'working phase lacks traces cta')
    }
    if (out.phase === 'rate-limited' && !out.cta) fail(named.actionable, 'rate-limited has no cta')
    if (out.phase === 'rate-limited' && out.cta?.action === 'unlend') fail(named.pool, 'rate-limited offered unlend as primary cta: ' + JSON.stringify(out.cta))
    if (out.phase === 'stuck' && !out.cta) fail(named.actionable, 'stuck has no cta')
    if (out.phase === 'archived' && out.cta !== null) fail(named.actionable, 'archived offers a cta')
  }
  const me: `0x${string}` = '0x00000000000000000000000000000000000000a1'
  const peer: `0x${string}` = '0x00000000000000000000000000000000000000b2'
  const future = Date.now() + 3600 * 1000
  const soloSwarm = makeDetail({
    board: {
      cap: null,
      counts: { dead: 0, done: 2, flying: 0, held: 0, open: 1 },
      crew: 'both',
      halt: { from: 'reset', plan: 'claude', tries: 1, until: future, why: 'limited' },
      items: [],
      peers: [],
      plan: 'claude',
      root: 1,
      source: 'plan',
      state: 'paused',
      turns: 6,
    },
    lenders: [me],
    lenderPool: { last: me, members: [{ at: 1_700_000_000_000, resting: future, rider: me }] },
    status: 'paused',
  })
  const soloOut = Now.describe(soloSwarm, { canSteer: true, me, ownAi: true })
  if (soloOut.cta?.action === 'unlend') fail(named.pool, 'solo resting lender got unlend as primary cta')
  if (soloOut.secondaryCta?.action !== 'unlend') fail(named.pool, 'solo resting lender missing secondary unlend cta')
  if (!soloOut.pool || soloOut.pool.length !== 1 || soloOut.pool[0]?.state !== 'resting')
    fail(named.pool, 'solo resting lender missing resting pool slot: ' + JSON.stringify(soloOut.pool))
  const rotatingSwarm = makeDetail({
    board: {
      cap: null,
      counts: { dead: 0, done: 3, flying: 1, held: 0, open: 0 },
      crew: 'both',
      halt: null,
      items: [
        {
          at: 1_700_000_000_000,
          id: 21,
          message: 10,
          source: 'lead',
          state: 'flying',
          title: 'Move scanner to bytes',
          turn: 10,
          why: null,
        },
      ],
      peers: [],
      plan: 'claude',
      root: 1,
      source: 'plan',
      state: 'driving',
      turns: 14,
    },
    lenders: [me, peer],
    lenderPool: {
      last: peer,
      members: [
        { at: 1_700_000_000_000, resting: future, rider: me },
        { at: 1_700_000_000_000, resting: null, rider: peer },
      ],
    },
    status: 'running',
  })
  const rotatingOut = Now.describe(rotatingSwarm, { canSteer: true, me, ownAi: true })
  if (!/rotating/i.test(rotatingOut.runsOn)) fail(named.pool, 'rotating pool runsOn did not mention rotating: ' + rotatingOut.runsOn)
  if (!rotatingOut.pool || rotatingOut.pool.length !== 2) fail(named.pool, 'rotating pool missing 2 slots: ' + JSON.stringify(rotatingOut.pool))
  if (rotatingOut.pool?.[0]?.state !== 'resting' || rotatingOut.pool?.[1]?.state !== 'active')
    fail(named.pool, 'rotating pool slot states wrong: ' + JSON.stringify(rotatingOut.pool))
  const staleLedgerSwarm = makeDetail({
    balance: '11.482259',
    pool: '0.015458',
    remaining: '7.015458',
    spent: '4.466801',
    status: 'paused',
    why: 'money',
  })
  const staleOut = Now.describe(staleLedgerSwarm, { canSteer: true, me, ownAi: true })
  const staleBrief = Now.summary(staleLedgerSwarm)
  if (staleOut.runsOn.includes('$7.02') || staleBrief.short.includes('$7.02'))
    fail(named.consistent, 'header/sidebar showed stale ledger $7.02 while pool is $0.015: ' + staleOut.runsOn + ' / ' + staleBrief.short)
  if (!staleOut.runsOn.includes('$0.015') || !staleOut.headline.includes('$0.015'))
    fail(named.consistent, 'header and headline disagreed on spendable amount: ' + staleOut.runsOn + ' / ' + staleOut.headline)
  steps++
  const pausedMoneyResting = Now.describe(
    makeDetail({
      lenderPool: {
        credit: { calls: 0, inFlight: 0, resting: null, spentMicro: 0 },
        last: null,
        members: [
          { at: 1_700_000_000_000, calls: 10, resting: Date.now() + 600_000, rider: '0x0000000000000000000000000000000000000001', spentMicro: 1000 },
          { at: 1_700_000_000_001, calls: 10, resting: Date.now() + 600_000, rider: '0x0000000000000000000000000000000000000002', spentMicro: 1000 },
        ],
      },
      lenders: ['0x0000000000000000000000000000000000000001', '0x0000000000000000000000000000000000000002'],
      pool: '0.011990',
      remaining: '0.011990',
      status: 'paused',
      why: 'money',
    }),
  )
  if (pausedMoneyResting.phase !== 'rate-limited' || pausedMoneyResting.badge !== 'Rate limited') {
    fail(named.pool, 'paused-on-money swarm with all lent accounts resting showed ' + pausedMoneyResting.badge + ' instead of Rate limited')
  }
  const workingAllResting = Now.describe(
    makeDetail({
      board: {
        cap: null,
        counts: { dead: 0, done: 3, flying: 1, held: 0, open: 1 },
        crew: 'both',
        halt: null,
        items: [
          {
            at: 1_700_000_000_000,
            id: 181,
            message: 10,
            source: 'lead',
            state: 'flying',
            title: '**Check the length-key argument**: search exhaustively over small formulas',
            turn: 10,
            why: null,
          },
        ],
        peers: [],
        plan: 'claude',
        root: 1,
        source: 'plan',
        state: 'driving',
        turns: 14,
      },
      lenderPool: {
        credit: { calls: 0, inFlight: 0, resting: null, spentMicro: 0 },
        last: null,
        members: [
          { at: 1_700_000_000_000, calls: 10, resting: Date.now() + 600_000, rider: '0x0000000000000000000000000000000000000001', spentMicro: 1000 },
          { at: 1_700_000_000_001, calls: 10, resting: Date.now() + 600_000, rider: '0x0000000000000000000000000000000000000002', spentMicro: 1000 },
        ],
      },
      lenders: ['0x0000000000000000000000000000000000000001', '0x0000000000000000000000000000000000000002'],
      pool: '0.003200',
      remaining: '0.003200',
      status: 'running',
    }),
  )
  if (workingAllResting.phase !== 'rate-limited' || workingAllResting.badge !== 'Rate limited') {
    fail(named.pool, 'working swarm with all lent accounts resting and $0.0032 spendable showed ' + workingAllResting.badge)
  }
  const workingBoldTitle = Now.describe(
    makeDetail({
      board: {
        cap: null,
        counts: { dead: 0, done: 3, flying: 1, held: 0, open: 0 },
        crew: 'both',
        halt: null,
        items: [
          {
            at: 1_700_000_000_000,
            id: 181,
            message: 10,
            source: 'lead',
            state: 'flying',
            title: '**Check the length-key argument**: search exhaustively over small formulas',
            turn: 10,
            why: null,
          },
        ],
        peers: [],
        plan: 'claude',
        root: 1,
        source: 'plan',
        state: 'driving',
        turns: 14,
      },
      status: 'running',
    }),
  )
  if (workingBoldTitle.headline.includes('**')) {
    fail(named.consistent, 'working headline leaked raw markdown asterisks: ' + workingBoldTitle.headline)
  }
  const pausedActiveSlot = Now.describe(
    makeDetail({
      lenderPool: {
        last: peer,
        members: [
          { at: 1_700_000_000_000, resting: null, rider: me },
          { at: 1_700_000_000_000, resting: null, rider: peer },
        ],
      },
      lenders: [me, peer],
      status: 'paused',
      why: 'stuck',
    }),
  )
  if (pausedActiveSlot.pool?.some((slot) => slot.state === 'active')) {
    fail(named.pool, 'paused swarm marked a lender slot active (running now): ' + JSON.stringify(pausedActiveSlot.pool))
  }

  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { now_describe: describe }

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant('now.thread', 'src/web/now.ts', ".replace(/\\s*Reply in this thread[^.]*\\.?/gi, '')", ".replace(/\\s*NEVER_MATCH/gi, '')"),
    invariant: named.consistent,
    name: 'now.thread',
    scenario: 'now_describe',
    seeds,
  },
  {
    flip: mutant(
      'now.money',
      'src/web/now.ts',
      "(left <= 0 ? 'No spendable funds in the swarm wallet.'",
      "(raw ? raw : left <= 0 ? 'No spendable funds in the swarm wallet.'",
    ),
    invariant: named.money,
    name: 'now.money',
    scenario: 'now_describe',
    seeds,
  },
  {
    flip: mutant(
      'now.working',
      'src/web/now.ts',
      "const active = (board?.items ?? []).find((item) => item.state === 'flying' || item.state === 'held')",
      'const active = undefined as Drive.Item | undefined',
    ),
    invariant: named.working,
    name: 'now.working',
    scenario: 'now_describe',
    seeds,
  },
  {
    flip: mutant(
      'now.archived',
      'src/web/now.ts',
      "      badge: 'Archived',\n      cta: null,",
      "      badge: 'Archived',\n      cta: { action: 'back', label: 'Back' },",
    ),
    invariant: named.actionable,
    name: 'now.archived',
    scenario: 'now_describe',
    seeds,
  },
  {
    flip: mutant(
      'now.pool.rotate',
      'src/web/now.ts',
      "    const cta: Now['cta'] =\n      !lending && canLend\n        ? { action: 'lend', label: 'Lend your account to rotate' }\n        : hosted\n          ? { action: 'back', label: 'Back from $1' }\n          : { action: 'connect', label: 'Connect agent' }",
      "    const cta: Now['cta'] = canLend\n      ? lending\n        ? { action: 'unlend', label: 'Stop lending your account' }\n        : { action: 'lend', label: 'Lend your account' }\n      : { action: 'back', label: 'Back from $1' }",
    ),
    invariant: named.pool,
    name: 'now.pool.rotate',
    scenario: 'now_describe',
    seeds,
  },
  {
    flip: mutant(
      'now.pool.resting-not-money',
      'src/web/now.ts',
      "    if (poolSlots.length > 0 && poolSlots.every((slot) => slot.state === 'resting' && slot.until !== null)) {",
      "    if (false && poolSlots.length > 0 && poolSlots.every((slot) => slot.state === 'resting' && slot.until !== null)) {",
    ),
    invariant: named.pool,
    name: 'now.pool.resting-not-money',
    scenario: 'now_describe',
    seeds,
  },
]
