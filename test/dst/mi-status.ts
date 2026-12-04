import type * as DriveModule from '../../src/shared/Drive.ts'
import type * as StatusModule from '../../src/shared/Status.ts'
import type * as PhaseModule from '../../src/worker/Phase.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

export const limits = { cases: 300 }

const swarm = { balance: '2.000000', remaining: '0.500000', status: 'funding', why: null } as const

async function status(seed: string): Promise<Outcome> {
  const random = rng('status', seed)
  const { fail, holds, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  const Status = await load<typeof StatusModule>('src/shared/Status.ts')
  const Drive = await load<typeof DriveModule>('src/shared/Drive.ts')
  const Phase = await load<typeof PhaseModule>('src/worker/Phase.ts')
  applied()
  a.as('a running swarm with money is working, and one out of money needs money even while a turn ends')
  {
    a.deepEqual(Status.standing({ ...swarm, status: 'running' }), { action: null, mood: 'live', word: 'Working' })
    a.deepEqual(Status.standing({ ...swarm, remaining: '0.000000', status: 'running' }), {
      action: 'Ride it to keep it going',
      mood: 'money',
      word: 'Needs money',
    })
    a.equal(Status.pill('Working'), 'Working now')
  }
  a.as('a running swarm whose turns keep failing with money left is stuck, not working and not short of money')
  {
    const stuck = { balance: '56.710051', remaining: '27.983248', status: 'running', why: 'stuck' } as const
    a.deepEqual(Status.standing(stuck), { action: null, mood: 'stuck', word: 'Stuck' })
    a.equal(Status.pill('Stuck'), 'Stuck')
    a.ok(!Status.live(stuck))
    a.equal(Status.word({ ...stuck, remaining: '0.010000' }), 'Needs money')
  }
  a.as('a swarm paused because its board stopped on items that made no progress says Stuck, not Starting')
  {
    const misses = random.int(1, 9)
    const halted = { drive: { misses, question: 'What should it try instead?', why: 'stuck' as const }, why: 'idle' as const }
    a.equal(Phase.halt(halted), 'stuck')
    a.equal(Phase.halt({ why: 'idle' }), 'idle')
    a.equal(Phase.halt({ drive: { why: 'met' }, why: 'idle' }), 'idle')
    a.deepEqual(Status.standing({ ...swarm, why: Phase.halt(halted) }), { action: null, mood: 'stuck', word: 'Stuck' })
    a.equal(Status.word({ ...swarm, remaining: '0.010000', why: 'stuck' }), 'Needs money')
  }
  a.as('a swarm paused for money while it still holds enough is stuck on refused payments')
  {
    a.equal(Status.word({ ...swarm, why: 'money' }), 'Stuck')
    a.equal(Status.word({ ...swarm, status: 'funding', why: 'money' }), 'Stuck')
    a.equal(Status.word({ ...swarm, remaining: '0.010000', why: 'money' }), 'Needs money')
  }
  a.as('a swarm nobody backed is new, and one with money but no first step is starting')
  {
    a.deepEqual(Status.standing({ ...swarm, balance: '0.000000', status: 'funding', why: 'unfunded' }), {
      action: 'Ride it to start it',
      mood: 'new',
      word: 'Not started',
    })
    a.deepEqual(Status.standing({ ...swarm, status: 'funding', why: null }), { action: null, mood: 'live', word: 'Starting' })
    a.equal(Status.word({ ...swarm, why: 'idle' }), 'Paused')
    a.equal(Status.word({ ...swarm, why: 'rest' }), 'Paused')
    a.equal(Status.word(swarm), 'Starting')
    a.deepEqual(Status.standing({ ...swarm, remaining: '0.010000' }), { action: 'Ride it to keep it going', mood: 'money', word: 'Needs money' })
  }
  a.as('an archived swarm is stopped whatever else it says, and a tree with nodes in flight is working')
  {
    a.equal(Status.word({ ...swarm, archivedAt: 1, status: 'running' }), 'Stopped')
    a.equal(Status.word({ ...swarm, archivedAt: 1, remaining: '0.000000' }), 'Stopped')
    a.equal(Status.word({ ...swarm, inFlight: 2, remaining: '0.000000', status: 'funding' }), 'Working')
    a.equal(Status.word({ ...swarm, archivedAt: 1, inFlight: 2 }), 'Stopped')
  }
  a.as('every word has one pill, one line and a rail tag only when riders need to know')
  {
    for (const word of Status.words) {
      a.ok(Status.pill(word))
      a.ok(Status.line(word))
    }
    a.equal(Status.tag('Working'), 'working now')
    a.equal(Status.tag('Stuck'), 'stuck')
    a.equal(Status.tag('Needs money'), 'needs money')
    a.equal(Status.tag('Starting'), null)
    a.deepEqual([Status.pill('Stopped'), Status.tag('Stopped')], ['Archived', 'archived'])
    a.match(Status.line('Needs money'), /Needs more money/)
    a.doesNotMatch(Status.line('Stuck'), /model call|tool call|session|minutes/)
  }
  a.as('a money pause the server calls out of money needs money even with money left on paper, and the page says the server reason')
  {
    const megakernel = {
      balance: '100.519583',
      reason: Status.reasons.broke,
      remaining: '5.033962',
      setup: { most: '220480' } as never,
      status: 'paused',
      why: 'money',
    } as const
    a.equal(Status.word(megakernel), 'Needs money')
    a.equal(Status.told(megakernel), 'Out of money. Ride it to keep it going.')
    a.equal(Status.word({ ...megakernel, reason: undefined }), 'Stuck')
    const sponsored = { ...megakernel, reason: Status.reasons.sponsor }
    a.equal(Status.word(sponsored), 'Stuck')
    a.match(Status.told(sponsored), /^Waiting on Tempo, not on money/)
    a.doesNotMatch(Status.told(sponsored), /fee sponsor|gateway/)
    a.equal(Status.badge(sponsored), 'Waiting on Tempo')
    a.equal(Status.badge(megakernel), 'Needs money')
    a.equal(Status.badge({ ...megakernel, reason: undefined }), 'Stuck')
    const live = {
      balance: '56.710051',
      failure: { status: 503 },
      reason: Status.reasons.sponsor,
      remaining: '27.973444',
      status: 'paused',
      why: 'money',
    } as const
    a.deepEqual(
      [Status.badge(live), Status.told(live)],
      ['Waiting on Tempo', Status.reasons.sponsor],
      'the P = NP detail: pill, Board line and ride box all say the sponsor reason',
    )
    a.equal(
      Status.told({
        ...live,
        reason:
          "Waiting on the gateway's fee sponsor: the gateway cannot pay the network fee for its AI calls right now, though the swarm has money. It tries again by itself.",
      }),
      Status.reasons.sponsor,
      'a sponsor wait from an object one version behind reads in the current words',
    )
    a.equal(
      Status.told({ ...megakernel, reason: Status.failing(503), status: 'running', why: 'stuck' }),
      'Its AI calls keep failing (error 503). It tries again by itself.',
    )
    a.equal(Status.told({ ...megakernel, reason: null, status: 'running', why: 'stuck' }), Status.line('Stuck'))
    a.equal(Status.told({ ...megakernel, reason: 'stale', status: 'running', why: null }), Status.line('Working'))
    const staleUnusable =
      "Paused: the agent's session became unusable again (its turns keep failing with restarts or host crashes), and the swarm already started 3 fresh sessions in the last 24 hours, its daily limit."
    a.equal(
      Status.told({ ...swarm, reason: staleUnusable, remaining: '0.010000', status: 'paused', why: 'stuck' }),
      Status.line('Needs money'),
      'a Needs money swarm never displays a stale non-money pause reason',
    )
    a.equal(
      Status.told({ ...swarm, reason: Status.resting.idle, remaining: '0.000000', status: 'paused', why: 'idle' }),
      Status.line('Needs money'),
      'a Needs money swarm drops a stale idle reason',
    )
    a.equal(
      Status.told({ ...megakernel, reason: Status.short({ left: '10000', needs: '220480', remaining: '10000' }) }),
      Status.short({ left: '10000', needs: '220480', remaining: '10000' }),
      'a Needs money swarm keeps a money-specific reason',
    )
  }
  a.as('counts and rank count only swarms that are really working')
  {
    const now = 10_000_000
    const working = { ...swarm, createdAt: 1, status: 'running', updatedAt: now } as const
    const stuck = { ...working, why: 'stuck' } as const
    a.equal(Status.count([working, stuck]).running, 1)
    a.ok(Status.lively(working, now) > Status.lively(stuck, now))
  }
  a.as('a swarm paused for money while it holds a step of it is one whose payments are refused')
  {
    a.ok(Status.refused({ ...swarm, status: 'paused', why: 'money' }))
    a.ok(!Status.refused({ ...swarm, remaining: '0.010000', status: 'paused', why: 'money' }))
    a.ok(!Status.refused({ ...swarm, status: 'running', why: null }))
    a.ok(!Status.refused({ ...swarm, balance: '0.000000', remaining: '0.000000', status: 'funding', why: 'unfunded' }))
  }
  a.as('a fee-sponsor wait comes from structured fields, so the pill, rail and Board line agree with objects one version apart')
  {
    const pnp = { balance: '56.710051', remaining: '27.973444', status: 'paused', why: 'money' } as const
    const failure = {
      at: 1795594180114,
      code: 'api_error',
      message: "Tempo Agents cannot pay the network fee to open your key's channel right now: its fee sponsor is out of funds. The team has been alerted.",
      route: 'Messages',
      status: 503,
    }
    const older =
      "Waiting on the gateway's fee sponsor: the gateway cannot pay the network fee for its AI calls right now, though the swarm has money. It tries again by itself."
    const details = {
      'old sentence': { ...pnp, failure: null, reason: older },
      'old sentence with its failure, as production serves P = NP': { ...pnp, failure, reason: older, waiting: null },
      'new sentence': { ...pnp, failure: null, reason: Status.reasons.sponsor },
      'failure only': { ...pnp, failure, reason: null },
      'structured field only': { ...pnp, reason: 'any words at all', waiting: 'tempo' },
      'stuck while running on the sponsor': { ...pnp, failure, reason: null, status: 'running', why: 'stuck' },
    } as const
    for (const [name, detail] of Object.entries(details)) {
      a.equal(Status.waiting(detail), 'tempo', name)
      a.equal(Status.badge(detail), 'Waiting on Tempo', name)
      a.equal(Status.tagged(detail), 'waiting on Tempo', name)
      a.equal(Status.told(detail), Status.reasons.sponsor, name)
    }
    const refused = { ...pnp, failure: { ...failure, message: 'boom', status: 500 }, reason: Status.reasons.refused }
    a.deepEqual([Status.waiting(refused), Status.badge(refused), Status.tagged(refused)], [null, 'Stuck', 'stuck'])
    const broke = { ...pnp, remaining: '0.010000', waiting: 'tempo' } as const
    a.deepEqual([Status.badge(broke), Status.tagged(broke)], ['Needs money', 'needs money'], 'out of money wins over a stale wait')
    const working = { ...pnp, failure, status: 'running', why: null, waiting: 'tempo' } as const
    a.deepEqual([Status.waiting(working), Status.badge(working), Status.tagged(working)], [null, 'Working now', 'working now'])
  }
  a.as('a summary, the rail and lists read, says Waiting on Tempo from its waiting field alone')
  {
    const summary = { balance: '56.710051', remaining: '27.973444', status: 'paused', waiting: 'tempo', why: 'money' } as const
    a.equal(Status.word(summary), 'Stuck')
    a.equal(Status.tagged(summary, Status.word(summary)), 'waiting on Tempo')
    a.equal(Status.badge(summary, Status.word(summary)), 'Waiting on Tempo')
    const previous = { ...summary, waiting: undefined }
    a.deepEqual(
      [Status.tagged(previous), Status.badge(previous)],
      ['stuck', 'Stuck'],
      'a row an older object projected, without the field, still reads as before',
    )
  }
  a.as('a running swarm with money left is working even below one step of fuel')
  {
    a.equal(Status.word({ ...swarm, remaining: '0.010000', status: 'running' }), 'Working')
    a.equal(Status.word({ ...swarm, remaining: '0.000000', status: 'running' }), 'Needs money')
  }
  a.as('a paused swarm that waits for a note or a ride says Paused, with its reason')
  {
    const idle = { ...swarm, reason: Status.resting.idle, status: 'paused', why: 'idle' } as const
    a.deepEqual(Status.standing(idle), { action: null, mood: 'new', word: 'Paused' })
    a.equal(Status.told(idle), Status.resting.idle)
    a.equal(Status.badge(idle), 'Paused')
    a.equal(Status.word({ ...swarm, why: 'costly' }), 'Paused')
  }
  a.as('a swarm on its plan never needs money and says it runs on its plan')
  {
    const planned = { ...swarm, remaining: '0.000000', setup: { harness: 'antigravity', most: '220480' } as never, status: 'paused', why: 'idle' } as const
    a.equal(Status.word(planned), 'Paused')
    a.equal(Status.money(planned), 'Runs on its plan')
    const boarded = { ...swarm, board: { source: 'plan' }, remaining: '0.000000', setup: null, status: 'running' } as const
    a.equal(Status.word(boarded), 'Working')
    const credit = { ...planned, board: { source: 'credit' }, setup: { harness: 'claude', most: '440960' } as never } as const
    a.equal(Status.word(credit), 'Needs money')
    a.equal(Status.money(credit), 'Out of money')
    a.equal(Status.money({ ...swarm, remaining: '27.973444' }), '$27.97 left')
  }
  a.as('the listing and the swarm page show one money word')
  {
    const setup = { harness: 'claude', most: '440960' } as never
    const summary = { ...swarm, remaining: '0.893156', setup, status: 'paused', why: 'stuck' } as const
    const detail = { ...summary, board: { source: 'plan' } } as const
    a.equal(Status.money(summary), '$0.89 left')
    a.equal(Status.money(detail), Status.money(summary))
    a.equal(Status.broke(detail), Status.broke(summary))
  }
  a.as('a resting pause says why it rests, not that it is out of money')
  {
    for (const pause of [{ why: 'idle' }, { failures: 3, why: 'rest' }, { wanted: '220480', why: 'costly' }] as const) {
      a.equal(Phase.reason(pause), Status.resting[pause.why])
      a.equal(Phase.cause(pause), 'resting')
    }
    a.equal(Phase.cause({ why: 'unfunded' }), 'unfunded')
  }
  a.as('the money word comes from the typed cause, not from the words of the reason')
  {
    const paused = { ...swarm, status: 'paused', why: 'money' } as const
    a.equal(Status.word({ ...paused, cause: 'starved', reason: 'Any words at all.' }), 'Needs money')
    a.equal(Status.word({ ...paused, cause: 'refused', reason: Status.reasons.broke }), 'Stuck')
    a.equal(Status.word({ ...paused, reason: Status.reasons.broke }), 'Needs money', 'an object one version behind sends no cause')
  }
  a.as('no reason or pill a rider sees names the infrastructure behind it')
  {
    const infra = /gateway|sponsor|Browserbase|E2B|Modal/
    for (const provider of ['browserbase', 'e2b', 'gateway', 'modal'] as const) {
      for (const spent of [false, true]) a.doesNotMatch(Status.outage(provider, spent), infra)
      const held = { ...swarm, status: 'paused', waiting: provider, why: 'provider' } as const
      a.doesNotMatch(Status.badge(held), infra)
      a.doesNotMatch(Status.told(held), infra)
    }
    a.doesNotMatch(Status.short({ left: '1000', needs: '5000000', remaining: '9000000' }), infra)
    const question = Drive.reason({
      misses: 4,
      question: 'Stuck, here is why:\n- #81 Run it: E2B refused the machine ("treasury cannot cover E2B now")',
      why: 'stuck',
    })
    const halts = [
      { from: 'reset', plan: 'claude', tries: 1, until: 1, why: 'limited' },
      { plan: 'antigravity', why: 'revoked' },
      { plan: 'codex', why: 'revoked' },
      { why: 'met' },
      { cap: 9, turns: 9, why: 'capped' },
      { misses: 4, question, why: 'stuck' },
    ] as const
    for (const halt of halts) {
      const card = Drive.card(halt)
      holds(
        'the stuck card is one short line',
        !card.includes('\n') && !card.includes(question) && card.split(' ').length <= 8,
        JSON.stringify(halt) + ' showed ' + card,
      )
      a.doesNotMatch(card, /gateway|sponsor|Browserbase|E2B|Modal|treasury/i)
    }
  }
  const whys = [null, 'money', 'stuck', 'unfunded', 'idle', 'rest'] as const
  for (let at = 0; at < limits.cases; at++) {
    const status = random.pick(['funding', 'running', 'paused'] as const)
    const one = {
      archivedAt: random.chance(0.15) ? 1 : null,
      balance: random.pick(['0.000000', '0.010000', '2.000000', '56.710051']),
      inFlight: random.chance(0.2) ? random.int(1, 3) : 0,
      reason: random.pick([undefined, null, Status.reasons.broke, Status.reasons.sponsor, 'stale']),
      remaining: random.pick(['0.000000', '0.010000', '0.500000', '27.973444']),
      status,
      waiting: random.pick([undefined, null, 'tempo'] as const),
      why:
        status === 'running'
          ? random.pick([null, 'stuck'] as const)
          : status === 'paused'
            ? random.pick(whys.filter((why) => why !== null))
            : random.pick(whys),
    }
    const word = Status.word(one)
    holds('one word', Status.words.includes(word) && !!Status.pill(word) && !!Status.line(word), JSON.stringify(one) + ' read ' + word)
    if (one.archivedAt) holds('archived is stopped', word === 'Stopped', JSON.stringify(one) + ' read ' + word)
    else if (one.inFlight) holds('in flight is working', word === 'Working', JSON.stringify(one) + ' read ' + word)
    if (!one.archivedAt && !one.inFlight && one.status === 'running' && one.why === 'stuck' && word !== 'Needs money')
      holds('stuck is not working', word === 'Stuck', JSON.stringify(one) + ' read ' + word)
    holds('live is working', Status.live(one) === (word === 'Working'), JSON.stringify(one) + ' live ' + Status.live(one))
    if (!one.archivedAt && !one.inFlight && one.status === 'running' && !one.why && Number(one.remaining) > 0)
      holds('a running swarm with money left is working', word === 'Working', JSON.stringify(one) + ' read ' + word)
    if (!one.archivedAt && !one.inFlight && one.status === 'paused' && (one.why === 'idle' || one.why === 'rest') && word !== 'Needs money')
      holds('a resting swarm is paused', word === 'Paused', JSON.stringify(one) + ' read ' + word)
    if (word === 'Needs money') {
      const said = Status.told(one)
      holds('needs money never tells a non-money reason', said === Status.line('Needs money') || Status.starved(said), JSON.stringify(one) + ' told ' + said)
    }
    const listed = { ...one, setup: random.pick([null, { harness: 'claude', most: '440960' }, { harness: 'antigravity', most: '220480' }] as never[]) }
    const page = { ...listed, board: random.pick([null, { source: null }, { source: 'plan' }, { source: 'credit' }] as const) }
    holds(
      'the listing and the swarm page show one money word',
      Status.money(listed) === Status.money(page) && Status.broke(listed) === Status.broke(page),
      JSON.stringify(page) + ' listed ' + Status.money(listed) + ' but its page read ' + Status.money(page),
    )
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { status }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant(
      'status.archived',
      'src/shared/Status.ts',
      "if (swarm.archivedAt || swarm.status === 'archived') return",
      "if (swarm.status === 'archived') return",
    ),
    invariant: 'archived is stopped',
    name: 'status.archived',
    scenario: 'status',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('status.stuck', 'src/shared/Status.ts', "why === 'provider' || why === 'stuck')", "why === 'provider')"),
    invariant: 'stuck is not working',
    name: 'status.stuck',
    scenario: 'status',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant(
      'status.paused.stuck',
      'src/shared/Status.ts',
      "why === 'provider' || why === 'stuck')",
      "why === 'provider' || (now.state === 'running' && why === 'stuck'))",
    ),
    invariant: 'a swarm paused because its board stopped on items that made no progress says Stuck, not Starting',
    name: 'status.paused.stuck',
    scenario: 'status',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('phase.halt.stuck', 'src/worker/Phase.ts', "return driven(pause)?.why === 'stuck' ? 'stuck' : pause.why", 'return pause.why'),
    invariant: 'a swarm paused because its board stopped on items that made no progress says Stuck, not Starting',
    name: 'phase.halt.stuck',
    scenario: 'status',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant(
      'status.running',
      'src/shared/Status.ts',
      "if (now.state === 'running' && !now.stuck && Number(swarm.remaining) > 0) return",
      "if (now.state === 'running' && !now.stuck && fueled(swarm)) return",
    ),
    invariant: 'a running swarm with money left is working',
    name: 'status.running',
    scenario: 'status',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('status.paused', 'src/shared/Status.ts', "mood: 'new', word: 'Paused' }", "mood: 'live', word: 'Starting' }"),
    invariant: 'a resting swarm is paused',
    name: 'status.paused',
    scenario: 'status',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('status.plan', 'src/shared/Status.ts', '(!planned(swarm) && !fueled(swarm))', '!fueled(swarm)'),
    invariant: 'a swarm on its plan never needs money and says it runs on its plan',
    name: 'status.plan',
    scenario: 'status',
    seeds: ['1'],
  },
  {
    flip: mutant('status.plan.board', 'src/shared/Status.ts', "swarm.board?.source ? swarm.board.source === 'plan' : ", ''),
    invariant: 'a swarm on its plan never needs money and says it runs on its plan',
    name: 'status.plan.board',
    scenario: 'status',
    seeds: ['1'],
  },
  {
    flip: mutant(
      'phase.resting',
      'src/worker/Phase.ts',
      "if (pause.why !== 'money') return resting[pause.why]",
      "if (pause.why !== 'money') return reasons.broke",
    ),
    invariant: 'a resting pause says why it rests, not that it is out of money',
    name: 'phase.resting',
    scenario: 'status',
    seeds: ['1'],
  },
  {
    flip: mutant(
      'status.cause',
      'src/shared/Status.ts',
      "swarm.cause === undefined ? starved(swarm.reason) : swarm.cause === 'starved'",
      'starved(swarm.reason)',
    ),
    invariant: 'the money word comes from the typed cause, not from the words of the reason',
    name: 'status.cause',
    scenario: 'status',
    seeds: ['1'],
  },
  {
    flip: mutant('status.infra', 'src/shared/Status.ts', "e2b: { many: true, noun: 'its machines' }", "e2b: { many: true, noun: 'E2B' }"),
    invariant: 'no reason or pill a rider sees names the infrastructure behind it',
    name: 'status.infra',
    scenario: 'status',
    seeds: ['1'],
  },
  {
    flip: mutant(
      'status.money.board',
      'src/shared/Status.ts',
      "  if (Setup.planned(swarm.setup)) return 'Runs on its plan'",
      "  if (planned(swarm as Stood)) return 'Runs on its plan'",
    ),
    invariant: 'the listing and the swarm page show one money word',
    name: 'status.money.board',
    scenario: 'status',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('drive.card.stuck', 'src/shared/Drive.ts', "      return 'Stuck · waiting for a reply'", '      return halt.question'),
    invariant: 'the stuck card is one short line',
    name: 'drive.card.stuck',
    scenario: 'status',
    seeds: ['1'],
  },
  {
    flip: mutant('status.pill.stuck', 'src/shared/Status.ts', "  Stuck: 'Stuck',\n", "  Stuck: 'Retrying',\n"),
    invariant: 'a running swarm whose turns keep failing with money left is stuck, not working and not short of money',
    name: 'status.pill.stuck',
    scenario: 'status',
    seeds: ['1'],
  },
  {
    flip: mutant(
      'status.told.money',
      'src/shared/Status.ts',
      "if (word === 'Needs money') return starved(swarm.reason) && swarm.reason ? swarm.reason : line(word)",
      "if (word === 'Needs money') return swarm.reason || line(word)",
    ),
    invariant: 'needs money never tells a non-money reason',
    name: 'status.told.money',
    scenario: 'status',
    seeds: ['1', '2', '3'],
  },
]
