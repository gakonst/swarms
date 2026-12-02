import type * as Tree from '../../src/shared/Tree.ts'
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
