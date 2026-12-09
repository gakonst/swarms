import type * as NicknameModule from '../../src/shared/Nickname.ts'
import type * as Tree from '../../src/shared/Tree.ts'
import type * as ActivityModule from '../../src/web/activity.ts'
import type * as FundingModule from '../../src/web/funding.ts'
import type * as GroveModule from '../../src/web/grove.ts'
import type * as NamesModule from '../../src/web/names.ts'
import type * as WhyModule from '../../src/web/why.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

function grown(id: string, change: Partial<Tree.Node>, spent: string, left: string): Tree.Node {
  const money = { granted: '0', inherited: '0', left, pledged: left, spent, subtree: { left, pledged: left, spent } } as unknown as Tree.Node['money']
  return {
    by: { address: null, agent: null, handle: 'ada' } as unknown as Tree.Node['by'],
    children: [],
    counts: { 'dead end': 0, funded: 0, 'in flight': 0, proposed: 1, proven: 0 },
    createdAt: 0,
    end: null,
    form: 'lemma',
    funders: [],
    id,
    money,
    needs: [],
    parent: null,
    paused: null,
    proof: null,
    review: false,
    riders: 0,
    run: null,
    spec: '',
    statement: null,
    status: 'proposed',
    title: 'Node ' + id,
    updatedAt: 0,
    ...change,
  }
}

async function webux(seed: string): Promise<Outcome> {
  const random = rng('webux', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  const Why = await load<typeof WhyModule>('src/web/why.ts')
  const Grove = await load<typeof GroveModule>('src/web/grove.ts')
  const Funding = await load<typeof FundingModule>('src/web/funding.ts')
  const Names = await load<typeof NamesModule>('src/web/names.ts')
  const Activity = await load<typeof ActivityModule>('src/web/activity.ts')
  const Nickname = await load<typeof NicknameModule>('src/shared/Nickname.ts')
  applied()

  const amounts = ['0.000000', '0.100000', '0.490000', '0.500000', '2.000000', '6.500000']
  const forms: Tree.Form[] = ['lemma', 'goal', 'triage']
  const statuses: Tree.Status[] = ['proposed', 'proposed', 'proposed', 'funded', 'proven', 'dead end']

  const afters: (() => void)[] = []
  const after = (fn: () => void) => void afters.push(fn)
  const dstCases: [string, () => Promise<void> | void][] = [
    [
      'a node says it ran out only when it did',
      () => {
        for (let round = 0; round < 200; round++) {
          const kids = Array.from({ length: random.int(0, 2) }, (_, index) =>
            grown('k' + round + '.' + index, { status: random.pick(statuses) }, random.pick(amounts), random.pick(amounts)),
          )
          const node = grown('n' + round, { children: kids.map((kid) => kid.id), form: random.pick(forms) }, random.pick(amounts), random.pick(amounts))
          const nodes = Object.fromEntries([node, ...kids].map((one) => [one.id, one]))
          const said = Why.why(node, nodes)
          const short = Grove.needsMoney(node)
          a.equal(said.includes('ran out'), short && Number(node.money.spent) > 0, said + ' for ' + node.money.left + ' left, ' + node.money.spent + ' spent')
          a.equal(said.startsWith('Needs '), short && Number(node.money.spent) === 0, said)
          const open = kids.filter((kid) => !Grove.closed(kid))
          if (!short && open.length) a.equal(said, 'Waits on what grew under it: ' + open.map((kid) => kid.title).join(', '))
          if (!short && !open.length) a.match(said, /^\$[\d.,]+ left, waiting for its (next|first) run\.$/)
        }
        a.equal(Why.why(grown('spent', {}, '1.000000', '6.500000'), {}), '$6.50 left, waiting for its next run.')
        a.equal(Why.why(grown('matching', {}, '0.000000', '2.000000'), {}), '$2.00 left, waiting for its first run.')
        a.equal(Why.why(grown('dry', {}, '1.000000', '0.100000'), {}), 'Its money ran out. Ride it to keep it going.')
      },
    ],
    [
      'a failed add funds is shown as a failure',
      async () => {
        const errors = ['You declined the request in Tempo ID.', 'fetch failed', 'Sign in with Tempo ID first.']
        for (let round = 0; round < 20; round++) {
          let now: FundingModule.Funding = random.chance(0.5) ? Funding.idle : { at: 'added' }
          const error = random.pick(errors)
          const done = await Funding.add(
            () => now,
            (next) => void (now = next),
            () => Promise.reject(new Error(error)),
          )
          a.deepEqual(done, { at: 'failed', error })
          a.deepEqual(now, { at: 'failed', error })
          const again = await Funding.add(
            () => now,
            (next) => void (now = next),
            () => Promise.resolve(random.pick(['received', 'closed', undefined])),
          )
          a.ok(again && again.at !== 'failed', 'a retry after a failure settles anew')
          a.equal(now, again)
        }
        a.deepEqual(Funding.next({ at: 'adding' }, { error: 'x', type: 'failed' }), { at: 'failed', error: 'x' })
        a.equal(Funding.next({ at: 'idle' }, { error: 'x', type: 'failed' }), null)
      },
    ],
    [
      'one add funds at a time',
      async () => {
        for (let round = 0; round < 20; round++) {
          let now: FundingModule.Funding = Funding.idle
          let opened = 0
          const answers: ((status: string) => void)[] = []
          const open = () => {
            opened++
            return new Promise<unknown>((resolve) => void answers.push(resolve))
          }
          const first = Funding.add(
            () => now,
            (next) => void (now = next),
            open,
          )
          const others = Array.from({ length: random.int(1, 3) }, () =>
            Funding.add(
              () => now,
              (next) => void (now = next),
              open,
            ),
          )
          a.equal(opened, 1)
          a.equal(now.at, 'adding')
          a.equal(Funding.next(now, { type: 'reset' }), null)
          const status = random.pick(['received', 'closed'])
          for (const answer of answers) answer(status)
          a.deepEqual(await first, status === 'received' ? { at: 'added' } : { at: 'idle' })
          a.deepEqual(
            await Promise.all(others),
            others.map(() => undefined),
          )
        }
      },
    ],
    [
      'a failed name lookup retries',
      async () => {
        const fetched = globalThis.fetch
        Object.assign(globalThis, { window: globalThis })
        after(() => {
          globalThis.fetch = fetched
          Reflect.deleteProperty(globalThis, 'window')
        })
        for (let round = 0; round < 10; round++) {
          const name = 'name-' + seed + '-' + round
          const failures = random.int(1, 3)
          const free = random.chance(0.5)
          let asked = 0
          globalThis.fetch = async () => {
            asked++
            if (asked <= failures) throw new TypeError('fetch failed')
            return free
              ? Response.json({ code: 'not_found', detail: 'No such name.', status: 404 }, { status: 404 })
              : Response.json({ name, nickname: name, swarm: 's-' + round })
          }
          for (let tried = 1; tried <= failures; tried++) {
            const warmed = Names.warm(name)
            a.deepEqual(Names.lookup(name), { at: 'loading' }, 'a lookup in flight is loading')
            await warmed.then(
              () => a.fail('a failed fetch rejects'),
              () => undefined,
            )
            a.equal(Names.lookup(name)?.at, 'failed')
            a.equal(asked, tried)
          }
          a.deepEqual(await Names.warm(name), free ? null : { name, nickname: name, swarm: 's-' + round })
          a.deepEqual(Names.lookup(name), free ? { at: 'free' } : { at: 'found', named: { name, nickname: name, swarm: 's-' + round } })
          a.equal(asked, failures + 1)
          await Names.warm(name)
          a.equal(asked, failures + 1, 'a settled name is not asked again')
        }
      },
    ],
    [
      'running threads and riders roster show every active runner and resource',
      () => {
        const now = 1_700_000_000_000
        const alice = '0x1111111111111111111111111111111111111111'
        const bob = '0x2222222222222222222222222222222222222222'
        const swarm = {
          board: {
            cap: 1,
            counts: { dead: 0, done: 5, flying: 2, held: 1, open: 3 },
            items: [
              { at: now - 60_000, id: 10, key: 'k10', source: 'lead', state: 'flying', title: 'Parallel worker task', turn: null },
              { at: now - 30_000, id: 11, key: 'k11', source: 'lead', state: 'flying', title: 'Lead coordination task', turn: 7 },
              {
                at: now - 20_000,
                holder: { agent: 1, name: 'dev-box', until: now + 60_000 },
                id: 12,
                key: 'k12',
                source: 'agent',
                state: 'held',
                title: 'Peer proof task',
                turn: null,
              },
            ],
            peers: [
              { at: now - 60_000, done: 4, id: 1, item: 12, model: 'claude-opus-5-5', name: 'dev-box', owner: bob, seen: now - 5000, state: 'working' },
              { at: now - 300_000, done: 1, id: 2, item: null, model: 'gpt-5', name: 'old-box', owner: alice, seen: now - 200_000, state: 'away' },
            ],
            plan: 'claude',
            state: { at: now, state: 'working' },
            turns: 10,
            workers: [{ agent: 'worker:10', item: 10, startedAt: now - 45_000 }],
          },
          contributions: [{ amount: '12.000000', at: now - 90_000, contributor: alice, id: 'c1', note: null, tx: '0x1' }],
          creator: alice,
          handles: { [alice]: 'alice', [bob]: 'bob' },
          lenderPool: {
            last: alice,
            members: [
              { at: now - 80_000, calls: 42, inFlight: 2, resting: null, rider: alice, spentMicro: 2_500_000 },
              { at: now - 70_000, calls: 10, inFlight: 0, resting: now + 60_000, rider: bob, spentMicro: 500_000 },
            ],
          },
          lenders: [alice, bob],
          setup: null,
          status: 'running',
          working: { since: now - 30_000 },
        } as unknown as Parameters<typeof Activity.activeThreads>[0] & Parameters<typeof Activity.roster>[0]
        const active = Activity.activeThreads(swarm, undefined)
        a.equal(active.threads.length, 3, String(active.threads.length))
        a.equal(active.threads[0]?.kind, 'worker', String(active.threads[0]?.kind))
        a.equal(active.threads[1]?.kind, 'lead', String(active.threads[1]?.kind))
        a.equal(active.threads[2]?.kind, 'peer', String(active.threads[2]?.kind))
        a.equal(active.queued, 3, String(active.queued))
        a.equal(active.done, 5, String(active.done))
        const hands = [
          {
            at: now - 50_000,
            channels: null,
            charged: null,
            connected: true,
            contributor: bob,
            earned: null,
            label: 'gpu-1',
            name: 'gpu-1-ab',
            price: null,
            requests: 4,
          },
          {
            at: now - 40_000,
            channels: null,
            charged: null,
            connected: false,
            contributor: null,
            earned: null,
            label: 'shared-1',
            name: 'shared-1-cd',
            price: null,
            requests: 0,
          },
        ]
        const built = Activity.roster(swarm, [], hands, now)
        a.equal(built.totals.riders, 2, String(built.totals.riders))
        a.equal(built.totals.plansTotal, 2, String(built.totals.plansTotal))
        a.equal(built.totals.plansReady, 1, String(built.totals.plansReady))
        a.equal(built.totals.peersWorking, 1, String(built.totals.peersWorking))
        a.equal(built.totals.handsOnline, 1, String(built.totals.handsOnline))
        a.equal(built.unattributedHands.length, 1, String(built.unattributedHands.length))
        a.equal(built.riders[0]?.handle, 'bob', String(built.riders[0]?.handle))
        a.equal(built.riders[0]?.plan?.state, 'resting', String(built.riders[0]?.plan?.state))
        a.equal(built.riders[0]?.hands.length, 1, String(built.riders[0]?.hands.length))
        a.equal(built.riders[1]?.handle, 'alice', String(built.riders[1]?.handle))
        a.equal(built.riders[1]?.plan?.state, 'active', String(built.riders[1]?.plan?.state))
        a.deepEqual(Nickname.parse('/solve-p-np/riders'), { name: 'solve-p-np', tail: '/riders' })
      },
    ],
  ]
  for (const [dstName, dstRun] of [...dstCases].sort(() => random.next() - 0.5)) {
    a.as(dstName)
    try {
      await dstRun()
    } catch (error) {
      fail(dstName, String((error as Error)?.stack ?? error).slice(0, 400))
    } finally {
      for (const fn of afters.splice(0).reverse()) fn()
    }
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { webux }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('webux.ranout', 'src/web/why.ts', 'if (Grove.needsMoney(node))', "if (node.form !== 'triage')"),
    invariant: 'a node says it ran out only when it did',
    name: 'webux.ranout',
    scenario: 'webux',
    seeds: ['1', '2'],
  },
  {
    flip: mutant(
      'webux.funding',
      'src/web/funding.ts',
      "if (event.type === 'start') return now.at === 'adding' ? null : { at: 'adding' }",
      "if (event.type === 'start') return { at: 'adding' }",
    ),
    invariant: 'one add funds at a time',
    name: 'webux.funding',
    scenario: 'webux',
    seeds: ['1', '2'],
  },
  {
    flip: mutant(
      'webux.funding.failed',
      'src/web/funding.ts',
      "event = { error: reason instanceof Error ? reason.message : String(reason), type: 'failed' }",
      "event = { type: 'closed' }",
    ),
    invariant: 'a failed add funds is shown as a failure',
    name: 'webux.funding.failed',
    scenario: 'webux',
    seeds: ['1', '2'],
  },
  {
    flip: mutant(
      'webux.names',
      'src/web/names.ts',
      "if (held?.at !== 'loading') put(name, { at: 'loading' })",
      "if (held?.at === 'failed') throw new Error(held.why)",
    ),
    invariant: 'a failed name lookup retries',
    name: 'webux.names',
    scenario: 'webux',
    seeds: ['1', '2'],
  },
]
