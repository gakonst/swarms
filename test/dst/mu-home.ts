import type { Listing, Summary } from '../../src/shared/Api.ts'
import type * as AskModule from '../../src/shared/Ask.ts'
import type * as BriefModule from '../../src/shared/ResearchBrief.ts'
import type * as StatusModule from '../../src/shared/Status.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

const pool = ['rust', 'json', 'proof', 'battery', 'protein', 'compiler', 'kernel', 'solar', 'sqlite', 'lean', 'gpu', 'dataset']

const filler = ['the', 'a', 'of', 'for', 'and', 'with', 'faster', 'open', 'better', 'every']

function sentence(random: ReturnType<typeof rng>, words: readonly string[], most: number) {
  return Array.from({ length: random.int(1, most) }, () => random.pick(random.chance(0.5) ? words : filler)).join(' ')
}

function swarm(random: ReturnType<typeof rng>, index: number, problems: readonly string[]): Summary {
  const status = random.pick(['running', 'paused', 'funding'] as const)
  const remaining = random.pick(['0.000000', '0.400000', '3.000000', '12.500000'])
  return {
    answer: random.chance(0.2) ? { at: 1, done: true, text: 'Done.' } : null,
    archivedAt: random.chance(0.25) ? 1 : null,
    balance: random.pick(['0.000000', '1.000000', '5.000000', '20.000000']),
    contributors: 1,
    cover: null,
    createdAt: index,
    form: 'agent',
    goal: sentence(random, pool, 12),
    id: 's' + index,
    machines: 0,
    nickname: null,
    pool: remaining,
    problem: random.chance(0.3) ? random.pick(problems) : null,
    remaining,
    setup: null,
    spent: '0.000000',
    status,
    title: random.chance(0.1) ? 'e2e test ' + index : sentence(random, pool, 5),
    updatedAt: index,
    why: status === 'running' ? (random.chance(0.3) ? 'stuck' : null) : random.pick([null, 'stuck', 'money', 'idle'] as const),
  } as Summary
}

function bounded(word: string, text: string) {
  return new RegExp('(?:^|[^a-z0-9])' + word).test(text.toLowerCase())
}

async function home(seed: string): Promise<Outcome> {
  const random = rng('home', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  const Ask = await load<typeof AskModule>('src/shared/Ask.ts')
  const Brief = await load<typeof BriefModule>('src/shared/ResearchBrief.ts')
  const Status = await load<typeof StatusModule>('src/shared/Status.ts')
  applied()
  const ids = Brief.problems.map((problem) => problem.id)
  const listing = (): Listing => {
    const swarms = Array.from({ length: random.int(0, 14) }, (_, index) => swarm(random, index, ids))
    return { funders: {}, heads: {}, riders: 0, swarms }
  }

  const cases: [string, () => void][] = [
    [
      'an ask for ideas is told apart from a problem',
      () => {
        for (let round = 0; round < 100; round++) {
          const word = random.pick(pool)
          const ideas = random.pick([
            'give me ideas about ' + word,
            'any swarm ideas for ' + word + '?',
            'suggest something on ' + word,
            'What should I do with ' + word,
            'Ideas: ' + word,
          ])
          const asked = Ask.parse(ideas)
          a.equal(asked.kind, 'ideas', ideas)
          a.ok(asked.topic.split(' ').includes(word), ideas + ' kept its topic as ' + asked.topic)
          const problem = random.pick(['Port ' + word + ' to safe code', 'Make ' + word + ' faster', 'Prove the ' + word + ' bound', word])
          a.equal(Ask.parse(problem).kind, 'solve', problem)
        }
      },
    ],
    [
      'matching swarms are open, relevant and ranked by title first',
      () => {
        for (let round = 0; round < 100; round++) {
          const list = listing()
          const word = random.pick(pool)
          const found = Ask.matches(list, word)
          a.ok(found.length <= 3, 'at most three')
          for (const one of found) {
            a.equal(one.archivedAt, null, one.title + ' is archived')
            a.equal(Status.test(one), false, one.title + ' is a test swarm')
            a.ok(bounded(word, one.title) || bounded(word, one.goal), one.title + ' does not mention ' + word)
          }
          const titled = found.map((one) => bounded(word, one.title))
          a.deepEqual(
            titled,
            [...titled].sort((x, y) => Number(y) - Number(x)),
            'title hits come before goal hits for ' + word,
          )
          const open = list.swarms.filter((one) => !one.archivedAt && !Status.test(one))
          if (open.some((one) => bounded(word, one.title)))
            a.ok(found.length > 0 && bounded(word, found[0]!.title), 'a swarm named for ' + word + ' is found first')
          a.deepEqual(Ask.matches(list, ''), [], 'an empty ask matches nothing')
          const typed = random.pick(['prove ', 'solve ', 'make ', 'fix ']) + word + random.pick(['', ' vs ' + word, ' versus ' + word])
          a.deepEqual(Ask.matches(list, typed), found, typed + ' matches like ' + word)
        }
      },
    ],
    [
      'ideas are free problems, the topic first',
      () => {
        for (let round = 0; round < 100; round++) {
          const list = listing()
          const taken = new Set(list.swarms.flatMap((one) => (one.problem ? [one.problem] : [])))
          const free = Brief.problems.filter((problem) => !taken.has(problem.id))
          const topic = random.pick(['', 'rust', 'battery', 'math', 'logs'])
          const ideas = Ask.ideas(list, topic)
          a.equal(ideas.length, Math.min(3, free.length), 'three ideas when there are three')
          a.equal(new Set(ideas.map((idea) => idea.id)).size, ideas.length, 'no idea twice')
          for (const idea of ideas) a.ok(!taken.has(idea.id), idea.id + ' already has a swarm')
          const fit = free.find((problem) => topic && bounded(topic, problem.label + ' ' + problem.title))
          if (fit)
            a.ok(ideas[0] && bounded(topic, ideas[0].label + ' ' + ideas[0].title + ' ' + ideas[0].hint + ' ' + ideas[0].goal), 'the first idea fits ' + topic)
        }
      },
    ],
    [
      'a tree still working on its last funds counts as working',
      () => {
        const tree: Summary = {
          ...swarm(random, 0, ids),
          answer: null,
          archivedAt: null,
          balance: '3.000000',
          form: 'tree',
          pool: '0.000000',
          remaining: '0.000000',
          spent: '3.000000',
          status: 'paused',
          title: 'Proof search',
          why: 'money',
        }
        const head = {
          deadEnds: 0,
          frontier: 0,
          inFlight: random.int(1, 3),
          lastProvenAt: null,
          perProven: null,
          pledged: tree.balance,
          proven: 0,
          spent: tree.spent,
        }
        const list = { funders: {}, heads: { [tree.id]: head }, riders: 0, swarms: [tree] }
        a.equal(Ask.state(tree, head), 'Working')
        a.equal(Ask.totals(list), '1 swarm working · $3 raised')
        a.equal(Ask.state(tree, { ...head, inFlight: 0 }), 'Out of money')
      },
    ],
    [
      'a swarm reads one state and the totals add up',
      () => {
        for (let round = 0; round < 50; round++) {
          const list = listing()
          for (const one of list.swarms) {
            const state = Ask.state(one)
            a.equal(state === 'Done', !!one.answer?.done, one.title + ' reads ' + state)
            const word = Status.word(one)
            if (!one.answer?.done) a.equal(state === 'Working', word === 'Working' || word === 'Starting', one.title + ' reads ' + state + ' for ' + word)
          }
          const raised = Math.floor(list.swarms.filter((one) => !Status.test(one)).reduce((sum, one) => sum + Number(one.balance), 0))
          a.match(Ask.totals(list), new RegExp('^\\d+ swarms? (working )?· \\$' + raised.toLocaleString('en-US') + ' raised$'))
        }
      },
    ],
  ]
  for (const [name, run] of [...cases].sort(() => random.next() - 0.5)) {
    a.as(name)
    try {
      run()
    } catch (error) {
      fail(name, String((error as Error)?.stack ?? error).slice(0, 400))
    }
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { home }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('home.asking', 'src/shared/Ask.ts', 'return asking.test(text) ?', 'return /^ideas/.test(text) ?'),
    invariant: 'an ask for ideas is told apart from a problem',
    name: 'home.asking',
    scenario: 'home',
    seeds: ['1', '2'],
  },
  {
    flip: mutant('home.archived', 'src/shared/Ask.ts', '(swarm) => !Status.test(swarm) && !swarm.archivedAt', '(swarm) => !Status.test(swarm)'),
    invariant: 'matching swarms are open, relevant and ranked by title first',
    name: 'home.archived',
    scenario: 'home',
    seeds: ['1', '2'],
  },
  {
    flip: mutant('home.free', 'src/shared/Ask.ts', 'const free = open(listing?.swarms ?? [])', 'const free = open([])'),
    invariant: 'ideas are free problems, the topic first',
    name: 'home.free',
    scenario: 'home',
    seeds: ['1', '2'],
  },
  {
    flip: mutant('home.inFlight', 'src/shared/Ask.ts', 'inFlight: head?.inFlight', 'inFlight: 0'),
    invariant: 'a tree still working on its last funds counts as working',
    name: 'home.inFlight',
    scenario: 'home',
    seeds: ['1', '2'],
  },
  {
    flip: mutant('home.done', 'src/shared/Ask.ts', "if (swarm.answer?.done) return 'Done'", "if (swarm.answer?.done && swarm.balance === '') return 'Done'"),
    invariant: 'a swarm reads one state and the totals add up',
    name: 'home.done',
    scenario: 'home',
    seeds: ['1', '2'],
  },
]
