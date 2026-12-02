import type * as Tree from '../../src/shared/Tree.ts'
import type * as GroveModule from '../../src/web/grove.ts'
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
  applied()

  const amounts = ['0.000000', '0.100000', '0.490000', '0.500000', '2.000000', '6.500000']
  const forms: Tree.Form[] = ['lemma', 'goal', 'triage']
  const statuses: Tree.Status[] = ['proposed', 'proposed', 'proposed', 'funded', 'proven', 'dead end']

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

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { webux }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('webux.ranout', 'src/web/why.ts', 'if (Grove.needsMoney(node))', "if (node.form !== 'triage')"),
    invariant: 'a node says it ran out only when it did',
    name: 'webux.ranout',
    scenario: 'webux',
    seeds: ['1', '2'],
  },
]
