import * as Answer from '../shared/Answer.ts'
import * as Shelf from '../shared/Artifact.ts'
import type {
  Account,
  Artifact,
  Branch,
  Branches,
  Code,
  Chatter,
  Config,
  Contributed,
  Contribution,
  Currency,
  Detail,
  Entry,
  Failure,
  Form,
  Hall,
  Heard,
  Kind,
  Lent,
  OwnAi,
  Plan,
  Live as LiveEvent,
  Lobby,
  Me,
  Member,
  NodeRun,
  NodeSteer,
  NodeUpdates,
  NodeView,
  Note,
  Part,
  PoolView,
  Posted,
  Profile,
  ProgressView,
  ProofsView,
  Proposed,
  Pulse,
  Reacted,
  Reaction,
  Replied,
  Replies,
  Room,
  Roster,
  Said,
  Shouted,
  Status,
  Steering,
  Suggested,
  Suggestion,
  Summary,
  Thought,
  Token,
  TreeView,
  Update,
  Way,
  Why,
} from '../shared/Api.ts'
import * as Ask from '../shared/Ask.ts'
import * as Drive from '../shared/Drive.ts'
import { decimal, units } from '../shared/Memo.ts'
import * as Limits from '../shared/Limits.ts'
import * as Mention from '../shared/Mention.ts'
import { problems } from '../shared/ResearchBrief.ts'
import * as Progress from '../shared/Progress.ts'
import * as Setup from '../shared/Setup.ts'
import * as Site from '../shared/Site.ts'
import * as Standing from '../shared/Status.ts'
import * as Tree from '../shared/Tree.ts'
import { usd } from './format.ts'
import { actor, pace, persona, type Persona, scene, staged, visitor } from './stage.ts'

type Line = readonly [Kind, string, (string | null)?, string?]

type Backing = { amount: string; contributor: `0x${string}`; note: string }

type BoardSpec = {
  crew?: Drive.Crew
  halt?: Drive.Halt | null
  items: readonly (readonly [title: string, state: Drive.ItemState, source: Drive.Origin])[]
  peers?: Drive.Peer[]
  plan?: Plan | null
  source?: Drive.Source | null
  turns?: number
}

type Live = { boardSpec?: BoardSpec; lent?: `0x${string}`[]; poolSpec?: PoolView } & Omit<
  Detail,
  'about' | 'answer' | 'lenderPool' | 'reason' | 'updates' | 'why' | 'working'
> & {
    updates: Update[]
    chat: Said[]
    cursor: number
    flicker: readonly string[]
    next: number
    resting: boolean
    owner: `0x${string}`
    script: readonly Line[]
    since: number | null
    steered: Set<string>
    steers: Backing[]
  }

const minute = Limits.Clock.minuteMs

export const treeId = 'p-vs-np'

const treeAbout =
  'This swarm asks whether every problem whose answer is quick to check is also quick to solve. If it is, much of cryptography breaks and huge search problems become easy; if not, that hardness is real and can be relied on. AI agents split the question into small mathematical steps, and Lean, a proof checker, decides which steps are actually proven, so no one has to take an agent at its word.'

const models: Setup.Price[] = [
  { ...Limits.FixtureModels.glm53Flash, id: 'boundless/z-ai/glm-5.3-flash' },
  { ...Limits.FixtureModels.deepseekV41Flash1017, id: 'boundless/deepseek/deepseek-v4.1-flash-1017' },
  { ...Limits.FixtureModels.claudeFable52, id: 'boundless/anthropic/claude-fable-5.2' },
  { ...Limits.FixtureModels.claudeHaiku55, id: 'boundless/anthropic/claude-haiku-5.5' },
  { ...Limits.FixtureModels.claudeOpus55, id: 'boundless/anthropic/claude-opus-5.5' },
  { ...Limits.FixtureModels.claudeSonnet55, id: 'boundless/anthropic/claude-sonnet-5.5' },
  { ...Limits.FixtureModels.kimiK31Pro, id: 'boundless/moonshotai/kimi-k3.1-pro' },
  { ...Limits.FixtureModels.gpt6Astra, id: 'boundless/openai/gpt-6.2-astra' },
  { ...Limits.FixtureModels.gpt6Luna, id: 'boundless/openai/gpt-6-luna' },
  { ...Limits.FixtureModels.gpt61Sol, id: 'boundless/openai/gpt-6.2-sol' },
  { ...Limits.FixtureModels.gpt61Terra, id: 'boundless/openai/gpt-6.1-terra' },
]

function setup(choice: Setup.Choice) {
  const resolved = Setup.resolve(choice)
  const priced = typeof resolved === 'string' ? resolved : Setup.priced(resolved, new Map(models.map((model) => [model.id, model])))
  if (typeof priced === 'string') throw fail(Limits.Http.invalid, 'invalid_request', priced)
  return priced
}

const started = Date.now()

const agy = scene.has('antigravity')

const boardPlan: Plan = agy ? 'antigravity' : 'claude'

const gakonst = actor('owner-sub')!

const jxom = actor('lender')!

const maya = actor('backer')!

const alex = actor('broke')!

const personaBalances: Record<Persona, Record<Currency, bigint>> = {
  anon: { mach: 0n, ousd: 0n, pathusd: 0n, usdce: 0n },
  backer: { mach: Limits.WebSandbox.backerBalance, ousd: 0n, pathusd: 0n, usdce: 0n },
  broke: { mach: 0n, ousd: 0n, pathusd: 0n, usdce: 0n },
  lender: { mach: Limits.WebSandbox.backerBalance, ousd: 0n, pathusd: 0n, usdce: 0n },
  'owner-limited': { mach: 0n, ousd: 0n, pathusd: 0n, usdce: 0n },
  'owner-sub': { mach: Limits.WebSandbox.ownerBalance, ousd: 0n, pathusd: 0n, usdce: 0n },
}

export const balances: Record<Currency, bigint> = staged
  ? { ...personaBalances[persona] }
  : scene.has('broke')
    ? { mach: 0n, ousd: 0n, pathusd: 0n, usdce: 0n }
    : {
        mach: Limits.FixtureMoney.machBalance,
        ousd: Limits.FixtureMoney.ousdBalance,
        pathusd: Limits.FixtureMoney.pathusdBalance,
        usdce: Limits.FixtureMoney.usdceBalance,
      }

const people = [
  gakonst,
  '0x1d9c40e7b25a8f3c6e01d4b7a9f2c58e3b6d0a41',
  '0xe2b8a6c4d0f1937a5b8c2e4d6f0a1b3c5d7e9f80',
  '0x4f60c1a9e8d7b6c5a4f3e2d1c0b9a8f7e6d5c4b3',
  '0x93ab7e21c4d5f6a7b8c9d0e1f2a3b4c5d6e7f812',
  '0xc0ffee254729296a45a3885639ac7e10f9d54979',
  '0x5aeda56215b167893e80b4fe645ba6d5bab767de',
  '0x2bd8e1f0c3a4b5d6e7f8091a2b3c4d5e6f7a8b9c',
  '0x8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f',
] as const satisfies readonly `0x${string}`[]

function at(minutes: number) {
  return started - minutes * minute
}

function id(seed: string) {
  let value = Limits.FixtureHash.fnvOffset
  for (const char of seed) value = Math.imul(value ^ char.charCodeAt(0), Limits.FixtureHash.fnvPrime) >>> 0
  return value.toString(Limits.FixtureHash.hexRadix).padStart(Limits.FixtureHash.idChars, '0')
}

function add(values: readonly string[]) {
  return decimal(values.reduce((sum, value) => sum + units(value), 0n))
}

function build(input: {
  age: number
  archived?: boolean
  boardSpec?: BoardSpec
  failure?: Failure | null
  flicker?: readonly string[]
  goal: string
  code?: Code
  hands?: readonly string[]
  id: string
  lent?: `0x${string}`[]
  lines: readonly Line[]
  gifts?: readonly (readonly [number, string, Token, number, string | null])[]
  poolSpec?: PoolView
  problem?: string | undefined
  resting?: boolean
  owner?: `0x${string}`
  script?: readonly Line[]
  setup?: Setup.Setup | null
  since?: number
  spent: string
  status: Status
  steered?: readonly string[]
  steering?: Steering
  title: string
  updates: readonly (readonly [number, string, string])[]
}): Live {
  const contributions = (input.gifts ?? []).map(([person, amount, token, minutes, note], index): Contribution => ({
    amount,
    at: at(minutes),
    contributor: people[person] ?? visitor,
    hash: `0x${id(`${input.id}:gift:${index}`).repeat(Limits.FixtureHash.txHashRepeats)}`,
    note,
    token,
  }))
  const feed = input.lines.map(([kind, text, detail, who], index): Entry => ({
    at: at(input.lines.length - index) + (index % Limits.FixtureFeed.spreadEvery) * Limits.FixtureFeed.spreadMs,
    detail: detail ?? null,
    event: null,
    kind,
    seq: index + 1,
    text,
    who: who ?? null,
  }))
  return settle({
    archivedAt:
      input.archived !== undefined
        ? input.archived
          ? at(Limits.FixtureSwarms.archivedMinutes)
          : null
        : input.id === treeId || scene.has('open')
          ? null
          : at(Limits.FixtureSwarms.archivedMinutes),
    ...(input.boardSpec ? { boardSpec: input.boardSpec } : {}),
    form: input.id === treeId ? 'tree' : 'agent',
    balance: '0',
    chat: [],
    contributions,
    failure: input.failure ?? null,
    ...(input.lent ? { lent: input.lent } : {}),
    ...(input.poolSpec ? { poolSpec: input.poolSpec } : {}),
    contributors: 0,
    cover: null,
    createdAt: at(input.age),
    nickname: null,
    code: input.code ?? null,
    cursor: 0,
    feed,
    flicker: input.flicker ?? [],
    goal: input.goal,
    hands: (input.hands ?? []).map((name) => ({ connected: true, name })),
    id: input.id,
    machines: 0,
    next: started + Limits.FixtureScript.firstLineMs,
    notes: [],
    pool: '0',
    problem: input.problem ?? null,
    resting: input.resting ?? false,
    remaining: '0',
    owner: input.owner ?? visitor,
    setup:
      input.setup === undefined
        ? setup({
            template:
              input.id === 'bench-coders' && agy ? 'antigravity' : input.id === 'bench-coders' && scene.has('codex') ? 'frontier-openai' : 'frontier-mix',
          })
        : input.setup,
    script: input.script ?? [],
    since: input.status === 'running' ? at(input.since ?? Limits.FixtureSwarms.runningMinutes) : null,
    spent: input.spent,
    status: input.status,
    steered: new Set(input.steered ?? []),
    steering: input.steering ?? (scene.has('helm') ? 'team' : 'open'),
    steers: [],
    title: input.title,
    updatedAt: feed.at(-1)?.at ?? at(input.age),
    updates: input.updates.map(([minutes, text, spent]): Update => ({
      at: at(minutes),
      base: null,
      commits: [],
      done: /STATUS:\s*done/i.test(text),
      spent,
      text: Answer.parse(text, at(minutes)).text,
    })),
  })
}

function settle(swarm: Live) {
  const given = swarm.contributions.reduce((sum, gift) => sum + units(gift.amount), 0n)
  swarm.balance = decimal(given)
  swarm.remaining = decimal(given > units(swarm.spent) ? given - units(swarm.spent) : 0n)
  swarm.contributors = new Set(swarm.contributions.map((gift) => gift.contributor)).size
  swarm.pool = decimal(given > units(swarm.spent) / 2n ? given - units(swarm.spent) / 2n : 0n)
  swarm.machines = swarm.hands.filter((hand) => hand.connected).length
  const groups = new Map<string, (Contribution | Backing)[]>()
  for (const backing of [...swarm.contributions, ...swarm.steers]) if (backing.note) groups.set(backing.note, [...(groups.get(backing.note) ?? []), backing])
  swarm.notes = [...groups]
    .map(([note, backings]): Note => {
      const weight = backings.reduce((sum, backing) => sum + units(backing.amount), 0n)
      return {
        backers: new Set(backings.map((backing) => backing.contributor)).size,
        id: id(`${swarm.id}:${note}`),
        note,
        share: given > 0n ? Number((weight * Limits.FixtureMoney.shareScale) / given) / Limits.FixtureMoney.shareScaleNumber : 0,
        steered: swarm.steered.has(note),
        weight: decimal(weight),
      }
    })
    .sort((a, b) => b.share - a.share)
  return swarm
}

function push(swarm: Live, kind: Kind, text: string, detail: string | null, when: number) {
  const seq = (swarm.feed.at(-1)?.seq ?? 0) + 1
  swarm.feed.push({ at: when, detail, event: null, kind, seq, text, who: null })
  swarm.updatedAt = when
}

function tick(swarm: Live) {
  if (swarm.status !== 'running' || swarm.script.length === 0) return
  const now = Date.now()
  for (const name of swarm.flicker) {
    const connected = Math.floor(now / Limits.FixtureScript.flickerMs + name.length) % Limits.FixtureScript.flickerCycle !== 0
    const hand = swarm.hands.find((item) => item.name === name)
    if (connected && !hand) {
      swarm.hands.push({ connected: true, name })
      push(swarm, 'machine', `Machine ${name} joined the swarm.`, null, now)
    }
    if (!connected && hand) {
      swarm.hands = swarm.hands.filter((item) => item.name !== name)
      push(swarm, 'machine', `Machine ${name} left.`, null, now)
    }
  }
  while (swarm.next <= now) {
    const line = swarm.script[swarm.cursor % swarm.script.length]
    swarm.cursor++
    if (line) push(swarm, line[0], line[1], line[2] ?? null, swarm.next)
    if (line?.[0] === 'tool') swarm.spent = add([swarm.spent, '0.000870'])
    swarm.next += Limits.FixtureScript.lineMs + ((swarm.cursor * Limits.FixtureScript.jitterPrime) % Limits.FixtureScript.lineJitterMs)
  }
  settle(swarm)
}

const benchmark: readonly Line[] = [
  [
    'tool',
    'Spawned a subagent: rust-subset',
    'Write 50 small Rust tasks with hidden tests (parsing, lifetimes, async). Run every model in the shortlist against them with the same harness and record solve rate, latency and MACH per task.',
  ],
  ['status', 'Started a subagent: rust-subset', 'Write 50 small Rust tasks with hidden tests and run every shortlisted model against them.', 'rust-subset'],
  [
    'thinking',
    'Cost per solved task carries the most weight among the notes, so every run reports MACH spent next to its solve count. Qwen3-Coder is slow; give it its own machine so it does not hold the others back.',
  ],
  ['machine', 'Starting machine sb-c41d9e07 (python:3.12-slim)', '{"attach":"sb-c41d9e07","image":"python:3.12-slim","cpu":2,"memory":4096}'],
  [
    'tool',
    '$ git clone --depth 1 https://github.com/princeton-nlp/SWE-bench && pip install -q -e SWE-bench on sb-c41d9e07',
    "Cloning into 'SWE-bench'...\nSuccessfully installed swebench-3.0.4",
  ],
  [
    'tool',
    '$ python -m swebench.harness.run_evaluation --dataset_name princeton-nlp/SWE-bench_Lite --max_workers 4 --run_id glm-5.3 on sb-3f9a2c1d',
    'Running 75 instances...\n31 resolved, 44 unresolved\nTotal cost: 0.0612 MACH',
    'swe-lite',
  ],
  ['message', 'GLM-5.3 resolved 31 of 75 SWE-bench Lite tasks (41%) at 0.0020 MACH per resolved task, median 94 s per task.', null, 'swe-lite'],
  ['tool', 'Waiting on subagents'],
  ['funds', '0x1d9c…0a41 pledged 0.25 MACH behind "Report cost per solved task, not per token".'],
  ['steer', 'Steered the agent toward "Report cost per solved task, not per token"', '1.45 MACH behind it, 34.1% of everything contributed'],
  ['tool', '$ cargo test --release -q 2>&1 | tail -3 on sb-77ab01e2', 'test result: ok. 37 passed; 13 failed; 0 ignored\nkimi-k2.7: 37/50', 'rust-subset'],
  ['error', 'compute_create failed', '{"code":"unavailable","detail":"Modal has no capacity for a T4 in us-east right now."}', 'rust-subset'],
  [
    'thinking',
    'No T4 in us-east. The Rust subset is CPU-bound anyway; retry on a 4-CPU machine in the same region instead of moving to eu-west and paying the broad-region rate.',
    null,
    'rust-subset',
  ],
  ['machine', 'Starting machine sb-d2f81a33 (rust:1.90-slim)', '{"attach":"sb-d2f81a33","image":"rust:1.90-slim","cpu":4}', 'rust-subset'],
  [
    'tool',
    'Ran a script: const rows = await Promise.all(models.map((model) => score(model)))',
    'const rows = await Promise.all(models.map((model) => score(model)))\nconsole.table(rows)',
  ],
  [
    'output',
    'rust-subset finished',
    'Kimi K2.7 passes 37 of 50 Rust tasks, DeepSeek V4.1 Flash 33, GLM-5.3 35. DeepSeek is the cheapest per pass at 0.0004 MACH.',
    'rust-subset',
  ],
  ['tool', 'Called kv_set', '{"app":"swarm","key":"results/rust-subset","value":{"kimi-k2.7":37,"deepseek-v4.1-flash":33,"glm-5.3":35}}'],
  ['status', 'Updated the artifact "Coding model leaderboard" (version 3)', 'Solve rate and cost per solved task, live.'],
  ['machine', "A contributor's machine joined the swarm as hand gpu-box-7a1c (tensorbox's 4090)."],
  ['tool', '$ nvidia-smi --query-gpu=name,memory.total --format=csv on gpu-box-7a1c', 'name, memory.total [MiB]\nNVIDIA GeForce RTX 4090, 24564 MiB'],
  [
    'tool',
    '$ python -m swebench.harness.run_evaluation --run_id qwen3-coder --max_workers 2 on gpu-box-7a1c',
    'Running 75 instances...\n29 resolved, 46 unresolved',
  ],
  ['tool', 'Called browser_create', '{"minutes":15,"name":"leaderboard-check"}'],
  ['machine', 'Shutting down a machine', '{"sandboxId":"sb-c41d9e07"}'],
]

const parser: readonly Line[] = [
  ['tool', '$ ./bench --parser sonic-rs --threads 8 --input /data/logs-64g.ndjson on sb-91e0aa4f', 'sonic-rs: 64.0 GiB in 41.2 s (1.55 GiB/s)'],
  ['tool', '$ ./bench --parser simd-json --threads 8 --input /data/logs-64g.ndjson on sb-5c2b7d10', 'simd-json: 64.0 GiB in 46.9 s (1.36 GiB/s)', 'simd'],
  ['thinking', 'Both are memory-bound past 8 threads. The interesting axis is now cost: a 16-CPU machine at twice the rate only buys 30% more throughput.'],
  ['message', 'sonic-rs leads on 8 CPUs at 1.55 GiB/s. Next: the same run on 16 CPUs to see where scaling flattens.'],
  ['tool', 'Waiting on subagents'],
  ['tool', '$ nproc on sb-91e0aa4f', '8'],
]

const translation: readonly Line[] = [
  ['tool', '$ wc -w src/ch04-01-what-is-ownership.md on sb-0e4ab219', '4127 src/ch04-01-what-is-ownership.md'],
  [
    'thinking',
    'Keep code blocks and identifiers in English; translate prose and comments. "Borrowing" becomes δανεισμός, which the Greek Rust community already uses.',
  ],
  ['message', 'Chapter 4.1 is translated (4,127 words). Opening a pull request against the glossary first so later chapters stay consistent.'],
  ['tool', 'Called bucket_put', '{"key":"rust-book-el/ch04-01.md","size":31204}'],
]

const fixtures: Live[] = [
  build({
    age: Limits.FixtureSwarms.benchCodersAge,
    flicker: ['sb-d2f81a33'],
    goal: 'Run a fair, reproducible coding benchmark across every tool-calling model on the Tempo gateway. Use SWE-bench Lite and a 50-task Rust subset written for this run. Report solve rate, median latency and cost per solved task in MACH, with the exact prompts and harness settings so anyone can rerun it.',
    hands: ['sb-3f9a2c1d', 'sb-77ab01e2', 'sb-c41d9e07'],
    updates: Limits.FixtureUpdates.benchCoders,
    gifts: Limits.FixtureGifts.benchCoders,
    code: {
      app: 'swarm-bench-coders',
      clone: 'https://gateway.tempo-dev.workers.dev/p/0x975937feafc6869a260c176854dda8764a78e122/swarm-bench-coders/git/bench-coders.git',
      name: 'bench-coders',
      owner: '0x975937feafc6869a260c176854dda8764a78e122',
    },
    id: 'bench-coders',
    problem: 'coding-models',
    lines: [
      ['status', 'Told the agent to keep going, with $2.68 left.'],
      ['status', 'Published the artifact "Coding model leaderboard"', 'Solve rate and cost per solved task, live.\n/a/bench-coders/leaderboard/index.html'],
      ['steer', 'Steered the agent toward "Include Qwen3-Coder and Kimi K2.7 even if they are slow"', '1.55 MACH behind it, 36.5% of everything contributed'],
      [
        'status',
        'Published the artifact "Solved tasks per dollar"',
        'Which model gets the most done for the money.\n/a/bench-coders/solved-per-dollar/chart.svg',
      ],
      ...benchmark,
    ],
    script: benchmark,
    since: Limits.FixtureSwarms.benchCodersSince,
    spent: '1.873412',
    status: 'running',
    steered: [
      'Include Qwen3-Coder and Kimi K2.7 even if they are slow',
      'Report cost per solved task, not per token',
      'Publish the harness as a repo anyone can fork',
    ],
    title: 'Benchmark every open-weight coding model',
  }),
  build({
    age: Limits.FixtureSwarms.jsonTerabyteAge,
    goal: 'Find the fastest and the cheapest way to parse a terabyte of newline-delimited JSON logs on rented machines. Compare serde_json, simd-json and sonic-rs across machine sizes and report GiB/s and MACH per TiB.',
    hands: ['sb-91e0aa4f', 'sb-5c2b7d10'],
    updates: Limits.FixtureUpdates.jsonTerabyte,
    gifts: Limits.FixtureGifts.jsonTerabyte,
    id: 'json-terabyte',
    problem: 'json-terabyte',
    lines: [['status', 'Started working with $0.62 to spend.'], ...parser],
    script: parser,
    since: Limits.FixtureSwarms.jsonTerabyteSince,
    spent: '0.232100',
    status: 'running',
    owner: people[2],
    steered: ['Measure cost per GiB, not just throughput'],
    steering: 'team',
    title: 'Parse a terabyte of JSON for under a dollar',
  }),
  build({
    age: Limits.FixtureSwarms.rustBookElAge,
    goal: 'Translate The Rust Programming Language into Greek, chapter by chapter, with a shared glossary so terms stay consistent. Publish each chapter to the bucket as it is finished.',
    hands: ['sb-0e4ab219'],
    updates: [],
    id: 'rust-book-el',
    lines: [['status', 'Started working with $0.60 to spend.'], ...translation],
    gifts: Limits.FixtureGifts.rustBookEl,
    script: translation,
    since: Limits.FixtureSwarms.rustBookElSince,
    spent: '0.120000',
    status: 'running',
    steered: ['Keep code blocks in English'],
    title: 'The Rust Book, in Greek',
  }),
  build({
    age: Limits.FixtureSwarms.dexGuideAge,
    goal: "Write a field guide to Tempo's stablecoin DEX for developers: how orders, flips and swaps work, what they cost, and runnable examples for each.",
    updates: Limits.FixtureUpdates.dexGuide,
    id: 'dex-guide',
    lines: [
      ['message', 'Saved the guide to field-guide/dex.md (11 pages).'],
      ['status', 'Waiting for money: $0.0038 is payable now, less than one model call holds. New money keeps it going.'],
    ],
    gifts: Limits.FixtureGifts.dexGuide,
    spent: '0.796210',
    status: 'paused',
    title: "A field guide to Tempo's stablecoin DEX",
  }),
  build({
    age: Limits.FixtureSwarms.speedrunT4Age,
    goal: 'Reproduce the nanoGPT speedrun on a single T4 and see how close a 15-minute budget gets to the 3.28 validation loss record.',
    updates: [],
    id: 'speedrun-t4',
    problem: 'small-model-math',
    lines: [['status', 'Created. The first contribution starts its agent.']],
    spent: '0',
    status: 'funding',
    title: 'The nanoGPT speedrun on one T4',
  }),
  build({
    age: Limits.FixtureSwarms.mevMapAge,
    goal: "Map the MEV in Tempo's first million blocks: which strategies exist, how much they extract, and who pays for it.",
    updates: Limits.FixtureUpdates.mevMap,
    code: {
      app: 'swarm-mev-map',
      clone: 'https://gateway.tempo-dev.workers.dev/p/0x975937feafc6869a260c176854dda8764a78e122/swarm-mev-map/git/mev-map.git',
      name: 'mev-map',
      owner: '0x975937feafc6869a260c176854dda8764a78e122',
    },
    id: 'mev-map',
    lines: [
      ['error', 'The agent stopped with an error after spending $0.40.', 'The classifier ran out of memory on a 2 GiB machine.'],
      ['message', 'Final report written. Everything the goal asked for is answered.'],
      [
        'status',
        'Resting: the agent found nothing worth spending on, so the swarm stopped asking it and spends nothing. $0.052 is kept for later; a note or new money wakes it.',
      ],
    ],
    gifts: Limits.FixtureGifts.mevMap,
    resting: true,
    spent: '1.948120',
    status: 'paused',
    steered: ['Separate sandwiches from arbitrage'],
    title: "Map the MEV in Tempo's first million blocks",
  }),
  build({
    age: Limits.FixtureSwarms.pVsNpAge,
    gifts: Limits.FixtureGifts.pVsNp,
    goal: 'Settle whether every problem whose answer can be checked quickly can also be solved quickly. Many agents work one tree of lemmas from both directions; Lean decides what is proven, and every dead end is kept with its reason.',
    id: 'p-vs-np',
    lines: [],
    setup: null,
    spent: '47.300000',
    status: 'running',
    title: 'Does P = NP?',
    updates: [],
  }),
  build({
    age: Limits.WebSandbox.maxRestMinutes,
    archived: false,
    boardSpec: {
      crew: 'both',
      halt: { from: 'reset', plan: 'claude', tries: 1, until: started + Limits.WebSandbox.rateResetMinutes * minute, why: 'limited' },
      items: [
        ['Prove the monotone circuit lower bound for CLIQUE in Lean 4', 'open', 'human'],
        ['Check whether Razborov approximation method avoids the natural proofs barrier', 'open', 'human'],
        ['Benchmark Lean 4 proof elaboration latency on depth-3 formulas', 'open', 'human'],
        ['Initialize Lean 4 project and formal definitions for P and NP', 'done', 'lead'],
      ],
      plan: 'claude',
      source: 'plan',
      turns: Limits.WebSandbox.rotationTurn,
    },
    failure: {
      at: at(2),
      code: 'rate_limit_error',
      message: 'Number of request tokens has exceeded your Claude plan limit. Resets in 42 minutes.',
      route: 'anthropic/messages',
      status: Limits.Http.tooMany,
    },
    goal: 'Formalize and test circuit lower-bound strategies toward P vs NP in Lean 4, running on a solo Claude subscription until another lender joins the pool.',
    id: 'solve-p-np-limited',
    lines: [
      ['status', 'Started working on @gakonst Claude plan.'],
      ['tool', '$ lake build Pnp.Monotone', 'Building Pnp.Monotone... ok (1.8s)'],
      ['error', 'rate_limit_error (429)', 'Number of request tokens has exceeded your Claude plan limit. Resets in 42 minutes.'],
      ['status', 'Paused: Claude plan rate limited. Waiting for reset or another lender to join the pool.'],
    ],
    owner: gakonst,
    poolSpec: {
      last: gakonst,
      members: [{ at: at(Limits.WebSandbox.maxRestMinutes), resting: started + Limits.WebSandbox.rateResetMinutes * minute, rider: gakonst }],
    },
    spent: '0',
    status: 'paused',
    title: 'Solve P = NP.',
    updates: [
      [
        Limits.WebSandbox.rateResetMinutes,
        'Initialized Lean 4 formalization of monotone circuits and verified the base definitions. Hit Claude plan rate limit before elaborating the CLIQUE lemma.',
        '0',
      ],
    ],
  }),
  build({
    age: Limits.WebSandbox.maxRestMinutes,
    archived: false,
    boardSpec: {
      crew: 'both',
      halt: null,
      items: [
        ['Differential fuzz BN254 pairing precompile against arkworks and blst', 'flying', 'lead'],
        ['Add KZG point evaluation edge-case corpus from consensus-specs', 'open', 'human'],
        ['Profile Blake2f AVX2 assembly fast path under malformed rounds', 'open', 'agent'],
        ['Verify modexp gas schedule on 1024-byte zero-padded exponents', 'done', 'lead'],
        ['Wire cargo-fuzz harness into CI with seed minimization', 'done', 'lead'],
      ],
      plan: 'claude',
      source: 'plan',
      turns: Limits.WebSandbox.rotationTurn,
    },
    gifts: [[0, '1.000000', 'usdce', Limits.WebSandbox.maxRestMinutes, 'Prioritize BN254 and KZG edge cases']],
    goal: 'Continuously fuzz EVM precompiles (ecPairing, modexp, blake2f, KZG) against reference implementations while rotating seamlessly across a 3-lender Claude subscription pool.',
    hands: ['sb-evm-fuzz-1', 'sb-evm-fuzz-2'],
    id: 'sub-rotation-live',
    lines: [
      ['status', 'Rotated Claude plan from @gakonst (resting) to @jxom (active).'],
      ['tool', '$ cargo +nightly fuzz run bn254_pairing -- -max_total_time=120', 'Executed 184,220 inputs, 0 divergences across arkworks & blst'],
      ['thinking', 'G2 subgroup check passed all mutated inputs. Next: test malformed point-at-infinity encodings in multi-pairing batches.'],
      ['message', 'BN254 pairing differential fuzzing reached 184k executions with zero mismatches. Pool rotated to @jxom with @maya ready next.'],
    ],
    owner: gakonst,
    poolSpec: {
      last: jxom,
      members: [
        { at: at(Limits.WebSandbox.maxRestMinutes), resting: started + Limits.WebSandbox.minRestMinutes * minute, rider: gakonst },
        { at: at(Limits.WebSandbox.rateResetMinutes), resting: null, rider: jxom },
        { at: at(Limits.WebSandbox.minRestMinutes), resting: null, rider: maya },
      ],
    },
    script: parser,
    since: Limits.WebSandbox.minRestMinutes,
    spent: '0.240000',
    status: 'running',
    title: 'Multi-sub rotation: EVM precompile fuzzing',
    updates: [
      [
        Limits.WebSandbox.minRestMinutes,
        'Rotated seamlessly from @gakonst to @jxom after 12 turns. Differential fuzzing across BN254 and modexp shows zero consensus divergences so far.',
        '0.240000',
      ],
    ],
  }),
  build({
    age: Limits.FixtureSwarms.benchCodersAge,
    archived: false,
    boardSpec: {
      crew: 'both',
      halt: null,
      items: [
        ['Benchmark Halo2 IPA verifier vs Groth16 batch pairing on ARM64', 'flying', 'lead'],
        ['Audit Fiat-Shamir transcript domain separation across recursive layers', 'open', 'human'],
        ['Formalize PLONK permutation argument constraints', 'done', 'lead'],
        ['Implement constant-time Montgomery reduction in Rust', 'done', 'lead'],
        ['Verify Goldilocks field inversion table against Sage', 'done', 'lead'],
        ['Compare Poseidon2 round constants for width-12 sponge', 'done', 'lead'],
      ],
      plan: 'claude',
      source: 'plan',
      turns: Limits.WebSandbox.rotationTurn,
    },
    gifts: [
      [0, '2.000000', 'usdce', Limits.FixtureSwarms.benchCodersAge, 'Benchmark ARM64 and x86_64 verifier latency'],
      [1, '1.000000', 'usdce', Limits.WebSandbox.maxRestMinutes, 'Include memory footprint for browser WASM'],
    ],
    goal: 'Compare zero-knowledge proof verification systems (Groth16, PLONK, Halo2 IPA, STARKs) in safe Rust with reproducible benchmarks, transcript audits, and WASM size budgets.',
    hands: ['sb-zk-arm64'],
    id: 'long-research-thread',
    lines: [
      ['status', 'Started verification benchmark suite across Groth16, PLONK, and Halo2.'],
      ['tool', '$ cargo bench --bench verify_arm64', 'groth16_batch_8: 1.42 ms | halo2_ipa_k14: 6.81 ms | plonk_bn254: 2.19 ms'],
      ['message', 'Completed four baseline tasks and published verifier latency comparison table.'],
    ],
    owner: gakonst,
    poolSpec: {
      last: gakonst,
      members: [
        { at: at(Limits.WebSandbox.maxRestMinutes), resting: null, rider: gakonst },
        { at: at(Limits.WebSandbox.minRestMinutes), resting: null, rider: jxom },
      ],
    },
    script: benchmark,
    since: Limits.WebSandbox.rateResetMinutes,
    spent: '0.680000',
    status: 'running',
    title: 'Deep thread: Zero-knowledge proof verification',
    updates: [
      [
        Limits.WebSandbox.minRestMinutes,
        'Completed Groth16, PLONK, and Halo2 IPA benchmarks on ARM64 and WASM. Groth16 batch-8 verification leads at 1.42 ms.',
        '0.680000',
      ],
    ],
  }),
  build({
    age: Limits.FixtureSwarms.dexGuideAge,
    archived: false,
    boardSpec: {
      crew: 'both',
      halt: {
        misses: Limits.FixtureBoard.misses,
        question:
          'Stuck after hitting the daily session restart limit and a Code Storage 503 on scanner.rs.\n- #1 Port block-scalar chomping without unsafe pointer math\n- #2 Pass the full yaml-test-suite conformance matrix\n@gakonst, should the swarm retry with a fresh sandbox or split scanner.rs into smaller commits?',
        why: 'stuck',
      },
      items: [
        ['Port block-scalar chomping without unsafe pointer math', 'open', 'human'],
        ['Pass the full yaml-test-suite conformance matrix', 'open', 'human'],
        ['Rewrite scanner.rs lookahead buffer in safe slices', 'dead', 'lead'],
        ['Port UTF-8 and UTF-16 reader decoding with zero unsafe', 'done', 'lead'],
        ['Emit canonical event stream matching libyaml C tests', 'done', 'lead'],
      ],
      plan: 'claude',
      source: 'plan',
      turns: Limits.WebSandbox.rotationTurn,
    },
    failure: {
      at: at(2),
      code: 'code_storage_unavailable',
      message: 'Daily session restart limit reached after Code Storage returned 503 Service Unavailable on scanner.rs.',
      route: 'storage/objects',
      status: Limits.Http.unavailable,
    },
    gifts: [[0, '1.500000', 'usdce', Limits.FixtureSwarms.dexGuideAge, 'Zero unsafe blocks in the final crate']],
    goal: 'Port libyaml to memory-safe Rust with zero unsafe blocks while passing the full official yaml-test-suite conformance matrix.',
    id: 'libyaml-stuck',
    lines: [
      ['tool', '$ cargo test --test conformance', 'passed 312 / 351 cases; 39 failures in block-scalar chomping'],
      ['error', 'Code Storage 503 Service Unavailable', 'PUT /objects/scanner.rs failed after 3 retries; daily session restart limit hit.'],
      ['status', 'Stuck: waiting for @gakonst to decide how to proceed.'],
    ],
    owner: gakonst,
    spent: '0.910000',
    status: 'paused',
    title: 'Port libyaml to safe Rust',
    updates: [
      [
        Limits.WebSandbox.rateResetMinutes,
        'Ported UTF-8/UTF-16 reader and canonical event emitter. Hit daily session restart limit after Code Storage 503 while committing scanner.rs.',
        '0.910000',
      ],
    ],
  }),
  build({
    age: Limits.FixtureSwarms.jsonTerabyteAge,
    archived: false,
    gifts: [[0, '0.500000', 'usdce', Limits.WebSandbox.maxRestMinutes, 'Fuzz QUIC frame parsing and QPACK header compression']],
    goal: 'Build a structure-aware HTTP/3 and QPACK fuzzer in Rust targeting quinn and h3 crates, minimizing any panic or memory-amplification reproducer.',
    id: 'needs-money-swarm',
    lines: [
      ['tool', '$ cargo fuzz run qpack_decode -- -runs=50000', 'Found 1 panic on dynamic table eviction boundary (minimized to 47 bytes)'],
      ['status', 'Waiting for money: $0.00 left. Add funds to continue fuzzing QPACK and HTTP/3 streams.'],
    ],
    owner: gakonst,
    resting: false,
    spent: '0.500000',
    status: 'paused',
    title: 'Rust HTTP/3 fuzzer',
    updates: [
      [
        Limits.WebSandbox.minRestMinutes,
        'Found and minimized a 47-byte QPACK dynamic table eviction panic. Paused with $0.00 remaining before fuzzing HTTP/3 DATA frames.',
        '0.500000',
      ],
    ],
  }),
  build({
    age: Limits.WebSandbox.rateResetMinutes,
    archived: false,
    boardSpec: {
      crew: 'connected',
      halt: null,
      items: [
        ['Tune FlashAttention-3 warp specialization on local H100', 'open', 'human'],
        ['Benchmark FP8 GEMM epilogue fusion with CUTLASS 3.6', 'open', 'lead'],
      ],
      peers: [],
      plan: null,
      source: null,
      turns: 0,
    },
    goal: 'Tune custom CUDA and Triton kernels directly on a contributor-connected H100 workstation without renting cloud GPUs.',
    id: 'connected-only-idle',
    lines: [['status', 'Connected-only mode: waiting for a local agent peer with GPU access to connect.']],
    owner: gakonst,
    spent: '0',
    status: 'running',
    title: 'Connected-only: Local GPU kernel tuning',
    updates: [],
  }),
  build({
    age: 0,
    archived: false,
    boardSpec: {
      crew: 'both',
      halt: null,
      items: [],
      plan: 'claude',
      source: 'plan',
      turns: 0,
    },
    goal: 'Simulate multi-currency stablecoin settlement lanes under bursty payment traffic and measure finality latency and fee stability.',
    id: 'fresh-starting',
    lines: [['status', 'Booting sandbox and planning initial tasks (turn 0).']],
    owner: gakonst,
    poolSpec: {
      last: gakonst,
      members: [{ at: at(0), resting: null, rider: gakonst }],
    },
    since: 0,
    spent: '0',
    status: 'running',
    title: 'Booting: Stablecoin settlement simulator',
    updates: [],
  }),
  build({
    age: Limits.FixtureSwarms.mevMapAge,
    archived: true,
    boardSpec: {
      crew: 'both',
      halt: { why: 'met' },
      items: [
        ['Benchmark SHA-NI vs AVX2 multi-buffer hashing on Zen 4', 'done', 'lead'],
        ['Measure Apple M3 ARMv8.2-A SHA256 intrinsics', 'done', 'lead'],
        ['Publish reproducible Criterion report and CSV table', 'done', 'lead'],
      ],
      plan: 'claude',
      source: 'plan',
      turns: Limits.WebSandbox.rotationTurn,
    },
    gifts: [[0, '1.200000', 'usdce', Limits.FixtureSwarms.archivedMinutes, 'Compare SHA-NI, AVX-512, and NEON throughput']],
    goal: 'Benchmark SHA-256 SIMD implementations across Zen 4 SHA-NI, AVX2 multi-buffer, and Apple M3 NEON intrinsics and archive the final reproducible dataset.',
    id: 'goal-met-archived',
    lines: [
      ['message', 'Final benchmark report published: SHA-NI hits 2.14 GiB/s single-core; M3 NEON hits 2.48 GiB/s.'],
      ['status', 'Goal met and swarm archived. Stream is read-only.'],
    ],
    owner: gakonst,
    spent: '0.840000',
    status: 'archived',
    title: 'Archived: SHA-256 SIMD benchmark',
    updates: [
      [
        Limits.FixtureSwarms.archivedMinutes,
        'Goal met. Published SHA-256 SIMD throughput comparison across Zen 4 and Apple M3 with full Criterion CSV artifacts.',
        '0.840000',
      ],
    ],
  }),
]

function delay<T>(wanted: number, value: T) {
  const ms = wanted * pace
  if (scene.has('wait')) return new Promise<T>(() => {})
  if (scene.has('down'))
    return new Promise<T>((_, reject) => setTimeout(() => reject(fail(Limits.Http.unavailable, 'unavailable', 'Swarms is not answering right now.')), ms))
  return steady(value, ms)
}

function steady<T>(value: T, ms: number = Limits.Fixture.readMs) {
  return new Promise<T>((resolve) => setTimeout(() => resolve(structuredClone(value)), ms * pace))
}

const reasons = {
  idle: 'Resting: the agent found nothing worth spending on, so the swarm stopped asking it and spends nothing. $0.052 is kept for later; a note or new money wakes it.',
  costly:
    "Waiting for money: the agent's next model call holds $0.2147, more than the $0.2083 any one contribution can pay at once. A contribution that can cover it starts it again.",
  money: Standing.reasons.broke,
  provider: Standing.outage('e2b', true),
  rest: 'The agent hit 3 errors in a row, so the swarm stopped to rest. New money restarts it.',
} as const

const boardItems: Record<string, readonly (readonly [title: string, state: Drive.ItemState, source: Drive.Origin])[]> = {
  'bench-coders': [
    ['Run the 20-task smoke test on Qwen3-Coder and Llama 4 Scout', 'flying', 'lead'],
    ['Add the held-out Rust tasks to the harness', 'flying', 'human'],
    ['Publish per-task latency next to solve rate', 'open', 'lead'],
    ['Rerun DeepSeek V4.1 Flash with a second seed to check variance', 'held', 'lead'],
    ['Add a Go subset of the hidden tasks', 'open', 'agent'],
    ['Shortlist the gateway models that call tools', 'done', 'lead'],
    ['Retry Kimi K2.7 on the full suite', 'dead', 'lead'],
  ],
}

function haltOf(): Drive.Halt | null {
  if (scene.has('ratelimit')) return { from: 'reset', plan: boardPlan, tries: 1, until: Date.now() + Limits.FixtureBoard.resetMinutes * minute, why: 'limited' }
  if (scene.has('signedout')) return { plan: boardPlan, why: 'revoked' }
  if (scene.has('goalmet')) return { why: 'met' }
  if (scene.has('capped')) return { cap: Limits.FixtureBoard.cap, turns: Limits.FixtureBoard.cap, why: 'capped' }
  if (scene.has('nogo'))
    return {
      misses: Limits.FixtureBoard.misses,
      question:
        "Stuck, here's why: the last four items ended without progress.\n- #6 Retry Kimi K2.7 on the full suite: its runs timed out twice\n- #7 Pin the sandbox image: no turn reported progress on it\n@gakonst, one question: what should the swarm try instead? Reply in this thread: your reply goes to the top of the board and the swarm starts again.",
      why: 'stuck',
    }
  return null
}

function poolOf(swarm: Live): PoolView | undefined {
  if (!swarm.poolSpec) return undefined
  if (!swarm.lent) return swarm.poolSpec
  const allowed = new Set(swarm.lent.map((one) => one.toLowerCase()))
  const kept = swarm.poolSpec.members.filter((member) => allowed.has(member.rider.toLowerCase()))
  const existing = new Set(kept.map((member) => member.rider.toLowerCase()))
  const added = swarm.lent.filter((rider) => !existing.has(rider.toLowerCase())).map((rider) => ({ at: Date.now(), resting: null, rider }))
  const members = [...kept, ...added]
  const active = members.find((member) => member.resting === null)
  return { last: active?.rider ?? swarm.poolSpec.last, members }
}

function boardHalt(swarm: Live): Drive.Halt | null {
  if (swarm.boardSpec) {
    const base = swarm.boardSpec.halt ?? null
    if (base?.why === 'limited' && poolOf(swarm)?.members.some((member) => member.resting === null)) return null
    return base
  }
  return boardItems[swarm.id] ? haltOf() : null
}

function driven(swarm: Live) {
  return boardHalt(swarm)
}

function boardOf(swarm: Live): Drive.Board | null {
  const spec = swarm.boardSpec
  const listed = spec?.items ?? boardItems[swarm.id]
  if (!listed) return null
  const root = seed(swarm).chat.find((item) => item.node === Drive.node && item.parent === undefined)
  if (!root) return null
  const halt = boardHalt(swarm)
  const talk = new Map<number, number>()
  for (const item of seed(swarm).chat) {
    const found = item.node && item.parent !== undefined ? Drive.topic(item.node) : null
    if (found?.kind === 'item') talk.set(found.id, (talk.get(found.id) ?? 0) + 1)
  }
  const turns = spec?.turns ?? Limits.FixtureBoard.turns
  const items = listed.map(([title, state, source], index): Drive.Item => ({
    at: at((index + 1) * Limits.FixtureBoard.itemMinutes),
    id: index + 1,
    message: null,
    ...(talk.has(index + 1) ? { replies: talk.get(index + 1) ?? 0 } : {}),
    source,
    state: halt && state === 'flying' ? 'open' : state,
    title,
    turn: state === 'flying' && !halt ? turns : null,
    why: state === 'dead' ? 'Its runs timed out on the full suite twice.' : null,
    ...(state === 'held' ? { holder: { agent: 1, name: peerName, until: Date.now() + Limits.Peers.leaseMs } } : {}),
  }))
  const counts: Record<Drive.ItemState, number> = { dead: 0, done: 0, flying: 0, held: 0, open: 0 }
  const working = items.find((item) => item.state === 'held')
  for (const item of items) counts[item.state] += 1
  const peers = spec?.peers ?? [
    {
      at: at(Limits.FixtureBoard.peerMinutes),
      done: 2,
      id: 1,
      item: working?.id ?? null,
      model: 'claude-opus-5-5',
      name: peerName,
      owner: who(1).address ?? '',
      seen: Date.now(),
      state: working ? 'working' : 'idle',
    },
    {
      at: at(Limits.FixtureBoard.peerMinutes),
      done: 1,
      id: 2,
      item: null,
      model: 'gpt-6.1-sol',
      name: 'kofi-codex',
      owner: who(2).address ?? '',
      seen: Date.now(),
      state: 'idle',
    },
  ]
  return {
    cap: spec ? null : scene.has('capped') ? Limits.FixtureBoard.cap : null,
    counts,
    ...(halt ? { halt, state: 'paused' as const } : { halt: null, state: counts.open + counts.flying ? ('driving' as const) : ('planning' as const) }),
    crew: spec?.crew ?? 'both',
    items,
    peers,
    plan: spec ? (spec.plan ?? null) : boardPlan,
    root: root.id,
    source: spec ? (spec.source ?? null) : 'plan',
    turns,
  }
}

const peerName = 'mira-laptop'

function why(swarm: Live): Why | null {
  if (driven(swarm)) return 'idle'
  if (swarm.status === 'funding') return 'unfunded'
  if (swarm.status !== 'paused') return swarm.status === 'running' && scene.has('retrying') ? 'stuck' : null
  return (['costly', 'rest', 'provider'] as const).find((key) => scene.has(key)) ?? (swarm.resting ? 'idle' : 'money')
}

function reason(swarm: Live) {
  const halt = driven(swarm)
  if (halt) return Drive.reason(halt)
  const picked = why(swarm)
  if (picked === 'money' && scene.has('refused')) return Standing.reasons.refused
  if (picked === 'money' && scene.has('sponsor')) return Standing.reasons.sponsor
  return picked && picked !== 'unfunded' && picked !== 'stuck' ? reasons[picked] : null
}

function find(key: string) {
  const swarm = fixtures.find((item) => item.id === key.split('~')[0])
  if (!swarm) return Promise.reject(Object.assign(new Error('No swarm has this id.'), { code: 'not_found', status: Limits.Http.missing }))
  tick(swarm)
  return Promise.resolve(swarm)
}

function summary(swarm: Live): Summary {
  const latest = swarm.updates.at(-1)
  return {
    answer: latest ? { at: latest.at, done: latest.done, text: latest.text } : null,
    archivedAt: swarm.archivedAt,
    form: swarm.form,
    balance: swarm.balance,
    contributors: swarm.contributors,
    cover: Shelf.cover(shelves[swarm.id] ?? []),
    createdAt: swarm.createdAt,
    goal: swarm.goal,
    id: swarm.id,
    machines: swarm.machines,
    ai: swarm.ai ?? null,
    nickname: swarm.nickname,
    picture: swarm.picture ?? null,
    pool: swarm.pool,
    problem: swarm.problem,
    remaining: swarm.remaining,
    setup: swarm.setup,
    spent: swarm.spent,
    status: swarm.archivedAt ? 'archived' : driven(swarm) ? 'paused' : swarm.status,
    steering: swarm.steering,
    title: swarm.title,
    updatedAt: swarm.updatedAt,
    waiting: !swarm.archivedAt && why(swarm) === 'provider' ? 'e2b' : null,
    why: !swarm.archivedAt && (why(swarm) === 'stuck' || reason(swarm)) ? why(swarm) : null,
  }
}

function detail(swarm: Live): Detail {
  const currentPool = poolOf(swarm)
  return {
    ...summary(swarm),
    about: swarm.id === treeId ? treeAbout : null,
    board: boardOf(swarm),
    lenders: lentTo(swarm),
    code: swarm.code,
    contributions: swarm.contributions,
    failure: swarm.failure,
    feed: swarm.feed.slice(-Limits.Operations.feedPage),
    hands: swarm.hands,
    notes: swarm.notes,
    reason: reason(swarm),
    why: why(swarm) === 'stuck' || reason(swarm) ? why(swarm) : null,
    updates: swarm.updates,
    working: swarm.since === null ? null : { since: swarm.since },
    ...(currentPool ? { lenderPool: currentPool } : {}),
  }
}

export function config(): Promise<Config> {
  return steady({
    auth: '/v1/auth',
    chainId: Limits.FixtureConfig.chainId,
    credit: { owner: '0x975937feafc6869a260c176854dda8764a78e122', recipient: '0x40def0Cf3B5d28B6e9a7976BA10591e515AfECFE' },
    explorer: 'https://explore.tempo.xyz',
    gateway: 'https://gateway.tempo-dev.workers.dev',
    models,
    ownAi: true,
    reserve: '0.050000',
    rpc: 'https://rpc.tempo.xyz',
    tokens: [
      { address: '0x20c0000000000000000000006a37DA5C996874BE', id: 'ousd', symbol: 'OUSD' },
      { address: '0x20c0000000000000000000000000000000000000', id: 'pathusd', symbol: 'pathUSD' },
      { address: '0x20C000000000000000000000b9537d11c60E8b50', id: 'usdce', symbol: 'USDC.e' },
      { address: '0x20c000000000000000000000f37de3740ADec032', id: 'mach', symbol: 'MACH' },
    ],
  })
}

export function swarms() {
  for (const swarm of fixtures) tick(swarm)
  const swarms = scene.has('empty') ? [] : scene.has('many') ? [...fixtures.map(summary), ...crowd()] : fixtures.map(summary)
  const gifts = new Map(fixtures.map((swarm) => [swarm.id, swarm.contributions]))
  const funders = Object.fromEntries(swarms.map((swarm) => [swarm.id, riding(gifts.get(swarm.id.split('~')[0]!) ?? [])]))
  const riders = new Set(swarms.flatMap((swarm) => (gifts.get(swarm.id.split('~')[0]!) ?? []).map((gift) => gift.contributor.toLowerCase()))).size
  const heads = Object.fromEntries(
    swarms.filter((swarm) => swarm.id.split('~')[0] === treeId && !swarm.archivedAt).map((swarm) => [swarm.id, Tree.headline(Object.values(derive()))]),
  )
  return delay(Limits.Fixture.readMs, { funders, heads, riders, swarms })
}

function riding(gifts: readonly Contribution[]): Tree.Funder[] {
  const sums = new Map<string, { amount: bigint; since: number }>()
  for (const gift of gifts) {
    const kept = sums.get(gift.contributor.toLowerCase())
    sums.set(gift.contributor.toLowerCase(), { amount: (kept?.amount ?? 0n) + units(gift.amount), since: Math.min(kept?.since ?? gift.at, gift.at) })
  }
  return [...sums]
    .sort((a, b) => (b[1].amount > a[1].amount ? 1 : b[1].amount < a[1].amount ? -1 : a[1].since - b[1].since))
    .slice(0, Limits.FixtureRiders.topFunders)
    .map(([address, kept]) => ({
      amount: decimal(kept.amount),
      since: kept.since,
      who: { address: address as `0x${string}`, agent: null, handle: called(address) },
    }))
}

function crowd() {
  return problems.map((problem, index): Summary => {
    const base = summary(fixtures[index % fixtures.length]!)
    return { ...base, id: `${base.id}~${index}`, problem: null, title: problem.title }
  })
}

export async function swarm(key: string) {
  return delay(Limits.Fixture.readMs, detail(await find(key)))
}

export async function feed(key: string, after: number, filter: { before?: number; limit?: number; who?: string } = {}) {
  const entries = (await find(key)).feed.filter(
    (entry) =>
      entry.seq > after && (filter.before === undefined || entry.seq < filter.before) && (filter.who === undefined || (entry.who ?? 'agent') === filter.who),
  )
  const page =
    filter.before === undefined ? entries.slice(0, filter.limit ?? Limits.Operations.feedPage) : entries.slice(-(filter.limit ?? Limits.Operations.feedPage))
  return delay(Limits.Fixture.readMs, { entries: page, next: page.at(-1)?.seq ?? after })
}

const musings = [
  'The cheapest way to settle this is a matched run: same inputs, same machine size, one variable changed at a time.',
  'The last result looks too good. Before trusting it, rerun with a cold cache and three seeds.',
  'Two runs disagree by 12%. The difference is the input size, not the method; normalise per gigabyte before comparing.',
  'This direction is not paying off. Write down what was tried and try the next idea from the notes.',
  'A smaller machine is enough here. The workload is memory bound, so more cores only add cost.',
]

const doings: readonly (readonly [string, string, string])[] = [
  [
    '$ python bench.py --seeds 3 --size 1g',
    '{"cmd":"python bench.py --seeds 3 --size 1g"}',
    'seed 0: 41.8 s\nseed 1: 42.1 s\nseed 2: 41.6 s\nmedian 41.8 s (1.53 GiB/s)',
  ],
  ['$ git log --oneline -5', '{"cmd":"git log --oneline -5"}', 'a41c2e9 Add the matched benchmark harness\n90b3db0 Record baseline measurements'],
  [
    'Ran a script: const runs = await Promise.all(sizes.map(measure))',
    'const runs = await Promise.all(sizes.map(measure))\ntext(JSON.stringify(runs))',
    '[{"size":"256m","s":10.4},{"size":"1g","s":41.8},{"size":"4g","s":171.2}]',
  ],
  [
    '$ pip install -q zstandard brotli && python compare.py',
    '{"cmd":"pip install -q zstandard brotli && python compare.py"}',
    'zstd -19: ratio 4.12, 38 MB/s\nbrotli -11: ratio 4.31, 6 MB/s\nbz2 -9: ratio 3.95, 14 MB/s',
  ],
]

export function live(key: string, after: number, listener: (event: LiveEvent | { type: 'lost' | 'open' }) => void) {
  let alive = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let event = Limits.FixtureLive.firstEvent
  let turn = 0
  let cursor = after
  let working = false
  const later = (ms: number, run: () => void) => {
    timer = setTimeout(() => alive && run(), ms)
  }
  const flush = (swarm: Live) => {
    for (const entry of swarm.feed)
      if (entry.seq > cursor) {
        cursor = entry.seq
        listener({ entry, type: 'entry' })
      }
  }
  const say = (swarm: Live, who: string | null, kind: Kind, text: string, detail: string | null) => {
    const entry: Entry = { at: Date.now(), detail, event: ++event, kind, seq: 0, text, who }
    listener({ entry, type: 'entry' })
    swarm.feed.push({ ...entry, seq: (swarm.feed.at(-1)?.seq ?? 0) + 1 })
    swarm.updatedAt = entry.at
    flush(swarm)
  }
  const next = async () => {
    const swarm = await find(key).catch(() => undefined)
    if (!alive) return
    if (swarm) flush(swarm)
    if (!swarm || swarm.status !== 'running') {
      if (working) listener({ type: 'end' })
      working = false
      return later(Limits.FixtureLive.idleMs, () => void next())
    }
    if (!working) listener({ at: swarm.since ?? Date.now(), type: 'start' })
    working = true
    const crew = [...new Set(swarm.feed.flatMap((entry) => (entry.who ? [entry.who] : [])))]
    const who = crew.length ? ([null, ...crew][turn % (crew.length + 1)] ?? null) : null
    const thought = musings[turn % musings.length] ?? ''
    turn++
    let shown = 0
    const think = () => {
      const delta = thought.slice(shown, shown + Limits.FixtureLive.chunkChars + (shown % Limits.FixtureLive.chunkSpread))
      shown += delta.length
      if (delta) {
        listener({ channel: 'thinking', delta, item: `reasoning:${turn}`, offset: null, type: 'delta', who })
        return later(Limits.FixtureLive.thinkMs, think)
      }
      say(swarm, who, 'thinking', thought, null)
      const [text, detail, output] = doings[turn % doings.length] ?? doings[0]!
      later(Limits.FixtureLive.toolMs, () => {
        say(swarm, who, 'tool', text, detail)
        later(Limits.FixtureLive.outputMs, () => {
          say(swarm, who, 'output', text.startsWith('Ran') ? 'Script output' : 'Command output', output)
          later(Limits.FixtureLive.nextMs, () => void next())
        })
      })
    }
    think()
  }
  void find(key).then(
    (swarm) => {
      if (!alive) return
      listener({ type: 'open' })
      if (swarm.status !== 'running') listener({ type: 'idle' })
      void next()
    },
    () => alive && listener({ type: 'lost' }),
  )
  return () => {
    alive = false
    clearTimeout(timer)
  }
}

export function create(
  input: { goal: string; nickname?: string; problem?: string; steering?: Steering; title: string } & Partial<Setup.Choice>,
  who: `0x${string}` | undefined,
) {
  const steering = input.steering ?? (who ? 'team' : 'open')
  if (steering === 'team' && !who) return Promise.reject(fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to steer the swarm you start.'))
  const key = id(`${input.title}:${Date.now()}`)
  const swarm = build({
    age: 0,
    goal: input.goal,
    id: key,
    problem: input.problem,
    owner: who ?? visitor,
    setup: setup({ ...input, template: input.template ?? Setup.fallback }),
    lines: [['status', 'Created. The first contribution starts its agent.']],
    spent: '0',
    status: 'funding',
    steering,
    title: input.title,
    updates: [],
  })
  swarm.nickname = input.nickname ?? null
  swarm.archivedAt = null
  fixtures.unshift(swarm)
  return delay(Limits.Fixture.createMs, summary(swarm))
}

function begin(swarm: Live) {
  if (swarm.status !== 'funding' && swarm.status !== 'paused') return
  push(swarm, 'status', `${swarm.updates.length ? 'Back at work' : 'Started working'} with ${usd(swarm.remaining)} to spend.`, null, Date.now())
  swarm.status = 'running'
  swarm.since = Date.now()
  if (swarm.script.length === 0) swarm.script = translation
}

export const sent = new Map<string, { amount: bigint; token: Currency }>()

const dropped = new Set<string>()

export async function contribute(key: string, input: { hash: string; note?: string }): Promise<Contributed> {
  const swarm = await find(key)
  const hash = input.hash as `0x${string}`
  if (swarm.contributions.some((gift) => gift.hash === hash)) throw fail(Limits.Http.conflict, 'conflict', 'This transaction is already counted.')
  await uncountable()
  if (scene.has('uncounted') && !dropped.has(hash)) {
    dropped.add(hash)
    throw fail(Limits.Http.upstream, 'unavailable', 'Swarms could not reach Tempo to check the transfer.')
  }
  const paid = sent.get(hash)
  const token = paid?.token ?? 'usdce'
  const steers = swarm.steering !== 'team' || rostered(swarm).seats.some((found) => found.address === visitor.toLowerCase())
  const contribution: Contribution = {
    amount: decimal(paid?.amount ?? Limits.FixtureMoney.giftUnits),
    at: Date.now(),
    contributor: visitor,
    hash,
    note: (steers && input.note?.trim()) || null,
    token,
  }
  swarm.contributions.push(contribution)
  if (contribution.note) swarm.steered.add(contribution.note)
  push(
    swarm,
    'funds',
    `${visitor.slice(0, Limits.Hands.payeeHead)}…${visitor.slice(-Limits.Hands.payeeTail)} sent ${contribution.amount} ${token === 'mach' ? 'MACH' : 'USDC.e'}${contribution.note ? ' with a note' : ''}`,
    contribution.note,
    Date.now(),
  )
  begin(swarm)
  settle(swarm)
  pulsed(key, swarm)
  changed(key, ['detail', 'members'])
  return delay(Limits.Fixture.fundMs, { contribution, swarm: summary(swarm) })
}

const kit = typeof location === 'undefined' ? '' : location.origin + Site.at('/kit/swarm.css')

const board = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${kit}">
<style>.rows{display:grid;gap:12px}.row{display:grid;grid-template-columns:minmax(90px,160px) 1fr 64px;align-items:center;gap:16px}.row .sw-num{text-align:right;font-size:12px}.at{font:12px var(--mono);letter-spacing:.02em}</style></head><body><main class="sw-page">
<h1>Coding model leaderboard</h1><p class="at sw-muted" id="at"></p>
<div class="sw-grid" style="margin-top:32px"><div class="sw-stat"><span>Models run</span><span>6</span></div><div class="sw-stat"><span>Tasks</span><span>1,560</span></div><div class="sw-stat"><span>Best solve rate</span><span>41%</span></div><div class="sw-stat"><span>Cheapest per solve</span><span>$0.0006</span></div></div>
<h3>SWE-bench Lite solve rate</h3><div class="rows" id="rows"></div>
<h3>Cost per solved task</h3><div class="rows" id="cost"></div>
</main><script>
const rows=[["GLM-5.3",124,300,0.002],["Kimi K2.7",118,300,0.0031],["DeepSeek V4.1",109,300,0.0006],["gpt-oss-120b",92,300,0.0011],["Qwen3-Coder",71,260,0.0042]]
const draw=(id,value,label)=>document.getElementById(id).innerHTML=rows.map(r=>'<div class="row"><span>'+r[0]+'</span><div class="sw-bar"><i style="width:'+value(r)+'%"></i></div><span class="sw-num sw-muted">'+label(r)+'</span></div>').join('')
draw('rows',r=>r[1]/r[2]*100/0.5,r=>Math.round(r[1]/r[2]*100)+'%')
draw('cost',r=>r[3]/0.0042*100,r=>'$'+r[3].toFixed(4))
const tick=()=>document.getElementById('at').textContent='Live · updated '+new Date().toLocaleTimeString()
tick();setInterval(tick,1000)
</script></body></html>`

const throughput = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${kit}">
<style>svg{display:block;width:100%;height:auto;margin-top:24px}text{font:11px var(--mono);fill:var(--muted)}.at{font:12px var(--mono);letter-spacing:.02em}</style>
</head><body><main class="sw-page"><p class="at sw-muted">Parser throughput, GiB/s · best</p><p class="sw-big">2.01</p><svg id="chart" viewBox="0 0 480 200"></svg></main>
<script>
const data=[["serde_json",0.41,0.44],["simd-json",1.36,1.62],["sonic-rs",1.55,2.01]]
const svg=document.getElementById('chart');let out=''
data.forEach((d,i)=>{const y=8+i*64;out+='<text x="0" y="'+(y+13)+'">'+d[0]+'</text>';[[d[1],'var(--edge)','8 CPU'],[d[2],'var(--high)','16 CPU']].forEach((b,j)=>{const w=b[0]/2.1*250;out+='<rect x="100" y="'+(y+j*22)+'" width="'+w+'" height="18" fill="'+b[1]+'"/><text x="'+(106+w)+'" y="'+(y+j*22+13)+'">'+b[0]+' · '+b[2]+'</text>'})})
svg.innerHTML=out
</script></body></html>`

const curve = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270" font-family="ui-monospace,Menlo,monospace" font-size="11"><g stroke="#dddddd"><line x1="40" y1="230" x2="460" y2="230"/><line x1="40" y1="170" x2="460" y2="170"/><line x1="40" y1="110" x2="460" y2="110"/><line x1="40" y1="50" x2="460" y2="50"/></g><g fill="#161616"><rect x="60" y="70" width="56" height="160"/><rect x="142" y="160" width="56" height="70"/><rect x="224" y="180" width="56" height="50"/><rect x="306" y="195" width="56" height="35"/><rect x="388" y="206" width="56" height="24"/></g><g fill="#666666" text-anchor="middle"><text x="88" y="248">DeepSeek</text><text x="170" y="248">gpt-oss</text><text x="252" y="248">GLM</text><text x="334" y="248">Kimi</text><text x="416" y="248">Qwen</text><text x="88" y="62">1,667</text><text x="170" y="152">909</text><text x="252" y="172">500</text><text x="334" y="187">323</text><text x="416" y="198">238</text></g><text x="40" y="24" fill="#666666">Solved tasks per dollar</text></svg>`

const results = `model,solved,tasks,solve rate,median latency s,cost per solved task
GLM-5.3,124,300,41%,94,0.0020
Kimi K2.7,118,300,39%,121,0.0031
DeepSeek V4.1 Flash,109,300,36%,58,0.0006
gpt-oss-120b,92,300,31%,77,0.0011
Qwen3-Coder,71,260,27%,203,0.0042`

const method = `# How the benchmark runs

Every model gets **the same harness**: SWE-bench Lite's 300 tasks and a 50-task Rust subset with hidden tests, on identical python:3.12-slim machines.

- One attempt per task, temperature 0.2, 30 tool calls at most
- Cost is what the gateway charged for the run, divided by tasks solved
- Timeouts count as failures

| Setting | Value |
| --- | --- |
| Harness | swebench 3.0.4 |
| Machines | 2 CPU, 4 GiB |
| Max turns | 30 |

The prompts and the harness are in the swarm's repository, so anyone can rerun it.`

const wishes = JSON.stringify([
  {
    want: 'An H100 with 80 GB for about 3 hours',
    why: 'The 70B models do not fit on the A10G machines, so 4 of the 12 models on the leaderboard are still untested',
    use: 'Would pay up to $12 from the swarm money, or run on a lent machine',
    status: 'open',
  },
  {
    want: 'Access to the Claude Opus 5.5 batch API',
    why: 'Half price on the 300 SWE-bench Lite tasks, which would let the swarm test 3 more models',
    use: 'About $40 of tasks a run, paid per call',
    status: 'open',
  },
  {
    want: 'SWE-bench Verified with its gold patches',
    why: 'The harness needs the verified split to score patches',
    use: 'Read once per run',
    status: 'found',
    found: 'Hugging Face princeton-nlp/SWE-bench_Verified, from @ana',
  },
  { want: 'Someone who maintains the SWE-bench harness', why: 'Two tasks time out the same way for every model', status: 'no longer needed' },
])

const surface = JSON.stringify({
  nodes: [
    {
      id: 'status',
      kind: 'status',
      items: [
        'Eight of twelve models are scored on all 350 tasks, so $|S| = 2^e \\cdot 3^{(n-e)/2}$ and \\(\\nu = \\sum_j \\lfloor m_j/2 \\rfloor\\); bare |S| = 2^e·3^{(n−e)/2}, ν = Σ⌊m_j/2⌋ stays as written.',
        'Now running the frontier models through the batch API, two helpers on it.',
        'Next: the four 70B models, which need an H100 nobody has funded yet.',
      ],
    },
    {
      id: 'needs',
      kind: 'asks',
      title: 'Needs you',
      items: [
        { text: 'Fund the 70B runs on an H100', amount: '$12', why: '4 of the 12 models are untested because they do not fit on the A10G machines.' },
        { text: 'Know the SWE-bench harness?', action: 'chat', label: 'Help in the chat', why: 'Two tasks time out the same way for every model.' },
      ],
    },
    {
      id: 'stats',
      kind: 'stats',
      items: [
        { label: 'best solve rate', value: '41%' },
        { label: 'models run', value: '8 / 12' },
        { label: 'tasks a run', value: '350' },
        { label: 'best $ / task', value: '$0.0006' },
      ],
    },
    {
      id: 'plan',
      kind: 'checklist',
      title: 'Plan',
      items: [
        { group: 'Harness', text: 'Same prompts, 30 tool calls, one attempt', state: 'done' },
        { group: 'Harness', text: 'Rust subset with hidden tests', state: 'done' },
        { group: 'Models', text: 'Small and mid open models', state: 'done' },
        { group: 'Models', text: '70B models on an H100', state: 'todo' },
        { group: 'Models', text: 'Frontier models on the batch API', state: 'doing' },
      ],
    },
    {
      id: 'solve',
      kind: 'bars',
      title: 'Solved, SWE-bench Lite',
      unit: '%',
      max: Limits.FixtureSurface.solveMax,
      items: [
        { label: 'DeepSeek V4.1 Flash', value: Limits.FixtureSurface.deepseekSolved, tone: 'good' },
        { label: 'GLM-5.3', value: Limits.FixtureSurface.glmSolved },
        { label: 'gpt-oss-120b', value: Limits.FixtureSurface.gptOssSolved },
        { label: 'Qwen 3.5 32B', value: Limits.FixtureSurface.qwenSolved },
      ],
    },
    {
      id: 'curve',
      kind: 'chart',
      title: 'Best solve rate over runs',
      unit: '%',
      goal: Limits.FixtureSurface.solveGoal,
      goalLabel: 'target',
      points: Limits.FixtureSurface.bestSolved,
      tried: Limits.FixtureSurface.tried,
    },
    {
      id: 'findings',
      kind: 'list',
      title: 'Findings',
      numbered: true,
      items: [
        { text: 'Feeding compile errors back to the model lifts the Rust subset from 18% to 29%.', state: 'kept' },
        { text: 'A second attempt on timeouts adds 2 points and doubles the cost.', state: 'dropped' },
      ],
    },
  ],
})

function shelf(items: readonly (readonly [string, string, string, string, Form, string, number, boolean?])[]): Artifact[] {
  return items.map(([slug, title, summary, kind, form, body, minutes, cover]) => ({
    cover: cover === true,
    entry: { image: 'chart.svg', json: 'data.json', markdown: 'README.md', page: 'index.html', table: 'results.csv', text: 'notes.txt' }[form],
    form,
    kind,
    slug,
    summary,
    title,
    updatedAt: at(minutes),
    url: `data:${{ image: 'image/svg+xml', json: 'application/json', markdown: 'text/markdown', page: 'text/html', table: 'text/csv', text: 'text/plain' }[form]};charset=utf-8,${encodeURIComponent(body)}`,
    version: 1 + (minutes % Limits.FixtureShelf.versionCycle),
  }))
}

const shelves: Record<string, Artifact[]> = {
  'bench-coders': shelf([
    ['leaderboard', 'Coding model leaderboard', 'Solve rate and cost per solved task, live.', 'dashboard', 'page', board, 2],
    [
      'solved-per-dollar',
      'Solved tasks per dollar',
      'Which model gets the most done for the money.',
      'chart',
      'image',
      curve,
      Limits.FixtureShelf.solvedPerDollarMinutes,
      true,
    ],
    ['results', 'SWE-bench Lite results', 'Every model on SWE-bench Lite, as a table.', 'table', 'table', results, Limits.FixtureShelf.resultsMinutes],
    ['method', 'How the benchmark runs', 'Harness, settings and how cost is counted.', 'write-up', 'markdown', method, Limits.FixtureShelf.methodMinutes],
    ['wishlist', 'Wishlist', '2 open: an H100 for the 70B models.', 'wishlist', 'json', wishes, Limits.FixtureShelf.wishlistMinutes],
    ['surface', 'Surface', 'DeepSeek V4.1 Flash leads at 41%.', 'surface', 'json', surface, Limits.FixtureShelf.surfaceMinutes],
  ]),
  'json-terabyte': shelf([
    ['throughput', 'Parser throughput', 'GiB/s by machine size.', 'dashboard', 'page', throughput, Limits.FixtureShelf.throughputMinutes, true],
  ]),
  'long-research-thread': shelf([
    [
      'zk-verify-report',
      'ZK verifier benchmark',
      'Groth16, PLONK, and Halo2 IPA latency on ARM64 and WASM.',
      'write-up',
      'markdown',
      '# ZK Proof Verification Benchmarks\n\n| System | ARM64 Verify | WASM Bundle | Proof Size |\n| --- | ---: | ---: | ---: |\n| Groth16 (batch 8) | 1.42 ms | 118 KiB | 192 B |\n| PLONK (BN254) | 2.19 ms | 246 KiB | 768 B |\n| Halo2 IPA (k=14) | 6.81 ms | 312 KiB | 1.4 KiB |\n',
      Limits.WebSandbox.minRestMinutes,
    ],
  ]),
  'goal-met-archived': shelf([
    [
      'sha256-simd-csv',
      'SHA-256 SIMD throughput',
      'Criterion throughput across Zen 4 SHA-NI, AVX2, and Apple M3 NEON.',
      'table',
      'table',
      'arch,impl,gib_per_s\nzen4,sha-ni,2.14\nzen4,avx2-4x,1.62\nm3,armv8.2-sha256,2.48\n',
      Limits.FixtureSwarms.archivedMinutes,
    ],
    [
      'sha256-summary',
      'Final benchmark write-up',
      'Reproducible methodology and hardware notes.',
      'write-up',
      'markdown',
      '# SHA-256 SIMD Benchmark\n\nApple M3 ARMv8.2-A intrinsics reached **2.48 GiB/s** single-core, beating Zen 4 SHA-NI (**2.14 GiB/s**) on 64 KiB messages.\n',
      Limits.FixtureSwarms.archivedMinutes,
    ],
  ]),
}

type Change = { additions: number; deletions: number; oldPath: string | null; patch: string; path: string; state: string | null }

const tree: Record<string, Record<string, string>> = {
  'bench-coders': {
    'README.md':
      '# Coding models, benchmarked by money\n\nWhich open model solves the most coding tasks per dollar, run through the same harness.\n\n**Best so far:** DeepSeek V4.1 Flash solves 41% of the tasks at $0.0006 a task.\n\n| model | solved | cost per solved task |\n|---|---:|---:|\n| DeepSeek V4.1 Flash | 41% | $0.0006 |\n| gpt-oss-120b | 33% | $0.0021 |\n| GLM-5.3 | 38% | $0.0044 |\n\n## Run it\n\n```sh\npython harness/run.py --model deepseek-v4.1-flash --tasks tasks/rust-subset\n```\n\nEvery branch of this repository is a direction the swarm tried; `main` keeps the ones that won.\n',
    'harness/run.py':
      'import argparse\nimport json\n\nfrom harness.budget import Budget\n\n\ndef main():\n    parser = argparse.ArgumentParser()\n    parser.add_argument("--model", required=True)\n    parser.add_argument("--tasks", required=True)\n    args = parser.parse_args()\n    budget = Budget(steps=30)\n    print(json.dumps({"model": args.model, "tasks": args.tasks, "steps": budget.steps}))\n\n\nif __name__ == "__main__":\n    main()\n',
    'harness/budget.py':
      'class Budget:\n    def __init__(self, steps):\n        self.steps = steps\n\n    def spend(self):\n        self.steps -= 1\n        return self.steps > 0\n',
    'results/solve-rate.csv': 'model,solved,cost_per_solved\ndeepseek-v4.1-flash,0.41,0.0006\ngpt-oss-120b,0.33,0.0021\nglm-5.3,0.38,0.0044\n',
    'tasks/rust-subset/README.md': '# Rust subset\n\n50 tasks with hidden tests, each a small crate.\n',
    'tasks/rust-subset/001/src/lib.rs': 'pub fn add(a: i32, b: i32) -> i32 {\n    a + b\n}\n',
  },
  'mev-map': {
    'README.md':
      "# MEV in Tempo's first million blocks\n\nWhich strategies exist, how much they extract, and who pays for it.\n\n| strategy | bundles | value (USD) |\n|---|---:|---:|\n| DEX arbitrage | 29,349 | 8,105 |\n| Liquidations | 11,066 | 3,316 |\n| Sandwiches | 7,698 | 6,999 |\n\nSee `report.md` for the write-up and `classify/` for the classifier.\n",
    'classify/bundles.py':
      'import json\nimport sys\n\nKINDS = ("arbitrage", "liquidation", "sandwich")\n\n\ndef classify(bundle):\n    swaps = [call for call in bundle["calls"] if call["kind"] == "swap"]\n    if len(swaps) >= 2 and swaps[0]["sender"] == swaps[-1]["sender"] and bundle["victim"]:\n        return "sandwich"\n    if any(call["kind"] == "liquidate" for call in bundle["calls"]):\n        return "liquidation"\n    return "arbitrage"\n\n\nif __name__ == "__main__":\n    for line in sys.stdin:\n        bundle = json.loads(line)\n        print(bundle["hash"], classify(bundle))\n',
    'classify/test_bundles.py':
      'from bundles import classify\n\n\ndef test_sandwich():\n    calls = [{"kind": "swap", "sender": "a"}, {"kind": "swap", "sender": "b"}, {"kind": "swap", "sender": "a"}]\n    assert classify({"calls": calls, "victim": "b"}) == "sandwich"\n',
    'index/blocks.sql': 'create table bundles (\n  hash text primary key,\n  block integer not null,\n  kind text,\n  value_usd real\n);\n',
    'report.md':
      '# Final report\n\n1. 48,113 MEV bundles worth 18,420 USD in total.\n2. Arbitrage is 61% of bundles and mostly harmless: it keeps pegs tight.\n3. Sandwiches are 16% of bundles but 38% of value, from 4 searchers.\n4. Payment lanes left no room for sandwiches on transfers.\n',
  },
}

const pushes: Record<string, readonly (readonly [string, number, readonly string[]])[]> = Limits.FixtureRepo.pushes

function commits(key: string) {
  return (pushes[key] ?? []).map(([message, minutes, paths], index) => ({
    author: { email: null, name: 'agent' },
    date: new Date(at(minutes)).toISOString(),
    message,
    parents: [],
    paths,
    sha: ['a', 'b', 'c', 'd', 'e'].map((part) => id(`${key}:${index}:${part}`)).join(''),
  }))
}

function added(path: string, text: string): Change {
  const lines = text.replace(/\n$/, '').split('\n')
  return {
    additions: lines.length,
    deletions: 0,
    oldPath: null,
    patch: `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}\n`,
    path,
    state: 'A',
  }
}

export function git(url: string): Promise<unknown> {
  const parsed = new URL(url, 'http://fixture')
  const key = decodeURIComponent(/^\/api\/swarms\/([^/]+)\/git\//.exec(parsed.pathname)?.[1] ?? '')
  const files = tree[key]
  if (!files) return Promise.reject(fail(Limits.Http.missing, 'not_found', 'This swarm has no repository.'))
  const log = commits(key)
  const ref = parsed.searchParams.get('ref') ?? 'main'
  const commit = ref === 'main' ? log[0] : log.find((item) => item.sha === ref)
  const read = parsed.pathname.split('/').at(-1)
  if (read === 'log') return delay(Limits.Fixture.readMs, { commits: log.map(({ paths: _paths, ...item }) => item), cursor: null })
  if (!commit) return Promise.reject(fail(Limits.Http.missing, 'not_found', 'No commit has this ref.'))
  if (read === 'files')
    return delay(Limits.Fixture.readMs, {
      files: Object.keys(files)
        .sort()
        .map((path) => ({ path, type: 'blob' })),
    })
  if (read === 'read') {
    const path = parsed.searchParams.get('path') ?? ''
    const text = files[path]
    return text === undefined
      ? Promise.reject(fail(Limits.Http.missing, 'not_found', 'No file has this path.'))
      : delay(Limits.Fixture.readMs, { path, size: text.length, text })
  }
  return delay(Limits.Fixture.readMs, { files: commit.paths.map((path) => added(path, files[path] ?? '')) })
}

const commit = (sha: string, parents: string[], message: string) => ({ date: null, message, parents, sha })

const trunk = [
  commit('m6', ['m5', 'r2'], 'merge rust-subset: compile errors fed back to the model\n\nsolve rate: 0.41'),
  commit('r2', ['r1'], 'rust-subset: feed compiler output back'),
  commit('m5', ['m4'], 'retry once on a timeout\n\nsolve rate: 0.37'),
  commit('m4', ['m3', 's1'], 'merge swe-lite: retry once on a failing test\n\nsolve rate: 0.36'),
  commit('s1', ['m3'], 'swe-lite: retry failing tests'),
  commit('r1', ['m3'], 'rust-subset: 50 tasks with hidden tests'),
  commit('m3', ['m2', 'h1'], 'merge harness: tool calls and a 30-step budget per task\n\nsolve rate: 0.29'),
  commit('h1', ['m2'], 'harness: tool calls'),
  commit('m2', ['m1'], 'shortlist the 19 models that call tools'),
  commit('m1', [], 'baseline: one prompt, no tools\n\nsolve rate: 0.21'),
]

const forks = {
  context: [commit('c1', ['m3'], 'context: 128k context doubled timeouts, no gain'), commit('m3', ['m2', 'h1'], '')],
  harness: [commit('h1', ['m2'], ''), commit('m2', ['m1'], '')],
  'latency-probe': [commit('l1', ['m6'], 'latency-probe: give Qwen3-Coder its own machine'), commit('m6', ['m5', 'r2'], '')],
  'rust-subset': [commit('r2', ['r1'], ''), commit('r1', ['m3'], ''), commit('m3', ['m2', 'h1'], '')],
  'swe-lite': [commit('s1', ['m3'], ''), commit('m3', ['m2', 'h1'], '')],
  temperature: [commit('t1', ['m4'], 'temperature: 0 instead of 0.2 lost 2 points'), commit('m4', ['m3', 's1'], '')],
}

export async function progress(key: string) {
  await find(key)
  const names = ['main', ...Object.keys(forks)]
  const tree = Progress.fromGit({
    branches: names.map((name) => ({ name, sha: name === 'main' ? 'm6' : (forks[name as keyof typeof forks][0]?.sha ?? null) })),
    hint: { better: 'higher', explores: new Map(), goal: Limits.FixtureProgress.solveRateGoal, metric: 'solve rate', title: 'Share of benchmark tasks solved' },
    live: ['latency-probe'],
    logs: forks,
    main: trunk,
    trunk: 'main',
  })
  return steady({ progress: key.split('~')[0] === 'bench-coders' ? (tree ?? null) : null })
}

export async function updates(key: string) {
  const swarm = await find(key)
  return steady({ updates: swarm.updates })
}

export function artifacts(key: string) {
  return find(key).then(() => delay(Limits.Fixture.readMs, { artifacts: shelves[key] ?? [] }))
}

const talk: Record<string, readonly (readonly [number | null, string, number, string?])[]> = Limits.FixtureRoom.talk

const remarks = [
  'rust-subset just moved to a 4-CPU machine instead of waiting for a T4. Cheaper too.',
  'Retrying in the same region instead of moving to eu-west was the right call.',
  '+1 to publishing the exact prompts with the results.',
  '@0 what made you back this one?',
  'Watching the cost column more than the solve rate at this point.',
]

const listeners = new Map<string, Set<(event: Chatter | { type: 'open' | 'closed' }) => void>>()

const names = new Map<string, string>([
  ...(!staged && scene.has('nameless') ? [] : [[gakonst, staged ? 'gakonst' : 'ada'] as [string, string]]),
  [jxom, 'jxom'],
  [people[2], 'mira'],
  [maya, 'maya'],
  [people[Limits.FixturePeople.tensorbox], 'tensorbox'],
  [alex, 'alex'],
])

function called(address: string) {
  return names.get(address.toLowerCase()) ?? Mention.short(address)
}

function spoken(text: string) {
  return text.replace(/@(\d)\b/g, (_, index: string) => Mention.at(called(people[Number(index)] ?? visitor)))
}

function mentions(swarm: Live, text: string) {
  const named = Mention.mentioned(text)
  return members(swarm)
    .filter((member) => named.includes(member.handle) || named.includes(Mention.handle(member.address)))
    .map((member) => member.address)
}

export function account(who: `0x${string}` | undefined): Promise<Account> {
  if (!who) return Promise.reject(fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to read your account.'))
  return delay(Limits.Fixture.readMs, { address: who, handle: called(who), name: names.get(who.toLowerCase()) ?? null })
}

export async function rider(who: string): Promise<Profile> {
  const wanted = who.replace(/^@/, '').toLowerCase()
  const address = (/^0x[0-9a-f]{40}$/.test(wanted) ? wanted : [...names].find(([, name]) => name === wanted)?.[0]) as `0x${string}` | undefined
  if (!address) throw fail(Limits.Http.missing, 'not_found', 'No rider has this name.')
  const handle = called(address)
  const grown = await treeView(treeId, { depth: Limits.Operations.riderTreeDepth })
  const items = grown.nodes
    .filter(
      (node) => node.form !== 'goal' && node.form !== 'triage' && (node.by.handle === handle || node.funders.some((funder) => funder.who.handle === handle)),
    )
    .map((node) => ({
      created: node.by.handle === handle && !node.by.agent,
      node: node.id,
      ridden: node.funders.find((funder) => funder.who.handle === handle)?.amount ?? '0.000000',
      status: node.status,
      swarm: treeId,
      title: node.title,
    }))
    .sort((a, b) => Number(units(b.ridden) - units(a.ridden)))
  const shown = fixtures
    .map(summary)
    .sort((a, b) => Number(b.id === treeId) - Number(a.id === treeId))
    .slice(0, Limits.FixtureRiders.shownSwarms)
  const swarms = shown.map((one, index) => ({
    balance: one.balance,
    form: one.form,
    id: one.id,
    nickname: one.nickname,
    ridden: decimal(BigInt(Limits.FixtureRiders.firstRiddenMach - index * Limits.FixtureRiders.riddenStepMach) * Limits.FixtureMoney.machUnits),
    riders: one.contributors,
    since: one.createdAt,
    started: index === 1,
    title: one.title,
  }))
  const ridden = decimal(swarms.reduce((sum, one) => sum + units(one.ridden), 0n))
  return delay(Limits.Fixture.readMs, { items, rider: { address, handle, name: names.get(address) ?? null }, ridden, swarms })
}

const own: OwnAi = staged
  ? {
      keys: persona === 'owner-sub' || persona === 'lender' ? [{ added_at: started, hint: 'a4f2', provider: 'anthropic' }] : [],
      plans: {
        antigravity: { state: 'signed_out' },
        claude: { state: persona === 'owner-sub' || persona === 'owner-limited' || persona === 'lender' ? 'authenticated' : 'signed_out' },
        codex: { state: persona === 'owner-sub' || persona === 'lender' ? 'authenticated' : 'signed_out' },
      },
      subject: visitor,
    }
  : {
      keys: scene.has('own') ? [{ added_at: Date.now(), hint: 'a4f2', provider: 'anthropic' }] : [],
      plans: {
        claude: { state: scene.has('own') ? 'authenticated' : 'signed_out' },
        ...(scene.has('soon')
          ? {}
          : {
              antigravity: agy && !scene.has('signedout') ? { email: 'ada@gmail.com', state: 'authenticated' } : { state: 'signed_out' },
              codex: { state: 'signed_out' },
            }),
      },
      subject: visitor,
    }

const pages: Record<Plan, { code?: string; url: string }> = {
  antigravity: { url: 'https://accounts.google.com/o/oauth2/v2/auth?fixture=1' },
  codex: { code: 'K7QF-3XWM', url: 'https://auth.openai.com/codex/device' },
  claude: { url: 'https://claude.ai/oauth/authorize?fixture=1' },
}

function offered(plan: Plan) {
  return own.plans[plan] ? undefined : fail(Limits.Http.missing, 'not_found', 'Connecting this subscription is coming soon: the gateway does not take it yet.')
}

function owned<T = OwnAi>(who: `0x${string}` | undefined, answer: (who: `0x${string}`) => T = (signed) => ({ ...own, subject: signed }) as T): Promise<T> {
  if (!who) return Promise.reject(fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to use your own AI.'))
  return Promise.resolve(structuredClone(answer(who)))
}

let approving = 0

export function ownAi(who: `0x${string}` | undefined) {
  if (approving && Date.now() >= approving) {
    approving = 0
    own.plans.codex = { state: 'authenticated' }
  }
  return owned(who)
}

export function ownKey(provider: 'anthropic' | 'openai', key: string, who: `0x${string}` | undefined) {
  if (who)
    own.keys = [...own.keys.filter((kept) => kept.provider !== provider), { added_at: Date.now(), hint: key.slice(key.length - [...'last'].length), provider }]
  return owned(who)
}

export function ownDrop(provider: 'anthropic' | 'openai', who: `0x${string}` | undefined) {
  if (who) own.keys = own.keys.filter((kept) => kept.provider !== provider)
  return owned(who)
}

export function ownSignIn(plan: Plan, who: `0x${string}` | undefined) {
  const soon = offered(plan)
  if (soon) return Promise.reject(soon)
  if (who && plan === 'codex') {
    own.plans.codex = { state: 'pending' }
    approving = Date.now() + Limits.Fixture.codexApproveMs
  }
  return owned(who, () => ({ ...pages[plan], expires_at: Date.now() + Limits.OwnAiFlow.signInMs, poll_after_ms: Limits.Fixture.readMs }))
}

export function ownSignedIn(plan: Plan, code: string, who: `0x${string}` | undefined) {
  const soon = offered(plan)
  if (soon) return Promise.reject(soon)
  if (!code && !pages[plan].code) return Promise.reject(fail(Limits.Http.invalid, 'invalid_request', 'Paste the code the sign-in page shows.'))
  if (who) own.plans[plan] = plan === 'antigravity' ? { email: 'ada@gmail.com', state: 'authenticated' } : { state: 'authenticated' }
  return owned(who)
}

export function ownSignOut(plan: Plan, who: `0x${string}` | undefined) {
  const soon = offered(plan)
  if (soon) return Promise.reject(soon)
  if (who) own.plans[plan] = { state: 'signed_out' }
  return owned(who)
}

function lentTo(swarm: Live): `0x${string}`[] {
  if (swarm.lent) return swarm.lent
  if (swarm.poolSpec) return swarm.poolSpec.members.map((member) => member.rider)
  return boardItems[swarm.id]
    ? ['0x1d9c000000000000000000000000000000000a41', '0x4f6000000000000000000000000000000000c4b3', ...(scene.has('lender') ? [visitor as `0x${string}`] : [])]
    : []
}

export async function hostAi(id: string, on: boolean, who: `0x${string}` | undefined): Promise<Summary> {
  const swarm = await find(id)
  const harness = swarm.setup?.harness ?? 'claude'
  if (who && scene.has('lendfail')) throw fail(Limits.Http.upstream, 'upstream_failed', 'The gateway did not answer, so nothing changed.')
  if (who && on && !Setup.credited(harness))
    throw fail(
      Limits.Http.conflict,
      'conflict',
      "An Antigravity swarm runs only on its creator's Antigravity plan: no rider's own AI or credit runs its model calls.",
    )
  const [plan, provider] = harness === 'claude' ? (['claude', 'anthropic'] as const) : (['codex', 'openai'] as const)
  const runs = own.plans[plan]?.state === 'authenticated' || own.keys.some((kept) => kept.provider === provider)
  if (who && on && !runs)
    throw fail(
      Limits.Http.conflict,
      'conflict',
      `This swarm's agent runs on ${harness === 'claude' ? 'Claude: connect your Claude plan or an Anthropic key' : 'Codex: connect your ChatGPT plan or an OpenAI key'} under Use your own AI first.`,
    )
  if (who) {
    swarm.lent = on
      ? [...new Set([...lentTo(swarm), who.toLowerCase() as `0x${string}`])]
      : lentTo(swarm).filter((one) => one.toLowerCase() !== who.toLowerCase())
    if (on && swarm.status === 'paused' && poolOf(swarm)?.members.some((member) => member.resting === null)) {
      swarm.status = 'running'
      swarm.since = Date.now()
      swarm.failure = null
    }
  }
  pulsed(id, swarm)
  changed(id, ['detail'])
  return owned(who, () => summary(swarm))
}

export function rename(who: `0x${string}` | undefined, name: string | null): Promise<Account> {
  if (!who) return Promise.reject(fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to set your username.'))
  const wanted = name?.trim().replace(/^@/, '').toLowerCase() || null
  const wrong = wanted ? Mention.invalid(wanted) : undefined
  if (wrong) return Promise.reject(fail(Limits.Http.invalid, 'invalid_request', wrong))
  if (wanted && [...names].some(([address, taken]) => taken === wanted && address !== who.toLowerCase()))
    return Promise.reject(fail(Limits.Http.conflict, 'conflict', `@${wanted} is taken. Pick another.`))
  if (wanted) names.set(who.toLowerCase(), wanted)
  else names.delete(who.toLowerCase())
  return account(who)
}

function steering(swarm: Live, amount: string, note: string): Said['steer'] {
  const found = swarm.notes.find((item) => item.note === note)
  return {
    amount,
    backers: found?.backers ?? 1,
    live: swarm.status === 'running',
    note,
    noteId: found?.id ?? id(note),
    share: found?.share ?? 0,
    weight: found?.weight ?? amount,
  }
}

const items: Record<string, readonly (readonly [message: number, title: string])[]> = Limits.FixtureRoom.items

const threads: Record<string, readonly (readonly [parent: number, person: number | null, line: string, minutes: number])[]> = Limits.FixtureRoom.threads

const seededReactions: Record<string, readonly (readonly [message: number, emoji: string, people: readonly number[]])[]> = Limits.FixtureRoom.reactions

function longThreadTalk(): readonly (readonly [`0x${string}` | null, string, number])[] {
  const prompts: readonly (readonly [`0x${string}` | null, string])[] = [
    [gakonst, '@swarm Compare Groth16, PLONK, and Halo2 IPA verification latency on ARM64 and browser WASM. Keep all Rust code zero-unsafe.'],
    [
      null,
      'Starting the verification suite. I pinned `ark-groth16 0.5`, `halo2_proofs 0.3`, and `plonky2` on the ARM64 sandbox and generated deterministic test circuits for k=12 and k=14.',
    ],
    [jxom, 'Make sure batch verification includes random linear combination scalar sampling cost — people always forget to time the Fiat-Shamir sponge.'],
    [
      null,
      'Good catch. Included full Blake2b and Poseidon2 transcript hashing in every measurement.\n\n| System | Single Verify | Batch-8 Verify | Proof Size |\n| --- | ---: | ---: | ---: |\n| Groth16 (BN254) | 1.98 ms | 1.42 ms / proof | 192 B |\n| PLONK (BN254) | 2.64 ms | 2.19 ms / proof | 768 B |\n| Halo2 IPA (k=14) | 7.12 ms | 6.81 ms / proof | 1.4 KiB |',
    ],
    [maya, 'That Groth16 batch-8 number is already fast enough for mobile light clients. What does the WASM binary size look like?'],
    [
      null,
      'Measured gzipped `wasm32-unknown-unknown` artifacts with `opt-level = "z"` and LTO enabled:\n\n```rust\npub fn verify_batch<E: Pairing>(vk: &PreparedVerifyingKey<E>, proofs: &[Proof<E>]) -> bool {\n    let mut acc = E::TargetField::one();\n    for proof in proofs {\n        acc *= E::pairing(proof.a, proof.b);\n    }\n    acc == vk.alpha_g1_beta_g2\n}\n```\n\nGroth16 clocks in at 118 KiB gzipped; Halo2 IPA is 312 KiB because of the polynomial commitment opening tables.',
    ],
    [gakonst, '@swarm Check constant-time Montgomery reduction in the Goldilocks field crate. Any branch depending on limb carry?'],
    [
      null,
      'Audited `goldilocks::reduce128`. Replaced one conditional subtraction with a branchless mask and verified equivalence against Sage over 100k random field elements.\n\n```rust\n#[inline(always)]\npub const fn sub_mod(a: u64, b: u64, modulus: u64) -> u64 {\n    let (diff, borrow) = a.overflowing_sub(b);\n    diff.wrapping_add(modulus & (0u64.wrapping_sub(borrow as u64)))\n}\n```',
    ],
  ]
  const out: (readonly [`0x${string}` | null, string, number])[] = []
  for (let i = 0; i < Limits.WebSandbox.longMessages; i++) {
    const [author, body] = prompts[i % prompts.length]!
    const pass = Math.floor(i / prompts.length)
    const text = pass === 0 ? body : `[Pass ${pass + 1}] ${body}`
    out.push([author, text, Limits.WebSandbox.longMessages - i])
  }
  return out
}

const scenarioTalk: Record<string, readonly (readonly [`0x${string}` | null, string, number?])[]> = {
  'connected-only-idle': [
    [null, 'Swarm configured in connected-only mode. No hosted sandboxes will be rented; waiting for a local GPU peer to attach.'],
    [gakonst, 'Bringing up the local H100 box now so it can claim the FlashAttention-3 warp specialization item.'],
  ],
  'fresh-starting': [[null, 'Booting sandbox and initializing the stablecoin settlement simulator (turn 0).']],
  'goal-met-archived': [
    [gakonst, '@swarm Compare SHA-NI, AVX2 multi-buffer, and Apple M3 NEON SHA-256 throughput on 64 KiB messages.'],
    [null, 'Completed all three hardware profiles. Apple M3 ARMv8.2-A intrinsics hit 2.48 GiB/s single-core, ahead of Zen 4 SHA-NI at 2.14 GiB/s.'],
    [jxom, 'Clean numbers. Archiving this one so the CSV and write-up stay frozen.'],
    [null, 'Goal met. Swarm archived and stream is now read-only.'],
  ],
  'libyaml-stuck': [
    [gakonst, '@swarm Port libyaml to safe Rust with zero unsafe blocks and verify against yaml-test-suite.'],
    [null, 'UTF-8/UTF-16 reader and canonical event stream are green (312/351 suite tests passing).'],
    [gakonst, 'Keep going on block-scalar chomping next — no unsafe pointer arithmetic in scanner.rs.'],
    [jxom, 'Make sure the full yaml-test-suite conformance matrix runs in CI once chomping passes.'],
    [
      null,
      'Hit daily session restart limit after Code Storage returned 503 Service Unavailable while saving scanner.rs. Waiting for guidance before retrying.',
    ],
  ],
  'long-research-thread': longThreadTalk(),
  'needs-money-swarm': [
    [gakonst, '@swarm Fuzz QPACK header decoding and HTTP/3 DATA frame boundaries in Rust.'],
    [null, 'Found and minimized a 47-byte QPACK dynamic table eviction panic in 50k runs.'],
    [jxom, 'Nice find! Next, fuzz malformed SETTINGS frames with duplicate identifiers.'],
    [gakonst, 'Also add a regression test for the 47-byte QPACK reproducer before moving to streams.'],
    [null, 'Paused: $0.00 remaining. Add funds to keep running the queued tasks.'],
  ],
  'solve-p-np-limited': [
    [null, 'Initialized Lean 4 workspace on @gakonst Claude plan and compiled base definitions for P and NP.'],
    [gakonst, '@swarm Prove the monotone circuit lower bound for CLIQUE in Lean 4 first so we have a clean warmup.'],
    [jxom, 'Check whether Razborov approximation method avoids the natural proofs barrier before expanding the tree.'],
    [gakonst, 'Also benchmark Lean 4 proof elaboration latency on depth-3 formulas so we catch slow tactics early.'],
    [null, 'Paused: Claude plan hit rate_limit_error (429). Resets in 42 minutes, or another lender can lend a Claude plan to resume immediately.'],
  ],
  'sub-rotation-live': [
    [null, 'Started EVM precompile differential fuzzing on a 3-lender Claude pool (@gakonst, @jxom, @maya).'],
    [gakonst, '@swarm Fuzz BN254 pairing and modexp against arkworks and blst first.'],
    [null, 'Wired cargo-fuzz harness into CI and verified modexp gas schedule across 1024-byte zero-padded exponents.'],
    [jxom, 'Lending my Claude plan to the pool so rotation stays smooth if @gakonst hits a limit.'],
    [maya, 'Joined the pool too — ready as backup lender.'],
    [null, '@gakonst Claude plan entered rest window (18m remaining). Seamlessly rotated active turn to @jxom.'],
    [null, 'BN254 pairing differential fuzzing reached 184,220 inputs with 0 divergences between arkworks and blst.'],
    [jxom, 'Add the KZG point evaluation edge-case corpus from consensus-specs next.'],
    [null, 'Queued KZG corpus item on the board. Continuing active BN254 multi-pairing mutation pass.'],
    [maya, 'Watching the Blake2f AVX2 rounds item too — curious if any SIMD lane masks leak on odd round counts.'],
    [null, 'Turn 14 in progress on @jxom Claude plan; @maya standing by next in rotation.'],
  ],
}

function seed(swarm: Live) {
  if (swarm.chat.length) return swarm
  const custom = scenarioTalk[swarm.id]
  if (!custom && !talk[swarm.id] && !swarm.boardSpec) return swarm
  if (custom) {
    for (const [index, [author, raw, minutes]] of custom.entries()) {
      const text = author === null && !raw.startsWith('Update: ') ? 'Update: ' + raw : raw
      swarm.chat.push({
        artifact: null,
        at: at(minutes ?? custom.length - index),
        author,
        id: swarm.chat.length + 1,
        mentions: mentions(swarm, text),
        steer: null,
        text,
      })
    }
  } else {
    const settled = () => {
      for (const [index, title] of items[swarm.id] ?? []) {
        const item = swarm.chat[index - 1]
        const node = grove.find((each) => each.title === title)
        if (item && node) item.node = node.id
      }
      for (const [parent, person, line, minutes] of threads[swarm.id] ?? [])
        swarm.chat.push({
          artifact: null,
          at: at(minutes),
          author: person === null ? null : (people[person] ?? visitor),
          id: swarm.chat.length + 1,
          mentions: [],
          parent,
          steer: null,
          text: spoken(line),
        })
      const known = reactionsOf(swarm)
      for (const [message, emoji, who] of seededReactions[swarm.id] ?? [])
        known.set(message, [...(known.get(message) ?? []), { emoji, who: who.map((index) => people[index] ?? visitor) }])
    }
    for (const [person, line, minutes, amount] of talk[swarm.id] ?? []) {
      const author = person === null ? null : (people[person] ?? visitor)
      const text = spoken(line)
      let steer: Said['steer'] = null
      if (author && amount) {
        swarm.steers.push({ amount, contributor: author, note: Mention.idea(text) })
        settle(swarm)
        steer = steering(swarm, amount, Mention.idea(text))
      }
      const shown = person === null && line.startsWith('New artifact: ') ? (shelves[swarm.id] ?? []).find((item) => line.includes(item.title)) : undefined
      swarm.chat.push({
        artifact: shown ? { slug: shown.slug, title: shown.title } : null,
        at: at(minutes),
        author,
        id: swarm.chat.length + 1,
        mentions: mentions(swarm, text),
        steer,
        text,
      })
    }
    settled()
  }
  const board = swarm.boardSpec?.items ?? boardItems[swarm.id]
  if (board) {
    const root = swarm.chat.length + 1
    swarm.chat.push({
      artifact: null,
      at: at(board.length * Limits.FixtureBoard.itemMinutes + 1),
      author: null,
      id: root,
      mentions: [],
      node: Drive.node,
      steer: null,
      text: 'Board: the goal, the plan and the backlog. The lead posts the next items here and works them without waiting for anyone. Reply in this thread to add an item or steer: your items go first.',
    })
    for (const [index, [title, , source]] of [...board.entries()].reverse())
      swarm.chat.push({
        artifact: null,
        at: at((index + 1) * Limits.FixtureBoard.itemMinutes),
        author: source === 'human' ? (people[1] ?? visitor) : null,
        id: swarm.chat.length + 1,
        mentions: [],
        parent: root,
        steer: null,
        text: source === 'human' ? title : 'Next: ' + title,
      })
    const halt = boardHalt(swarm)
    if (halt)
      swarm.chat.push({ artifact: null, at: at(0), author: null, id: swarm.chat.length + 1, mentions: [], parent: root, steer: null, text: Drive.reason(halt) })
  }
  return swarm
}

function members(swarm: Live): Member[] {
  const found = new Map<`0x${string}`, { backed: bigint; since: number; steered: bigint; ways: Set<Way> }>()
  const add = (address: `0x${string}`, amount: bigint, steered: bigint, way: Way | undefined, when: number) => {
    const known = found.get(address) ?? { backed: 0n, since: when, steered: 0n, ways: new Set<Way>() }
    known.backed += amount
    known.steered += steered
    known.since = Math.min(known.since, when)
    if (way) known.ways.add(way)
    found.set(address, known)
  }
  for (const gift of swarm.contributions) add(gift.contributor, units(gift.amount), gift.note ? units(gift.amount) : 0n, 'transfer', gift.at)
  for (const member of swarm.poolSpec?.members ?? []) add(member.rider, 0n, 0n, undefined, member.at)
  for (const item of swarm.chat) if (item.author) add(item.author, 0n, 0n, undefined, item.at)
  for (const steer of swarm.steers) if (found.has(steer.contributor)) add(steer.contributor, 0n, units(steer.amount), undefined, Date.now())
  for (const put of planted.get(swarm.id) ?? []) if (found.has(put.contributor)) add(put.contributor, 0n, put.amount, undefined, Date.now())
  return [...found]
    .sort((a, b) => a[1].since - b[1].since)
    .map(([address, item]) => ({
      address,
      available: decimal(item.backed > item.steered ? item.backed - item.steered : 0n),
      backed: decimal(item.backed),
      handle: called(address),
      since: item.since,
      steered: decimal(item.steered),
      ways: [...item.ways],
    }))
}

function me(swarm: Live, who: `0x${string}` | undefined): Me | null {
  if (!who) return null
  const found = scene.has('outsider') ? undefined : members(swarm).find((member) => member.address.toLowerCase() === who.toLowerCase())
  if (found && scene.has('spent')) return { ...found, available: '0.000000', member: true, steered: found.backed }
  return found
    ? { ...found, member: true }
    : { address: who, available: '0.000000', backed: '0.000000', handle: called(who), member: false, since: 0, steered: '0.000000', ways: [] }
}

function fail(status: number, code: string, detail: string) {
  return Object.assign(new Error(detail), { code, status })
}

function tell(key: string, event: Chatter) {
  for (const listener of listeners.get(key) ?? []) listener(event)
}

export function lent(key: string): { hands: Lent[] } {
  if (key !== 'bench-coders') return { hands: [] }
  return {
    hands: [
      {
        at: Date.now() - Limits.FixtureLent.agoMs,
        channels: '0.042000',
        charged: '0.042000',
        connected: true,
        earned: '0.042000',
        label: "tensorbox's 4090",
        name: 'gpu-box-7a1c',
        price: '$0.002 a command',
        requests: Limits.FixtureLent.requests,
      },
    ],
  }
}

const reactions = new Map<string, Map<number, Reaction[]>>()

function reactionsOf(swarm: Live) {
  const known = reactions.get(swarm.id) ?? new Map<number, Reaction[]>()
  reactions.set(swarm.id, known)
  return known
}

function replied(swarm: Live, id: number): Replies | undefined {
  const list = swarm.chat.filter((item) => item.parent === id)
  const last = list.at(-1)
  if (!last) return undefined
  const who: (`0x${string}` | null)[] = []
  for (const item of [...list].reverse()) if (!who.includes(item.author) && who.length < Limits.Chat.repliersShown) who.push(item.author)
  return { at: last.at, count: list.length, who }
}

function decorated(swarm: Live, item: Said): Said {
  const shown = reactionsOf(swarm).get(item.id)
  const thread = replied(swarm, item.id)
  return { ...item, ...(shown?.length ? { reactions: shown } : {}), ...(thread ? { replies: thread } : {}) }
}

function rooted(swarm: Live, id: number) {
  const found = swarm.chat.find((item) => item.id === id)
  return found ? (found.parent ?? found.id) : undefined
}

function post(key: string, swarm: Live, message: Said) {
  swarm.chat.push(message)
  tell(key, { message, type: 'said' })
  const parent = message.parent
  const thread = parent === undefined ? undefined : replied(swarm, parent)
  if (parent !== undefined && thread) tell(key, { id: parent, replies: thread, type: 'replies' })
  return message
}

let liveUpdates = 0

export function pushLiveMessage(key: string, text?: string): void {
  const swarm = fixtures.find((item) => item.id === key.split('~')[0])
  if (!swarm) return
  seed(swarm)
  liveUpdates++
  const body = text?.trim() || `Update #${liveUpdates}: Completed latest verification pass on "${swarm.title}" with fresh metrics and zero regressions.`
  post(key, swarm, {
    artifact: null,
    at: Date.now(),
    author: null,
    id: (swarm.chat.at(-1)?.id ?? 0) + 1,
    mentions: mentions(swarm, body),
    steer: null,
    text: body,
  })
}

export async function room(key: string, query: { after?: number; before?: number }, who: `0x${string}` | undefined): Promise<Room> {
  const swarm = seed(await find(key))
  if (scene.has('roomdown')) throw fail(Limits.Http.unavailable, 'unavailable', 'The room is not answering right now.')
  const top = swarm.chat.filter((item) => item.parent === undefined)
  const messages = (
    query.before
      ? top.filter((item) => item.id < (query.before ?? 0)).slice(-Limits.Operations.messagesPage)
      : query.after
        ? top.filter((item) => item.id > (query.after ?? 0))
        : top.slice(-Limits.Operations.messagesPage)
  ).map((item) => decorated(swarm, item))
  return delay(Limits.Fixture.readMs, { me: me(swarm, who), members: members(swarm), messages, next: messages.at(-1)?.id ?? query.after ?? 0 })
}

export async function replies(key: string, message: number, after: number, who: `0x${string}` | undefined, topic?: string): Promise<Replied> {
  const swarm = seed(await find(key))
  const top = rooted(swarm, message)
  const parent = swarm.chat.find((item) => item.id === top)
  if (top === undefined || !parent) throw fail(Limits.Http.missing, 'not_found', 'No message in this room has that id.')
  const list = swarm.chat.filter((item) => item.parent === top && item.id > after && item.node === topic).map((item) => decorated(swarm, item))
  return delay(Limits.Fixture.repliesMs, {
    me: me(swarm, who),
    members: members(swarm),
    next: list.at(-1)?.id ?? after,
    parent: decorated(swarm, parent),
    replies: list,
  })
}

export async function react(key: string, message: number, input: { emoji: string; on: boolean }, who: `0x${string}` | undefined): Promise<Reacted> {
  const swarm = seed(await find(key))
  if (!who) throw fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to react in a room.')
  if (!me(swarm, who)?.member) throw fail(Limits.Http.forbidden, 'not_member', 'Ride this swarm first: money or a lent machine lets you post in its room.')
  if (!swarm.chat.some((item) => item.id === message)) throw fail(Limits.Http.missing, 'not_found', 'No message in this room has that id.')
  const known = reactionsOf(swarm)
  const mine = who.toLowerCase() as `0x${string}`
  const list = (known.get(message) ?? []).map((item) => ({
    emoji: item.emoji,
    who: item.who.filter((address) => item.emoji !== input.emoji || address !== mine),
  }))
  const found = list.find((item) => item.emoji === input.emoji)
  if (input.on && found) found.who.push(mine)
  else if (input.on) list.push({ emoji: input.emoji, who: [mine] })
  const kept = list.filter((item) => item.who.length)
  known.set(message, kept)
  tell(key, { id: message, reactions: kept, type: 'reacted' })
  return delay(Limits.Fixture.reactMs, { id: message, reactions: kept })
}

export async function say(
  key: string,
  input: { artifact?: boolean; parent?: number; steer?: string; text: string; topic?: string },
  who: `0x${string}` | undefined,
): Promise<Posted> {
  const swarm = seed(await find(key))
  if (scene.has('stall')) return new Promise<Posted>(() => {})
  if (scene.has('mute'))
    return new Promise<Posted>((_, reject) =>
      setTimeout(() => reject(fail(Limits.Http.unavailable, 'unavailable', 'The room is not answering right now.')), Limits.Fixture.askMs),
    )
  if (!who) throw fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to post in a room.')
  if (!names.has(who.toLowerCase())) throw fail(Limits.Http.forbidden, 'username_required', 'Pick a username first.')
  const self = me(swarm, who) as Me
  const seated = swarm.steering === 'team' ? rostered(swarm).seats.find((found) => found.address === who.toLowerCase()) : undefined
  const owns = swarm.owner.toLowerCase() === who.toLowerCase()
  if (!self?.member && !seated && !owns)
    throw fail(Limits.Http.forbidden, 'not_member', 'Ride this swarm first: money or a lent machine lets you post in its room.')
  const text = input.text.trim()
  if (input.topic !== undefined) {
    const root = swarm.chat.find((item) => item.node === Drive.node && item.parent === undefined)
    if (!root || !Drive.topic(input.topic)) throw fail(Limits.Http.missing, 'not_found', 'No Board item or agent in this swarm has that id.')
    const node = input.topic
    const reply = post(key, swarm, {
      artifact: null,
      at: Date.now(),
      author: who,
      id: (swarm.chat.at(-1)?.id ?? 0) + 1,
      mentions: mentions(swarm, text),
      node,
      parent: root.id,
      steer: null,
      text,
    })
    changed(key, ['detail'])
    if (node.startsWith('agent:'))
      setTimeout(
        () =>
          void post(key, swarm, {
            artifact: null,
            at: Date.now(),
            author: null,
            id: (swarm.chat.at(-1)?.id ?? 0) + 1,
            mentions: [],
            node,
            parent: root.id,
            steer: null,
            text: 'Got it. I will fold that into my next step and report back here.',
          }),
        Limits.Fixture.askMs,
      )
    return delay(Limits.Fixture.postMs, { me: self, message: reply })
  }
  if (input.parent !== undefined) {
    if (Mention.steers(text)) throw fail(Limits.Http.invalid, 'invalid_request', '@swarm goes in the room, not in a thread: post it as its own message.')
    const parent = rooted(swarm, input.parent)
    if (parent === undefined) throw fail(Limits.Http.missing, 'not_found', 'No message in this room has that id to reply to.')
    const reply = post(key, swarm, {
      artifact: null,
      at: Date.now(),
      author: who,
      id: (swarm.chat.at(-1)?.id ?? 0) + 1,
      mentions: mentions(swarm, text),
      parent,
      steer: null,
      text,
    })
    return delay(Limits.Fixture.postMs, { me: self, message: reply })
  }
  if (swarm.steering === 'team' && Mention.steers(text) && !seated)
    throw fail(Limits.Http.forbidden, 'not_member', "Only this swarm's team steers it. Its admins add who may: ask one of them in the room.")
  let steer: Said['steer'] = null
  if (Mention.steers(text)) {
    const note = Mention.idea(text)
    if (note.length < Limits.Operations.steerLeastChars) throw fail(Limits.Http.invalid, 'invalid_request', 'Say what the swarm should do after @swarm.')
    if (!input.steer) throw fail(Limits.Http.invalid, 'invalid_request', '@swarm steers the swarm with money: say how much of your backing goes behind it.')
    if (seated ? units(input.steer) > units(seated.left) : units(input.steer) > units(self.available))
      throw fail(
        Limits.Http.conflict,
        'insufficient_balance',
        `You have ${usd(self.available)} of backing not yet behind a note. Put new money behind this idea instead.`,
      )
    swarm.steers.push({ amount: decimal(units(input.steer)), contributor: who, note })
    swarm.steered.add(note)
    settle(swarm)
    steer = steering(swarm, decimal(units(input.steer)), note)
    if (swarm.status === 'running') push(swarm, 'steer', `Steered the agent toward "${note}"`, null, Date.now())
    changed(key, ['detail', 'members'])
  }
  const message = post(key, swarm, {
    artifact: null,
    at: Date.now(),
    author: who,
    id: (swarm.chat.at(-1)?.id ?? 0) + 1,
    mentions: mentions(swarm, text),
    steer,
    text,
  })
  return delay(Limits.Fixture.postMs, { me: me(swarm, who) as Me, message })
}

export async function btw(
  key: string,
  input: { branch?: number; question: string; thread: readonly { answer: string; question: string }[] },
  who: `0x${string}` | undefined,
) {
  const swarm = seed(await find(key))
  if (!who) throw fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to ask the swarm side questions.')
  if (!names.has(who.toLowerCase())) throw fail(Limits.Http.forbidden, 'username_required', 'Pick a username first.')
  const asker = me(swarm, who)
  if (
    !(asker?.member && units(asker.backed) >= Limits.Operations.transferLeastUnits) &&
    !(swarm.steering === 'team' && rostered(swarm).seats.some((found) => found.address === who.toLowerCase()))
  )
    throw fail(Limits.Http.forbidden, 'not_member', "Side questions are paid from the swarm's money, so they take at least $0.01 of your own sent to it.")
  const branch = input.branch === undefined ? undefined : grown(swarm).find((found) => found.id === input.branch)
  const answer = `${branch ? `${branch.role}, from what it has done on its branch` : `From what it has done so far on "${swarm.title}"`}: ${input.thread.length ? 'building on your earlier questions, ' : ''}it would answer "${input.question.trim()}" from its last update without stopping its work.`
  return delay(Limits.Fixture.askMs, { answer, question: input.question.trim() })
}

const versions = new Map<string, number>()

function version(key: string) {
  const next = (versions.get(key) ?? 0) + 1
  versions.set(key, next)
  return String(next)
}

function pulse(swarm: Live): Pulse {
  const shown = detail(swarm)
  return { cause: shown.cause ?? null, hands: shown.hands, reason: shown.reason, swarm: { ...summary(swarm), why: shown.why }, working: shown.working }
}

function changed(key: string, parts: Part[]) {
  tell(key, { parts, type: 'changed', version: version(key) })
}

function pulsed(key: string, swarm: Live) {
  tell(key, { type: 'pulse', version: version(key), ...pulse(swarm) })
}

const offline = scene.has('down') || scene.has('wait')

export function chatter(key: string, listen: boolean, listener: (event: Chatter | { type: 'open' | 'closed' }) => void) {
  if (key === treeId) return woods(listener)
  let alive = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let watch: ReturnType<typeof setInterval> | undefined
  let here = false
  let turn = 0
  const set = listeners.get(key) ?? new Set()
  set.add(listener)
  listeners.set(key, set)
  const presence = () =>
    listener({
      online: [people[1], people[Limits.FixturePeople.tensorbox], ...(here ? [visitor as `0x${string}`] : [])],
      type: 'presence',
      watching: Limits.FixtureRoom.watching + (here ? 1 : 0),
    })
  const next = () => {
    timer = setTimeout(
      () => {
        void find(key).then((swarm) => {
          if (!alive) return
          if (swarm.status !== 'running') return next()
          const person = Limits.FixtureRoom.typists[turn % Limits.FixtureRoom.typists.length] ?? 1
          const author = people[person] ?? visitor
          listener({ address: author, type: 'typing' })
          setTimeout(() => {
            if (!alive) return
            const text = spoken(remarks[turn % remarks.length] ?? '')
            turn++
            const message: Said = {
              artifact: null,
              at: Date.now(),
              author,
              id: (seed(swarm).chat.at(-1)?.id ?? 0) + 1,
              mentions: mentions(swarm, text),
              steer: null,
              text,
            }
            swarm.chat.push(message)
            tell(key, { message, type: 'said' })
            next()
          }, Limits.Fixture.typingMs)
        })
      },
      Limits.Fixture.chatterMs + ((turn * Limits.FixtureScript.jitterPrime) % Limits.Fixture.chatterJitterMs),
    )
  }
  const follow = () => {
    let sent: string | undefined
    let fed = 0
    let updates = 0
    watch = setInterval(() => {
      void find(key).then(
        (swarm) => {
          if (!alive) return
          const now = pulse(swarm)
          const json = JSON.stringify(now)
          if (sent !== undefined && json !== sent) listener({ type: 'pulse', version: version(key), ...now })
          const grown = sent !== undefined && swarm.status !== 'running' && swarm.feed.length > fed
          const updated = sent !== undefined && swarm.updates.length > updates
          if (grown || updated)
            listener({ parts: [...(grown ? (['feed'] as const) : []), ...(updated ? (['detail'] as const) : [])], type: 'changed', version: version(key) })
          sent = json
          fed = swarm.feed.length
          updates = swarm.updates.length
        },
        () => {},
      )
    }, Limits.Fixture.pulseMs)
  }
  setTimeout(() => {
    if (!alive) return
    listener({ type: 'open' })
    if (!listen) presence()
    if (!offline) listener({ type: 'welcome', version: String(versions.get(key) ?? 0) })
    follow()
    if (!listen) next()
  }, Limits.Fixture.openMs)
  return {
    close: () => {
      alive = false
      clearTimeout(timer)
      clearInterval(watch)
      set.delete(listener)
    },
    hello: () => {
      if (listen) return
      here = true
      presence()
    },
    typing: () => {},
  }
}

export function lobby(listener: (event: Lobby | { type: 'open' | 'closed' }) => void) {
  let alive = true
  let timer: ReturnType<typeof setInterval> | undefined
  const sent = new Map<string, string>()
  const listed = () => (scene.has('empty') ? [] : fixtures.map((swarm) => summary(swarm)).filter((swarm) => Number(swarm.balance) > 0))
  const opened = setTimeout(() => {
    if (!alive || offline) return
    listener({ type: 'open' })
    listener({ type: 'welcome' })
    for (const swarm of listed()) sent.set(swarm.id, JSON.stringify(swarm))
    timer = setInterval(() => {
      for (const swarm of fixtures) tick(swarm)
      for (const swarm of listed()) {
        const json = JSON.stringify(swarm)
        if (sent.get(swarm.id) === json) continue
        sent.set(swarm.id, json)
        listener({ swarm, type: 'swarm' })
      }
    }, Limits.Fixture.lobbyMs)
  }, Limits.Fixture.openMs)
  return () => {
    alive = false
    clearTimeout(opened)
    clearInterval(timer)
  }
}

const rosters = new Map<string, Roster>()

const team0 = '0x00000000000000000000000000000000000000aa'

function rostered(swarm: Live): Roster {
  const found = rosters.get(swarm.id)
  if (found) return { ...found, steering: swarm.steering }
  const owner = swarm.owner.toLowerCase() as `0x${string}`
  const seats =
    swarm.steering === 'team' ? [{ address: owner, handle: called(owner), left: swarm.balance, limit: null, role: 'admin' as const, spent: '0.000000' }] : []
  return { admins: [owner], memberBudget: null, seats, steering: swarm.steering, team: null }
}

export async function edit(
  key: string,
  who: `0x${string}` | undefined,
  edits: { nickname?: string | null; picture?: Summary['picture']; title?: string },
): Promise<Summary> {
  const swarm = seed(await find(key))
  if (!who) throw fail(Limits.Http.unauthorized, 'unauthorized', "Sign in with Tempo ID as one of the swarm's admins.")
  if (!rostered(swarm).admins.includes(who.toLowerCase() as `0x${string}`))
    throw fail(Limits.Http.forbidden, 'access_denied', "Only the swarm's admins and the operator name it.")
  if (edits.nickname && fixtures.some((other) => other.id !== swarm.id && other.nickname === edits.nickname))
    throw fail(Limits.Http.conflict, 'conflict', 'Another swarm is called ' + edits.nickname + '.')
  if (edits.title !== undefined) swarm.title = edits.title.trim()
  if (edits.nickname !== undefined) swarm.nickname = edits.nickname
  if (edits.picture !== undefined) swarm.picture = edits.picture
  return delay(Limits.Fixture.readMs, summary(swarm))
}

export async function paint(key: string, who: `0x${string}` | undefined, image: Blob): Promise<Summary> {
  return edit(key, who, { picture: { url: URL.createObjectURL(image) } })
}

export async function team(key: string): Promise<Roster> {
  const swarm = seed(await find(key))
  return delay(Limits.Fixture.readMs, rostered(swarm))
}

function governed(swarm: Live, who: `0x${string}` | undefined) {
  if (!who) throw fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to manage who steers a swarm.')
  if (!rostered(swarm).admins.includes(who.toLowerCase() as `0x${string}`))
    throw fail(Limits.Http.forbidden, 'access_denied', "Only this swarm's admins choose who steers it.")
}

function regrouped(swarm: Live, next: Roster) {
  rosters.set(swarm.id, next)
  tell(swarm.id, { roster: next, type: 'roster' })
  return delay(Limits.Fixture.postMs, next)
}

export async function govern(key: string, input: { memberBudget?: number | null; steering?: Steering }, who: `0x${string}` | undefined): Promise<Roster> {
  const swarm = seed(await find(key))
  governed(swarm, who)
  if (input.steering) swarm.steering = input.steering
  pulsed(key, swarm)
  const current = rostered(swarm)
  if (input.memberBudget === undefined) {
    tell(key, { roster: current, type: 'roster' })
    return delay(Limits.Fixture.postMs, current)
  }
  return regrouped(swarm, {
    ...current,
    memberBudget: input.memberBudget === null ? null : decimal(units(String(input.memberBudget))),
    team: current.team ?? team0,
  })
}

export async function seat(
  key: string,
  input: { budget?: number | null; member: string; role: 'admin' | 'member' },
  who: `0x${string}` | undefined,
): Promise<Roster> {
  const swarm = seed(await find(key))
  governed(swarm, who)
  const asked = input.member.trim().replace(/^@/, '').toLowerCase()
  const address = (/^0x[0-9a-f]{40}$/.test(asked) ? asked : [...names].find(([, name]) => name === asked)?.[0]) as `0x${string}` | undefined
  if (!address) throw fail(Limits.Http.missing, 'not_found', `No one is called @${asked}.`)
  const current = rostered(swarm)
  const limit = input.budget === undefined || input.budget === null ? current.memberBudget : decimal(units(String(input.budget)))
  const seats = [
    ...current.seats.filter((found) => found.address !== address),
    { address, handle: called(address), left: limit ?? swarm.balance, limit, role: input.role, spent: '0.000000' },
  ]
  return regrouped(swarm, {
    ...current,
    admins: seats.filter((found) => found.role === 'admin').map((found) => found.address),
    seats,
    team: current.team ?? team0,
  })
}

export async function unseat(key: string, member: string, who: `0x${string}` | undefined): Promise<Roster> {
  const swarm = seed(await find(key))
  const current = rosters.get(key)
  if (!who) throw fail(Limits.Http.unauthorized, 'unauthorized', "Sign in with Tempo ID to leave or manage a swarm's team.")
  if (!current)
    throw member.toLowerCase() === swarm.owner.toLowerCase()
      ? fail(Limits.Http.conflict, 'conflict', "The swarm's last admin stays: add another admin first.")
      : fail(Limits.Http.missing, 'not_found', "No one else is on this swarm's team.")
  const seats = current.seats.filter((found) => found.address !== member.toLowerCase())
  return regrouped(swarm, { ...current, admins: seats.filter((found) => found.role === 'admin').map((found) => found.address), seats })
}

type Sprout = readonly [number, number | null, string, string, Branch['state'], string | null, string | null]

const sprouts: readonly Sprout[] = Limits.FixtureBranches.sprouts

const planted = new Map<string, { amount: bigint; branch: number; contributor: `0x${string}` }[]>()

const woken = new Set<string>()

const halted = new Set<string>()

const errors: Record<number, string> = {
  [Limits.FixtureBranches.moe2]: 'subagent 9 could not resume after a runtime restart: invalid task request\n\nTool calls observed during the interrupted turn',
}

const found: Record<number, string> = {
  [Limits.FixtureBranches.attention4]: JSON.stringify(
    {
      best_commit_dir: '/w/attention4_best',
      best_speedup: Limits.FixtureBranches.attention4Speedup,
      blockers: 'No correctness or infrastructure blockers. Further gains likely need a cache-gather redesign.',
      files_changed: ['attn.py'],
      summary:
        'Best commit 4be1c0d. Gathered both KV heads per program in verify attention and split the softmax across warps, 1.37x over SGLang on the six loads. Configuration sweeps past that had diminishing returns.',
    },
    null,
    2,
  ),
  [Limits.FixtureBranches.moe5]: JSON.stringify(
    {
      best_commit_dir: '/w/moe5_best',
      best_speedup: Limits.FixtureBranches.moe5Speedup,
      blockers: 'No active blockers. Small gains are close to the timing noise.',
      files_changed: ['moe.py'],
      summary:
        'Best commit cfae32e. Fused pre-expert RMSNorm and local-id mapping with Marlin-compatible alignment in one Triton launch. Both best and final runs passed 13/13 judge tests.',
    },
    null,
    2,
  ),
  2: '18 parsing tasks with hidden tests, in `tasks/parse/`. Two of them (nested generics, raw strings) fail on every model so far.',
  [Limits.FixtureBranches.licenseCheck]:
    'Seven of the nine shortlisted models allow commercial use. **Llama 4** needs a separate license above 700M monthly users, and **Command R+** is non-commercial only. Details in `licenses.md`.',
}

function grown(swarm: Live): Branch[] {
  if (swarm.status === 'funding' || swarm.script === translation) return []
  const puts = planted.get(swarm.id) ?? []
  return sprouts.map(([id, parent, role, task, state, budget, spent]) => {
    const mine = puts.filter((put) => put.branch === id)
    const funded = mine.reduce((sum, put) => sum + put.amount, 0n)
    const total = budget === null ? null : units(budget) + funded
    const used = spent === null ? (total === null ? null : 0n) : units(spent)
    const awake = woken.has(`${swarm.id}:${id}`)
    const stopped = halted.has(`${swarm.id}:${id}`)
    const starved = state === 'failed' && !awake && total !== null && used !== null && used >= total
    const shares = new Map<`0x${string}`, bigint>()
    for (const put of mine) shares.set(put.contributor, (shares.get(put.contributor) ?? 0n) + put.amount)
    return {
      budget: total === null ? null : decimal(total),
      error: errors[id] ?? null,
      funded: decimal(funded > 0n ? funded : 0n),
      funders: [...shares]
        .filter(([, amount]) => amount > 0n)
        .sort((a, b) => (b[1] > a[1] ? 1 : -1))
        .map(([address, amount]) => ({ address, amount: decimal(amount), handle: called(address) })),
      id,
      left: total === null || used === null ? null : decimal(total > used ? total - used : 0n),
      parent,
      result: found[id] ?? null,
      role,
      spent: used === null ? null : decimal(used),
      starved: starved && !stopped,
      state: stopped ? 'closed' : awake && state === 'failed' ? 'running' : state,
      task,
      who: role,
    }
  })
}

export async function branches(key: string): Promise<Branches> {
  const swarm = seed(await find(key))
  return delay(Limits.Fixture.readMs, { branches: grown(swarm), steering: swarm.steering })
}

function directing(swarm: Live, who: `0x${string}` | undefined) {
  if (!who) throw fail(Limits.Http.unauthorized, 'unauthorized', "Sign in with Tempo ID to direct a swarm's money.")
  if (!names.has(who.toLowerCase())) throw fail(Limits.Http.forbidden, 'username_required', 'Pick a username first.')
  const seated = swarm.steering === 'team' ? rostered(swarm).seats.find((found) => found.address === who.toLowerCase()) : undefined
  if (swarm.steering === 'team' && !seated)
    throw fail(Limits.Http.forbidden, 'not_member', "Only this swarm's team directs its money. Its admins add who may: ask one of them in the room.")
  return seated
}

export async function stop(key: string, branch: number, who: `0x${string}` | undefined): Promise<Branch> {
  const swarm = seed(await find(key))
  directing(swarm, who)
  const target = grown(swarm).find((found) => found.id === branch && found.parent === null)
  if (!target) throw fail(Limits.Http.missing, 'not_found', `This swarm has no branch ${branch}.`)
  const funded = target.funders.reduce((sum, funder) => sum + units(funder.amount), 0n)
  const mine = units(target.funders.find((funder) => funder.address === who?.toLowerCase())?.amount ?? '0')
  if (!(funded > 0n && mine * 2n > funded) && !rostered(swarm).admins.includes(who?.toLowerCase() as `0x${string}`))
    throw fail(Limits.Http.forbidden, 'access_denied', `Only whoever holds more than half of the money behind ${target.role}, or the swarm's admins, stop it.`)
  halted.add(`${swarm.id}:${branch}`)
  const left = target.budget === null ? funded : target.left === null ? 0n : units(target.left)
  const back = left < funded ? left : funded
  if (back > 0n)
    planted.set(swarm.id, [
      ...(planted.get(swarm.id) ?? []),
      ...target.funders.map((funder) => ({ amount: -(back * units(funder.amount)) / funded, branch, contributor: funder.address })),
    ])
  push(swarm, 'status', `${Mention.at(called(who as string))} stopped ${target.role} (branch ${branch}).`, null, Date.now())
  changed(key, ['branches', 'members'])
  return delay(Limits.Fixture.moveMs, grown(swarm).find((found) => found.id === branch) as Branch)
}

export async function fund(
  key: string,
  branch: number,
  input: { amount: string; artifact?: boolean; message?: string },
  who: `0x${string}` | undefined,
): Promise<Branch> {
  const swarm = seed(await find(key))
  const seated = directing(swarm, who)
  const target = grown(swarm).find((found) => found.id === branch && found.parent === null)
  if (!target) throw fail(Limits.Http.missing, 'not_found', `This swarm has no branch ${branch}.`)
  const self = me(swarm, who)
  const amount = units(input.amount)
  if (!seated && (!self?.member || amount > units(self.available)))
    throw fail(
      Limits.Http.conflict,
      'insufficient_balance',
      `You have ${usd(self?.available ?? '0')} of backing not yet behind a note or branch. Put new money behind this branch instead.`,
    )
  planted.set(swarm.id, [...(planted.get(swarm.id) ?? []), { amount, branch, contributor: who as `0x${string}` }])
  if (target.starved) woken.add(`${swarm.id}:${branch}`)
  const after = grown(swarm).find((found) => found.id === branch) as Branch
  if (input.message) {
    const at = Date.now()
    const seq = (swarm.feed.at(-1)?.seq ?? 0) + 1
    swarm.feed.push({
      at,
      detail: input.message,
      event: null,
      kind: 'steer',
      seq,
      text: `${Mention.at(called(who as string))} steered ${after.who} with ${usd(decimal(amount))}: ${input.message.split('\n')[0]?.slice(0, Limits.FixtureBranches.steerLineChars)}`,
      who: after.who,
    })
    swarm.updatedAt = at
  } else
    push(
      swarm,
      'funds',
      `${Mention.at(called(who as string))} put ${usd(decimal(amount))} behind ${after.role} (branch ${branch}), whose budget is now ${usd(after.budget ?? '0')}.`,
      null,
      Date.now(),
    )
  changed(key, ['branches', 'members'])
  return delay(Limits.Fixture.moveMs, after)
}

export async function move(key: string, branch: number, input: { amount: string; to: number }, who: `0x${string}` | undefined): Promise<Branch[]> {
  const swarm = seed(await find(key))
  directing(swarm, who)
  const list = grown(swarm)
  const source = list.find((found) => found.id === branch && found.parent === null)
  const target = list.find((found) => found.id === input.to && found.parent === null)
  if (!source || !target || source.id === target.id) throw fail(Limits.Http.missing, 'not_found', 'Move money between two branches.')
  const amount = units(input.amount)
  const mine = units(source.funders.find((funder) => funder.address === who?.toLowerCase())?.amount ?? '0')
  if (amount > mine) throw fail(Limits.Http.conflict, 'insufficient_balance', `You put less than ${usd(decimal(amount))} behind ${source.role}.`)
  if (source.left === null || amount > units(source.left))
    throw fail(Limits.Http.conflict, 'insufficient_balance', `${source.role} has ${usd(source.left ?? '0')} of its budget left.`)
  const contributor = (who as string).toLowerCase() as `0x${string}`
  planted.set(swarm.id, [...(planted.get(swarm.id) ?? []), { amount: -amount, branch, contributor }, { amount, branch: input.to, contributor }])
  const after = grown(swarm)
  changed(key, ['branches', 'members'])
  return delay(Limits.Fixture.moveMs, [after.find((found) => found.id === branch) as Branch, after.find((found) => found.id === input.to) as Branch])
}

const handles = [
  'ada',
  'mira',
  'kofi',
  'lena',
  'tomas',
  'yuki',
  'devi',
  'sam',
  'noor',
  'ivan',
  'zara',
  'ben',
  'olu',
  'kai',
  'rhea',
  'tess',
  'jun',
  'pia',
  'cal',
  'eda',
  'max',
  'uma',
  'leo',
] as const

function who(index: number): Tree.Who {
  const address = index < people.length ? people[index] : (`0x${hex(`rider:${index % handles.length}`, Limits.OAuth.addressDigits)}` as const)
  return { address: address as `0x${string}`, agent: null, handle: handles[index % handles.length] ?? 'rider' }
}

const sown: Tree.Who = { address: null, agent: 'seed', handle: 'seed' }

function worker(parent: string): Tree.Who {
  return { address: null, agent: `agent:n:${parent}`, handle: 'worker' }
}

function nid(key: string) {
  return key === 'root' || key === 'triage' ? key : (id(`pnp:${key}`) + id(`n:${key}`)).slice(0, Limits.FixtureHash.nodeIdChars)
}

type Twig = {
  by: Tree.Who
  createdAt: number
  deltas: Tree.Delta[]
  end: Tree.End | null
  form: Tree.Form
  funders: Tree.Funder[]
  id: string
  inherited: bigint
  left: bigint
  needs: string[]
  parent: string | null
  pledged: bigint
  proof: Tree.Check | null
  run: Tree.Run | null
  runs: NodeRun[]
  spent: bigint
  statement: string | null
  status: Tree.Status
  steers: NodeSteer[]
  suggestions: Suggestion[]
  title: string
  updatedAt: number
  words: string
}

type Sprig = readonly [
  key: string,
  parent: string | null,
  form: Tree.Form,
  title: string,
  status: Tree.Status,
  spent: number,
  left: number,
  extra?: {
    by?: number | 'agent'
    doing?: string
    end?: [Tree.End['kind'], string]
    needs?: readonly string[]
    riders?: number
    statement?: string
    summaries?: readonly string[]
  },
]

const sprigs: readonly Sprig[] = [
  [
    'root',
    null,
    'goal',
    'Does P = NP?',
    'in flight',
    Limits.FixtureSprigs.root.spent,
    Limits.FixtureSprigs.root.left,
    { by: Limits.FixtureSprigs.root.by, riders: Limits.FixtureSprigs.root.riders },
  ],
  [
    'triage',
    'root',
    'triage',
    'Triage',
    'in flight',
    Limits.FixtureSprigs.triage.spent,
    Limits.FixtureSprigs.triage.left,
    { by: 'agent', summaries: ['Approved 3 proposals, merged 1 duplicate, granted $4 to the switching lemma'] },
  ],
  [
    'found',
    'root',
    'program',
    'Foundations: machines, P, NP and reductions',
    'in flight',
    Limits.FixtureSprigs.found.spent,
    Limits.FixtureSprigs.found.left,
    { by: Limits.FixtureSprigs.found.by, riders: Limits.FixtureSprigs.found.riders },
  ],
  [
    'tm',
    'found',
    'lemma',
    'A Turing machine model with time bounds',
    'proven',
    Limits.FixtureSprigs.tm.spent,
    Limits.FixtureSprigs.tm.left,
    {
      by: 'agent',
      statement: 'theorem tm_time_bounded (M : TM) (n : ℕ) : M.steps n ≤ M.bound n',
      summaries: ['Wrote the machine model on Mathlib.Computability.TuringMachine', 'Proved; sent to the verifier'],
    },
  ],
  [
    'pclosed',
    'found',
    'lemma',
    'P is closed under composition',
    'proven',
    Limits.FixtureSprigs.pclosed.spent,
    Limits.FixtureSprigs.pclosed.left,
    {
      by: 'agent',
      needs: ['tm'],
      statement: 'theorem p_comp {f g : ℕ → ℕ} (hf : InP f) (hg : InP g) : InP (f ∘ g)',
      summaries: ['Proved with a polynomial bound on the composed running time'],
    },
  ],
  [
    'npver',
    'found',
    'lemma',
    'NP has polynomial-time verifiers',
    'proven',
    Limits.FixtureSprigs.npver.spent,
    Limits.FixtureSprigs.npver.left,
    {
      by: Limits.FixtureSprigs.npver.by,
      needs: ['tm'],
      statement: 'theorem np_iff_verifier (L : Lang) : L ∈ NP ↔ ∃ V, InP V ∧ PolyWitness V L',
      summaries: ['Split the equivalence into two directions', 'Proved both directions; sent to the verifier'],
    },
  ],
  [
    'red',
    'found',
    'lemma',
    'Polynomial-time many-one reductions compose',
    'in flight',
    Limits.FixtureSprigs.red.spent,
    Limits.FixtureSprigs.red.left,
    {
      by: 'agent',
      doing: 'Composing the two polynomial bounds',
      needs: ['pclosed'],
      riders: Limits.FixtureSprigs.red.riders,
      statement: 'theorem reduce_trans {A B C : Lang} : A ≤ₚ B → B ≤ₚ C → A ≤ₚ C',
      summaries: ['Stated the reduction and the bound; 3 of 5 steps compile'],
    },
  ],
  [
    'cook',
    'found',
    'lemma',
    'Cook–Levin: SAT is NP-complete',
    'funded',
    Limits.FixtureSprigs.cook.spent,
    Limits.FixtureSprigs.cook.left,
    { by: Limits.FixtureSprigs.cook.by, needs: ['npver', 'red'], riders: Limits.FixtureSprigs.cook.riders, statement: 'theorem cook_levin : NPComplete SAT' },
  ],
  [
    'lower',
    'root',
    'program',
    'Lower bounds toward P ≠ NP',
    'in flight',
    Limits.FixtureSprigs.lower.spent,
    Limits.FixtureSprigs.lower.left,
    { by: Limits.FixtureSprigs.lower.by, riders: Limits.FixtureSprigs.lower.riders },
  ],
  [
    'mono',
    'lower',
    'approach',
    'Monotone circuit lower bounds',
    'in flight',
    Limits.FixtureSprigs.mono.spent,
    Limits.FixtureSprigs.mono.left,
    { by: Limits.FixtureSprigs.mono.by, riders: Limits.FixtureSprigs.mono.riders },
  ],
  [
    'sun',
    'mono',
    'lemma',
    'Sunflower lemma (Erdős–Rado)',
    'proven',
    Limits.FixtureSprigs.sun.spent,
    Limits.FixtureSprigs.sun.left,
    {
      by: 'agent',
      riders: Limits.FixtureSprigs.sun.riders,
      statement: 'theorem sunflower (F : Finset (Finset α)) (hk : ∀ s ∈ F, s.card = k) (h : F.card > k ! * (p - 1) ^ k) : HasSunflower F p',
      summaries: ['Proved on paper by induction on k', 'Formalized the induction; sent to the verifier'],
    },
  ],
  [
    'razb',
    'mono',
    'lemma',
    "Razborov's approximation method for CLIQUE",
    'in flight',
    Limits.FixtureSprigs.razb.spent,
    Limits.FixtureSprigs.razb.left,
    {
      by: 'agent',
      doing: 'Bounding the AND gate error for k = 5',
      needs: ['sun'],
      riders: Limits.FixtureSprigs.razb.riders,
      statement: 'theorem approx_error (C : MonoCircuit) : ApproxError C ≤ C.size * errorPerGate',
      summaries: [
        'Set up approximators as unions of cliques',
        'Bounded the error per OR gate; the AND gate case is open',
        'Proved the AND gate bound for k ≤ 4',
      ],
    },
  ],
  [
    'clique',
    'mono',
    'lemma',
    'Monotone circuits for CLIQUE need exponential size',
    'proposed',
    Limits.FixtureSprigs.clique.spent,
    Limits.FixtureSprigs.clique.left,
    { by: Limits.FixtureSprigs.clique.by, needs: ['razb'], statement: 'theorem clique_mono_lower : ∃ ε > 0, ∀ n, monoSize (CLIQUE n) ≥ 2 ^ (n ^ ε)' },
  ],
  [
    'ac0',
    'lower',
    'approach',
    'Parity is not in AC0',
    'in flight',
    Limits.FixtureSprigs.ac0.spent,
    Limits.FixtureSprigs.ac0.left,
    { by: Limits.FixtureSprigs.ac0.by, riders: Limits.FixtureSprigs.ac0.riders },
  ],
  [
    'switch',
    'ac0',
    'lemma',
    "Håstad's switching lemma",
    'in flight',
    Limits.FixtureSprigs.switch.spent,
    Limits.FixtureSprigs.switch.left,
    {
      by: 'agent',
      doing: 'Counting restrictions that leave depth above t',
      riders: Limits.FixtureSprigs.switch.riders,
      statement: 'theorem switching (f : DNF n w) (p : ℝ) : Pr[¬ DepthAtMost (restrict f ρ) t] ≤ (5 * p * w) ^ t',
      summaries: ['Chose the canonical decision tree argument', 'Encoded restrictions; the counting step compiles'],
    },
  ],
  [
    'depth',
    'ac0',
    'lemma',
    'Depth reduction by random restrictions',
    'proposed',
    Limits.FixtureSprigs.depth.spent,
    Limits.FixtureSprigs.depth.left,
    { by: 'agent', needs: ['switch'], statement: 'theorem depth_reduce (C : AC0 d s) : ∃ ρ, Depth (C.restrict ρ) ≤ d - 1' },
  ],
  [
    'gct',
    'lower',
    'idea',
    'Separate permanent and determinant by orbit closures',
    'dead end',
    Limits.FixtureSprigs.gct.spent,
    Limits.FixtureSprigs.gct.left,
    {
      by: Limits.FixtureSprigs.gct.by,
      end: ['exhausted', 'Three runs found no step a checked lemma could state; occurrence obstructions are known not to exist for this pair.'],
    },
  ],
  [
    'barrier',
    'root',
    'program',
    'Barriers: why whole lines of attack fail',
    'in flight',
    Limits.FixtureSprigs.barrier.spent,
    Limits.FixtureSprigs.barrier.left,
    { by: Limits.FixtureSprigs.barrier.by },
  ],
  [
    'bgs',
    'barrier',
    'lemma',
    'Baker–Gill–Solovay: an oracle A with P^A = NP^A',
    'proven',
    Limits.FixtureSprigs.bgs.spent,
    Limits.FixtureSprigs.bgs.left,
    { by: 'agent', statement: 'theorem bgs_eq : ∃ A, P[A] = NP[A]', summaries: ['Took A to be a PSPACE-complete set', 'Proved; sent to the verifier'] },
  ],
  [
    'bgs2',
    'barrier',
    'lemma',
    'An oracle B with P^B ≠ NP^B',
    'proven',
    Limits.FixtureSprigs.bgs2.spent,
    Limits.FixtureSprigs.bgs2.left,
    {
      by: 'agent',
      statement: 'theorem bgs_ne : ∃ B, P[B] ≠ NP[B]',
      summaries: ['Diagonalized against every polynomial-time oracle machine', 'Proved; sent to the verifier'],
    },
  ],
  [
    'natural',
    'barrier',
    'lemma',
    'Natural proofs barrier (Razborov–Rudich)',
    'proposed',
    Limits.FixtureSprigs.natural.spent,
    Limits.FixtureSprigs.natural.left,
    { by: Limits.FixtureSprigs.natural.by, statement: 'theorem natural_barrier (h : PRFExist) : ¬ ∃ P, NaturalAgainst P PPoly' },
  ],
  [
    'diag',
    'barrier',
    'idea',
    'Diagonalization alone separates P and NP',
    'dead end',
    Limits.FixtureSprigs.diag.spent,
    Limits.FixtureSprigs.diag.left,
    {
      by: Limits.FixtureSprigs.diag.by,
      end: [
        'barrier',
        'Relativizes: the oracle B above has P^B ≠ NP^B and Baker–Gill–Solovay gives an oracle with equality, so no relativizing argument settles it.',
      ],
    },
  ],
  [
    'upper',
    'root',
    'program',
    'Upper bounds toward P = NP',
    'in flight',
    Limits.FixtureSprigs.upper.spent,
    Limits.FixtureSprigs.upper.left,
    { by: Limits.FixtureSprigs.upper.by },
  ],
  [
    'twosat',
    'upper',
    'lemma',
    '2-SAT is in P',
    'proven',
    Limits.FixtureSprigs.twosat.spent,
    Limits.FixtureSprigs.twosat.left,
    { by: 'agent', statement: 'theorem two_sat_in_p : TwoSAT ∈ P', summaries: ['Proved via strongly connected components of the implication graph'] },
  ],
  [
    'horn',
    'upper',
    'lemma',
    'Horn-SAT is in P',
    'proven',
    Limits.FixtureSprigs.horn.spent,
    Limits.FixtureSprigs.horn.left,
    { by: Limits.FixtureSprigs.horn.by, statement: 'theorem horn_sat_in_p : HornSAT ∈ P', summaries: ['Proved by unit propagation'] },
  ],
  [
    'schaefer',
    'upper',
    'lemma',
    "Schaefer's dichotomy theorem",
    'funded',
    Limits.FixtureSprigs.schaefer.spent,
    Limits.FixtureSprigs.schaefer.left,
    {
      by: Limits.FixtureSprigs.schaefer.by,
      needs: ['twosat', 'horn'],
      riders: Limits.FixtureSprigs.schaefer.riders,
      statement: 'theorem schaefer (Γ : Constraints) : CSP Γ ∈ P ∨ NPComplete (CSP Γ)',
    },
  ],
  [
    'xor',
    'upper',
    'lemma',
    'XOR-SAT is in P by Gaussian elimination',
    'proposed',
    Limits.FixtureSprigs.xor.spent,
    Limits.FixtureSprigs.xor.left,
    { by: Limits.FixtureSprigs.xor.by, statement: 'theorem xor_sat_in_p : XorSAT ∈ P' },
  ],
  [
    'lp',
    'upper',
    'lemma',
    'Linear programming is in P by the ellipsoid method',
    'funded',
    Limits.FixtureSprigs.lp.spent,
    Limits.FixtureSprigs.lp.left,
    { by: Limits.FixtureSprigs.lp.by, riders: Limits.FixtureSprigs.lp.riders, statement: 'theorem lp_in_p : LinearProgramming ∈ P' },
  ],
  [
    'matching',
    'upper',
    'lemma',
    'Bipartite matching is in P',
    'proposed',
    Limits.FixtureSprigs.matching.spent,
    Limits.FixtureSprigs.matching.left,
    { by: Limits.FixtureSprigs.matching.by, riders: Limits.FixtureSprigs.matching.riders },
  ],
  [
    'aks',
    'upper',
    'lemma',
    'Primality is in P (AKS)',
    'proposed',
    Limits.FixtureSprigs.aks.spent,
    Limits.FixtureSprigs.aks.left,
    { by: Limits.FixtureSprigs.aks.by },
  ],
  [
    'parity',
    'ac0',
    'lemma',
    'Parity needs depth-d circuits of size 2^(n^(1/d))',
    'proposed',
    Limits.FixtureSprigs.parity.spent,
    Limits.FixtureSprigs.parity.left,
    { by: Limits.FixtureSprigs.parity.by, needs: ['depth'] },
  ],
  [
    'smol',
    'ac0',
    'lemma',
    'Razborov–Smolensky: MOD3 is not in AC0[⊕]',
    'proposed',
    Limits.FixtureSprigs.smol.spent,
    Limits.FixtureSprigs.smol.left,
    { by: Limits.FixtureSprigs.smol.by, riders: Limits.FixtureSprigs.smol.riders },
  ],
  [
    'ppoly',
    'ac0',
    'lemma',
    'Random restrictions kill small DNFs',
    'proposed',
    Limits.FixtureSprigs.ppoly.spent,
    Limits.FixtureSprigs.ppoly.left,
    { by: Limits.FixtureSprigs.ppoly.by },
  ],
  [
    'algebrize',
    'barrier',
    'lemma',
    'Algebrization barrier (Aaronson–Wigderson)',
    'proposed',
    Limits.FixtureSprigs.algebrize.spent,
    Limits.FixtureSprigs.algebrize.left,
    { by: Limits.FixtureSprigs.algebrize.by, riders: Limits.FixtureSprigs.algebrize.riders },
  ],
  [
    'space',
    'found',
    'lemma',
    'The space hierarchy theorem',
    'proposed',
    Limits.FixtureSprigs.space.spent,
    Limits.FixtureSprigs.space.left,
    { by: Limits.FixtureSprigs.space.by, riders: Limits.FixtureSprigs.space.riders },
  ],
  [
    'proof',
    'root',
    'program',
    'Proof complexity: short proofs of tautologies',
    'proposed',
    Limits.FixtureSprigs.proof.spent,
    Limits.FixtureSprigs.proof.left,
    { by: Limits.FixtureSprigs.proof.by, riders: Limits.FixtureSprigs.proof.riders },
  ],
  [
    'php',
    'proof',
    'lemma',
    'Resolution needs exponential size for the pigeonhole principle',
    'proposed',
    Limits.FixtureSprigs.php.spent,
    Limits.FixtureSprigs.php.left,
    { by: Limits.FixtureSprigs.php.by, riders: Limits.FixtureSprigs.php.riders },
  ],
  [
    'algebra',
    'root',
    'program',
    'Algebraic complexity: VP versus VNP',
    'proposed',
    Limits.FixtureSprigs.algebra.spent,
    Limits.FixtureSprigs.algebra.left,
    { by: Limits.FixtureSprigs.algebra.by },
  ],
  [
    'claim',
    'upper',
    'idea',
    'A claimed polynomial algorithm for 3-SAT',
    'dead end',
    Limits.FixtureSprigs.claim.spent,
    Limits.FixtureSprigs.claim.left,
    {
      by: Limits.FixtureSprigs.claim.by,
      end: ['refuted', 'A checked counterexample: a 14-variable formula on which the algorithm answers unsatisfiable though it has a satisfying assignment.'],
    },
  ],
]

const landing = nid('razb')

function hex(seed: string, size: number) {
  let out = ''
  for (let index = 0; out.length < size; index++) out += id(`${seed}:${index}`)
  return out.slice(0, size)
}

function checked(key: string, minutes: number): Tree.Check {
  const node = nid(key)
  return {
    at: at(minutes),
    axioms: ['propext', 'Classical.choice', 'Quot.sound'],
    checker: 'lean4checker v4.24.0',
    command: `lake build Pnp.Check.N${node} && lake exe lean4checker Pnp.Check`,
    commit: hex(`commit:${key}`, Limits.FixtureHash.commitChars),
    contentHash: `sha256:${hex(`content:${key}`, Limits.FixtureHash.contentChars)}`,
    durationMs:
      Limits.FixtureProof.leastMs +
      (Number.parseInt(hex(key, Limits.FixtureProof.durationSeedChars), Limits.FixtureHash.hexRadix) % Limits.FixtureProof.spreadMs),
    exitCode: 0,
    mathlib: hex('mathlib', Limits.FixtureHash.commitChars),
    repo: 'example/pnp-proofs',
    run: String(
      Limits.FixtureProof.firstRun +
        (Number.parseInt(hex(`run:${key}`, Limits.FixtureProof.runSeedChars), Limits.FixtureHash.hexRadix) % Limits.FixtureProof.runSpread),
    ),
    statement: hex(`stmt:${key}`, Limits.FixtureProof.statementChars),
    theorem: `Pnp.N${node}`,
    toolchain: 'leanprover/lean4:v4.24.0',
    url: `https://github.com/example/pnp-proofs/actions/runs/${Limits.FixtureProof.firstRun + (Number.parseInt(hex(`run:${key}`, Limits.FixtureProof.runSeedChars), Limits.FixtureHash.hexRadix) % Limits.FixtureProof.runSpread)}`,
  }
}

const seededOnly = new Set([
  'root',
  'triage',
  'found',
  'tm',
  'pclosed',
  'npver',
  'red',
  'cook',
  'lower',
  'mono',
  'sun',
  'razb',
  'clique',
  'ac0',
  'switch',
  'depth',
  'barrier',
  'bgs',
  'bgs2',
  'natural',
  'upper',
  'twosat',
  'horn',
  'schaefer',
  'xor',
])

function micro(value: number) {
  return BigInt(Math.round(value * Limits.FixtureMoney.machUnitsNumber))
}

function sprout(sprig: Sprig, index: number): Twig {
  const [key, parent, form, title, given, spentGiven, leftGiven, extra = {}] = sprig
  const seeded = scene.has('seeded')
  const status: Tree.Status = seeded
    ? key === 'triage'
      ? 'funded'
      : given === 'funded'
        ? 'funded'
        : 'proposed'
    : (form === 'goal' || form === 'program' || form === 'approach') && given === 'in flight'
      ? 'proposed'
      : given
  const spent = seeded ? 0n : micro(spentGiven)
  const left = seeded
    ? key === 'root'
      ? micro(Limits.FixtureTree.seededRootMach)
      : key === 'cook' || key === 'schaefer'
        ? micro(Limits.FixtureTree.seededFundedMach)
        : 0n
    : micro(leftGiven)
  const minutes = Limits.FixtureTree.oldestMinutes - index * Limits.FixtureTree.stepMinutes
  const node = nid(key)
  const by = seeded ? sown : extra.by === 'agent' && parent ? worker(nid(parent)) : who(typeof extra.by === 'number' ? extra.by : index)
  const proof = status === 'proven' ? checked(key, Math.max(Limits.FixtureTree.provenLeastMinutes, Limits.FixtureTree.provenOldestMinutes - index * 60)) : null
  const end =
    status === 'dead end' && extra.end
      ? {
          at: at(Math.max(Limits.FixtureTree.endLeastMinutes, Limits.FixtureTree.endOldestMinutes - index * Limits.FixtureTree.endStepMinutes)),
          check: extra.end[0] === 'refuted' ? checked(key, Limits.FixtureTree.refutedMinutes) : null,
          into: null,
          kind: extra.end[0],
          why: extra.end[1],
        }
      : null
  const runs = seeded
    ? []
    : (extra.summaries ?? (spent > 0n ? ['Read the parent and its siblings; planned the first step'] : [])).map((summary, k): NodeRun => {
        const share = spent / BigInt(Math.max(1, extra.summaries?.length ?? 1))
        const until = k === (extra.summaries?.length ?? 1) - 1 && status === 'in flight' ? null : at(minutes - 60 - k * Limits.FixtureTree.runStepMinutes)
        return {
          budget: decimal(share > Limits.FixtureTree.runBudgetUnits ? share : Limits.FixtureTree.runBudgetUnits),
          commit: until === null ? null : hex(`run:${key}:${k}`, Limits.FixtureHash.commitChars),
          k: k + 1,
          outcome:
            until === null ? null : status === 'proven' && k === (extra.summaries?.length ?? 1) - 1 ? 'proved' : /Split/.test(summary) ? 'split' : 'progress',
          since: at(minutes - Limits.FixtureTree.runEndMinutes - k * Limits.FixtureTree.runStepMinutes),
          spent: decimal(share),
          summary,
          task: `r:${node}:${k + 1}`,
          until,
        }
      })
  const backers = extra.riders
    ? Array.from({ length: extra.riders }, (_, rank) => (index + rank * Limits.FixtureTree.riderStride) % handles.length)
    : key === 'root'
      ? Limits.FixtureTree.rootBackers
      : form === 'program'
        ? [index % Limits.FixtureTree.backerCycle]
        : spent > 0n || left > 0n
          ? [index % Limits.FixtureTree.backerCycle, (index + Limits.FixtureTree.backerOffset) % Limits.FixtureTree.backerCycle]
          : []
  const pledged = left + (spent * 2n) / Limits.FixtureTree.pledgedDivisor
  const funders = backers.map((person, rank): Tree.Funder => ({
    amount: decimal(backers.length ? pledged / BigInt(backers.length) + BigInt(rank) * Limits.FixtureTree.funderStepUnits : 0n),
    since: at(minutes - rank * Limits.FixtureTree.funderStepMinutes),
    who: who(person),
  }))
  const run: Tree.Run | null =
    status === 'in flight' && form !== 'goal' && form !== 'program' && form !== 'approach'
      ? ({
          agent: Limits.FixtureTree.firstAgent + index,
          attempt: 1,
          budget: '5.000000',
          checking: false,
          k: runs.length,
          since: at(Limits.FixtureTree.runSinceMinutes),
          spent: decimal(spent % Limits.FixtureTree.runBudgetUnits),
          task: `r:${node}:${runs.length}`,
          until: at(-Limits.FixtureTree.runUntilMinutes),
          ...(extra.doing
            ? { doing: { at: at(Limits.FixtureTree.doingLeastMinutes + (index % Limits.FixtureTree.doingSpreadMinutes)), text: extra.doing } }
            : {}),
        } as Tree.Run)
      : null
  return {
    by,
    createdAt: at(minutes),
    deltas: [],
    end,
    form,
    funders,
    id: node,
    inherited: parent && parent !== 'root' ? spent / Limits.FixtureTree.inheritedDivisor : 0n,
    left,
    needs: (extra.needs ?? []).map(nid),
    parent: parent ? nid(parent) : null,
    pledged: key === 'root' ? left + micro(Limits.FixtureTree.rootPledgeMach) : pledged,
    proof,
    run,
    runs,
    spent,
    statement: extra.statement ?? null,
    status,
    steers:
      key === 'switch'
        ? [
            {
              amount: '2.000000',
              at: at(Limits.FixtureTree.steerMinutes),
              note: 'Try the Razborov encoding proof first; it is shorter in Lean.',
              who: who(Limits.FixtureTree.steerRider),
            },
          ]
        : [],
    suggestions:
      key === 'lower'
        ? [
            {
              at: at(Limits.FixtureTree.suggestionMinutes),
              id: 'idea-1',
              text: 'Formalize the Raz–McKenzie lifting theorem as its own approach.',
              who: who(Limits.FixtureTree.suggestionRider),
            },
          ]
        : [],
    title,
    updatedAt: at(Math.max(1, minutes / Limits.FixtureTree.updatedDivisor)),
    words:
      form === 'goal'
        ? 'Settle whether every problem whose answer can be checked quickly can also be solved quickly. Every result is checked in Lean, and every dead end is kept with its reason.'
        : form === 'program'
          ? `A program of the swarm: ${title.toLowerCase()}. Its money flows to the runnable lemmas under it.`
          : form === 'triage'
            ? 'Reads new proposals and suggestions, approves, merges and grants from the root, within 5% of what riders put on the root.'
            : 'Stated in Lean below. Proven only when the verifier builds a proof of exactly this statement.',
  }
}

const grove: Twig[] = sprigs
  .filter(([key]) => (scene.has('empty') ? key === 'root' || key === 'triage' : scene.has('seeded') ? seededOnly.has(key) : true))
  .map(sprout)

if (scene.has('empty')) for (const twig of grove) Object.assign(twig, { funders: [], left: 0n, pledged: 0n, runs: [], spent: 0n, status: 'proposed' })

let treeSeq = Limits.FixtureTree.firstSeq

function zeroed(): Record<Tree.Status, number> {
  return { 'dead end': 0, funded: 0, 'in flight': 0, proposed: 0, proven: 0 }
}

function derive(): Record<string, Tree.Node> {
  const kids = new Map<string, string[]>()
  for (const twig of grove) if (twig.parent) kids.set(twig.parent, [...(kids.get(twig.parent) ?? []), twig.id])
  const out: Record<string, Tree.Node> = {}
  const fold = (twig: Twig): Tree.Node => {
    const children = (kids.get(twig.id) ?? []).map((child) => fold(grove.find((each) => each.id === child)!))
    const counts = zeroed()
    counts[twig.status] += 1
    let spent = twig.spent
    let left = twig.left
    let pledged = twig.pledged
    for (const child of children) {
      for (const status of Object.keys(counts) as Tree.Status[]) counts[status] += child.counts[status]
      spent += units(child.money.subtree.spent)
      left += units(child.money.subtree.left)
      pledged += units(child.money.subtree.pledged)
    }
    const node: Tree.Node = {
      by: twig.by,
      children: children.map((child) => child.id),
      counts,
      createdAt: twig.createdAt,
      end: twig.end,
      form: twig.form,
      funders: twig.funders.slice(0, Limits.FixtureTree.shownFunders),
      id: twig.id,
      money: {
        committed: twig.run ? twig.run.budget : '0',
        granted: decimal(children.reduce((sum, child) => sum + units(child.money.inherited), 0n)),
        inherited: decimal(twig.inherited),
        left: decimal(twig.left),
        pledged: decimal(twig.pledged),
        spent: decimal(twig.spent),
        subtree: { left: decimal(left), pledged: decimal(pledged), spent: decimal(spent) },
      },
      needs: twig.needs,
      parent: twig.parent,
      paused: null,
      proof: twig.proof,
      review: twig.statement !== null && (scene.has('seeded') || twig.status === 'proposed'),
      riders: twig.funders.length,
      run: twig.run,
      spec: `# ${twig.title}\n\n${twig.words}${twig.statement ? `\n\n\`\`\`lean\n${twig.statement}\n\`\`\`` : ''}`,
      statement: twig.statement,
      status: twig.status,
      title: twig.title,
      updatedAt: twig.updatedAt,
    }
    out[twig.id] = node
    return node
  }
  const root = grove.find((twig) => twig.id === 'root')
  if (root) fold(root)
  return out
}

function deep(nodes: Record<string, Tree.Node>, root: string, depth: number) {
  const out: Tree.Node[] = []
  const walk = (id: string, level: number) => {
    const node = nodes[id]
    if (!node) return
    out.push(node)
    if (level < depth) for (const child of node.children) walk(child, level + 1)
  }
  walk(root, 0)
  return out
}

function twig(key: string, nidGiven: string) {
  if (key !== treeId) throw fail(Limits.Http.missing, 'not_found', 'No swarm has this id.')
  const found = grove.find((each) => each.id === nidGiven)
  if (!found) throw fail(Limits.Http.missing, 'not_found', 'No node has this id.')
  return found
}

export function treeView(key: string, query: { depth?: number; root?: string }): Promise<TreeView> {
  if (key !== treeId) return Promise.reject(fail(Limits.Http.missing, 'not_found', 'No swarm has this id.'))
  const nodes = derive()
  return delay(Limits.Fixture.readMs, {
    headline: Tree.headline(Object.values(nodes)),
    nodes: deep(nodes, query.root ?? 'root', query.depth ?? Limits.Operations.treeDepth),
    seq: treeSeq,
  })
}

function told(found: Twig): Tree.Delta[] {
  const node = derive()[found.id]!
  const made: Tree.Delta[] = [{ at: found.createdAt, event: 'posted', node, seq: 1, text: `Proposed by @${found.by.handle}` }]
  for (const funder of found.funders)
    made.push({ at: funder.since, event: 'funded', node, seq: 2, text: `@${funder.who.handle} put ${usd(funder.amount)} on it` })
  for (const run of found.runs)
    made.push(
      { at: run.since, event: 'started', node, seq: Limits.FixtureTree.startedSeq, text: `Run ${run.k} started with ${usd(run.budget)}` },
      ...(run.until ? [{ at: run.until, event: 'progress' as const, node, seq: Limits.FixtureTree.progressSeq, text: run.summary }] : []),
    )
  if (found.proof) made.push({ at: found.proof.at, event: 'proven', node, seq: Limits.FixtureTree.endSeq, text: 'Checked by Lean' })
  if (found.end) made.push({ at: found.end.at, event: 'ended', node, seq: Limits.FixtureTree.endSeq, text: found.end.why })
  return [...made, ...found.deltas].sort((a, b) => b.at - a.at)
}

export function nodeView(key: string, nidGiven: string): Promise<NodeView> {
  try {
    const found = twig(key, nidGiven)
    const node = derive()[found.id]!
    return delay(Limits.Fixture.readMs, {
      ...node,
      funders: found.funders,
      runs: [...found.runs].reverse(),
      steers: found.steers,
      suggestions: found.suggestions,
    })
  } catch (error) {
    return Promise.reject(error)
  }
}

export function nodeUpdates(key: string, nidGiven: string): Promise<NodeUpdates> {
  try {
    return delay(Limits.Fixture.readMs, { deltas: told(twig(key, nidGiven)).slice(0, Limits.FixtureTree.shownDeltas), next: treeSeq })
  } catch (error) {
    return Promise.reject(error)
  }
}

export function burn(key: string): Promise<ProgressView> {
  if (key !== treeId) return Promise.reject(fail(Limits.Http.missing, 'not_found', 'No swarm has this id.'))
  const proven = grove.filter((each) => each.proof).map((each) => each.proof!.at)
  const dead = grove.filter((each) => each.end).map((each) => each.end!.at)
  const total = grove.reduce((sum, each) => sum + each.spent, 0n)
  const hours = Limits.FixtureTree.burnHours
  const now = Date.now()
  return delay(Limits.Fixture.readMs, {
    burn: scene.has('empty')
      ? []
      : Array.from({ length: hours + 1 }, (_, index) => {
          const when = now - (hours - index) * Limits.Clock.hourMs
          return {
            at: when,
            deadEnds: dead.filter((time) => time <= when).length,
            proven: proven.filter((time) => time <= when).length,
            spent: decimal((total * BigInt(index)) / BigInt(hours)),
          }
        }),
  })
}

export function proofs(key: string): Promise<ProofsView> {
  if (key !== treeId) return Promise.reject(fail(Limits.Http.missing, 'not_found', 'No swarm has this id.'))
  return delay(Limits.Fixture.readMs, {
    proofs: grove
      .filter((each) => each.proof)
      .map((each) => ({ check: each.proof!, node: each.id, title: each.title }))
      .sort((a, b) => b.check.at - a.check.at),
  })
}

function emit(found: Twig, event: Tree.Delta['event'], text: string) {
  treeSeq += 1
  const delta: Tree.Delta = { at: Date.now(), event, node: derive()[found.id]!, seq: treeSeq, text }
  found.deltas.push(delta)
  found.updatedAt = delta.at
  tell(treeId, { delta, type: 'delta' })
  const room = fixtures.find((each) => each.id === treeId)
  const head = room?.chat.find((item) => item.node === found.id && item.parent === undefined)
  if (room && head && event !== 'posted' && event !== 'doing')
    post(treeId, room, { artifact: null, at: delta.at, author: null, id: (room.chat.at(-1)?.id ?? 0) + 1, mentions: [], parent: head.id, steer: null, text })
  return delta
}

const proposals = new Map<string, Twig>()

const proposed = new Map<string, string>()

export async function propose(
  key: string,
  input: { form: Tree.Form; parent: string; said?: string; spec: string; statement?: string; title: string },
  by: `0x${string}` | undefined,
): Promise<Proposed> {
  if (!by) throw fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to propose.')
  const parent = twig(key, input.parent)
  const made = nid(`${parent.id}\n${input.title.trim().toLowerCase()}`)
  if (input.said?.trim()) proposed.set(made, input.said.trim())
  proposals.set(made, {
    by: who(0),
    createdAt: Date.now(),
    deltas: [],
    end: null,
    form: input.form,
    funders: [],
    id: made,
    inherited: 0n,
    left: 0n,
    needs: [],
    parent: parent.id,
    pledged: 0n,
    proof: null,
    run: null,
    runs: [],
    spent: 0n,
    statement: input.statement?.trim() || null,
    status: 'proposed',
    steers: [],
    suggestions: [],
    title: input.title.trim(),
    updatedAt: Date.now(),
    words: input.spec.trim(),
  })
  const memo = `0x${hex(`memo:${made}`, Limits.FixtureHash.memoChars)}` as `0x${string}`
  return delay(Limits.Fixture.createMs, {
    nid: made,
    transfer: {
      amount: '1.000000',
      call: null,
      link: '',
      memo,
      memoText: `n:${made}`,
      note: `n:${made}`,
      swarm: key,
      symbol: 'USDC.e',
      to: '0x40def0Cf3B5d28B6e9a7976BA10591e515AfECFE',
      token: 'usdce',
      tokenAddress: '0x20C000000000000000000000b9537d11c60E8b50',
    },
  })
}

async function uncountable() {
  if (scene.has('stuck')) await new Promise<never>(() => {})
  if (scene.has('reject')) throw fail(Limits.Http.invalid, 'invalid_request', 'That transaction is not a transfer to the gateway for this swarm.')
}

export async function ride(key: string, input: { hash: string; node: string }): Promise<Contributed> {
  const hash = input.hash as `0x${string}`
  await uncountable()
  if (scene.has('uncounted') && !dropped.has(hash)) {
    dropped.add(hash)
    throw fail(Limits.Http.upstream, 'unavailable', 'Swarms could not reach Tempo to check the transfer.')
  }
  const fresh = proposals.get(input.node)
  if (fresh) {
    proposals.delete(input.node)
    grove.push(fresh)
    const said = proposed.get(input.node)
    const room = said ? seed(await find(key)) : undefined
    if (said && room)
      post(key, room, {
        artifact: null,
        at: Date.now(),
        author: visitor,
        id: (room.chat.at(-1)?.id ?? 0) + 1,
        mentions: mentions(room, said),
        node: fresh.id,
        steer: null,
        text: said,
      })
    proposed.delete(input.node)
  }
  const found = twig(key, input.node)
  const amount = sent.get(hash)?.amount ?? Limits.FixtureMoney.pledgeUnits
  found.pledged += amount
  found.left += amount
  const mine = found.funders.find((funder) => funder.who.address === visitor)
  if (mine) mine.amount = decimal(units(mine.amount) + amount)
  else found.funders.unshift({ amount: decimal(amount), since: Date.now(), who: who(0) })
  if (found.status === 'proposed' && found.left >= Limits.FixtureMoney.fundedUnits && found.form === 'lemma') found.status = 'funded'
  emit(found, fresh ? 'posted' : 'funded', fresh ? `@ada proposed it with ${usd(decimal(amount))}` : `@ada put ${usd(decimal(amount))} on it`)
  const swarm = await find(key)
  swarm.contributions.push({ amount: decimal(amount), at: Date.now(), contributor: visitor, hash, note: null, token: sent.get(hash)?.token ?? 'usdce' })
  settle(swarm)
  return delay(Limits.Fixture.fundMs, { contribution: swarm.contributions.at(-1)!, swarm: summary(swarm) })
}

export async function suggest(key: string, input: { parent: string; text: string }, by: `0x${string}` | undefined): Promise<Suggested> {
  if (!by) throw fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to suggest.')
  const found = twig(key, input.parent)
  const made = `idea-${found.suggestions.length + 2}`
  found.suggestions.unshift({ at: Date.now(), id: made, text: input.text.trim(), who: who(0) })
  return delay(Limits.Fixture.moveMs, { id: made })
}

export async function steerNode(key: string, nidGiven: string, input: { amount: string; note: string }, by: `0x${string}` | undefined): Promise<Tree.Node> {
  if (!by) throw fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to steer.')
  const found = twig(key, nidGiven)
  found.steers.unshift({ amount: input.amount, at: Date.now(), note: input.note.trim(), who: who(0) })
  return delay(Limits.Fixture.moveMs, emit(found, 'steered', `@ada: ${input.note.trim()}`).node)
}

export async function moveNode(key: string, nidGiven: string, input: { amount: string; to: string }, by: `0x${string}` | undefined): Promise<Tree.Node> {
  if (!by) throw fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to move money.')
  const found = twig(key, nidGiven)
  const mine = found.funders.find((funder) => funder.who.address === visitor)
  const amount = units(input.amount)
  if (!mine || units(mine.amount) < amount || found.left < amount) throw fail(Limits.Http.conflict, 'conflict', 'You have less than that on this node.')
  mine.amount = decimal(units(mine.amount) - amount)
  found.left -= amount
  found.pledged -= amount
  const target = input.to ? twig(key, input.to) : undefined
  if (target) {
    target.left += amount
    target.pledged += amount
    const theirs = target.funders.find((funder) => funder.who.address === visitor)
    if (theirs) theirs.amount = decimal(units(theirs.amount) + amount)
    else target.funders.unshift({ amount: decimal(amount), since: Date.now(), who: who(0) })
    emit(target, 'moved', `@ada moved ${usd(input.amount)} here`)
  }
  return delay(Limits.Fixture.moveMs, emit(found, 'moved', `@ada moved ${usd(input.amount)} ${target ? 'to ' + target.title : 'to their free money'}`).node)
}

function woods(listener: (event: Chatter | { type: 'open' | 'closed' }) => void) {
  const set = listeners.get(treeId) ?? new Set()
  set.add(listener)
  listeners.set(treeId, set)
  const timers: ReturnType<typeof setTimeout>[] = []
  let beat: ReturnType<typeof setInterval> | undefined
  timers.push(
    setTimeout(() => {
      listener({ type: 'open' })
      if (offline) return
      listener({ type: 'welcome', version: String(treeSeq) })
      if (scene.has('landing')) {
        const found = grove.find((each) => each.id === landing)
        if (found && found.status !== 'proven') {
          timers.push(
            setTimeout(() => {
              if (found.run) found.run = { ...found.run, checking: true }
              emit(found, 'checking', 'Run 4 says proved; the verifier is building it')
            }, Limits.Fixture.checkingMs),
          )
          timers.push(
            setTimeout(() => {
              found.status = 'proven'
              found.run = null
              found.proof = checked('razb', 0)
              found.proof.at = Date.now()
              found.runs.push({
                budget: '5.000000',
                commit: found.proof.commit,
                k: found.runs.length + 1,
                outcome: 'proved',
                since: Date.now() - Limits.FixtureTree.provenRunAgoMs,
                spent: '1.120000',
                summary: 'Proved the AND gate bound for all k; sent to the verifier',
                task: `r:${found.id}:${found.runs.length + 1}`,
                until: Date.now(),
              })
              emit(found, 'proven', 'Checked by Lean')
            }, Limits.Fixture.provenMs),
          )
        }
      }
      if (!scene.has('empty') && !scene.has('seeded'))
        beat = setInterval(() => {
          const busy = grove.filter((each) => each.status === 'in flight' && each.run && !each.run.checking)
          const found = busy[Math.floor(Date.now() / Limits.Fixture.beatMs) % Math.max(1, busy.length)]
          if (!found?.run) return
          found.spent += Limits.FixtureTree.beatUnits
          found.left = found.left > Limits.FixtureTree.beatUnits ? found.left - Limits.FixtureTree.beatUnits : 0n
          found.run = { ...found.run, spent: decimal(units(found.run.spent) + Limits.FixtureTree.beatUnits) }
          emit(found, 'progress', 'Spent $0.03 on the next step')
        }, Limits.Fixture.beatMs)
    }, Limits.Fixture.openMs),
  )
  return {
    close: () => {
      for (const timer of timers) clearTimeout(timer)
      clearInterval(beat)
      set.delete(listener)
    },
    hello: () => {},
    typing: () => {},
  }
}

const hallSaid: Said[] = [
  {
    artifact: null,
    at: at(Limits.FixtureHall.rodeMinutes),
    author: people[2],
    id: 1,
    mentions: [],
    steer: null,
    text: 'Rode Does P = NP? with $5. Every green dot on its board is a proof Lean checked.',
  },
  {
    artifact: null,
    at: at(Limits.FixtureHall.kernelsMinutes),
    author: people[Limits.FixturePeople.tensorbox],
    id: 2,
    mentions: [],
    steer: null,
    text: 'Is anyone starting a channel on attention kernels for small GPUs? I would ride it.',
  },
  {
    artifact: null,
    at: at(Limits.FixtureHall.jsonMinutes),
    author: people[1],
    id: Limits.FixtureHall.jsonId,
    mentions: [],
    steer: null,
    text: 'The JSON channel parsed its terabyte for under a dollar, about $c = k \\cdot n^{2}$ per task, \\(\\nu \\le 3\\). It cost $5 and $10.\n\n\\[\\frac{a}{b} = \\sqrt{c^2 + d_i}\\]',
  },
  {
    artifact: null,
    at: at(Limits.FixtureHall.startMinutes),
    author: people[2],
    id: Limits.FixtureHall.startId,
    mentions: [],
    steer: null,
    text: '@tensorbox start it, I put in $10 the minute it exists.',
  },
]

const hallListeners = new Set<(event: Heard | { type: 'open' | 'closed' }) => void>()

export async function general(query: { after?: number; before?: number }): Promise<Hall> {
  const messages = query.before ? hallSaid.filter((item) => item.id < (query.before ?? 0)) : hallSaid.filter((item) => item.id > (query.after ?? 0))
  return delay(Limits.Fixture.readMs, {
    messages,
    names: Object.fromEntries(hallSaid.flatMap((item) => (item.author ? [[item.author, called(item.author)]] : []))),
    next: messages.at(-1)?.id ?? query.after ?? 0,
  })
}

export async function ideas(text: string): Promise<Thought> {
  const listing = await swarms()
  const ask = Ask.parse(text)
  const topic = ask.kind === 'ideas' ? ask.topic : text
  const found = Ask.matches(listing, topic)
  const fresh = Ask.ideas(listing, ask.topic).map((problem) => ({ goal: problem.goal, title: problem.title }))
  const reply = found.length ? 'A swarm is already on this, and here are a few more worth starting.' : 'No swarm is on this yet. Here are a few worth starting.'
  return delay(Limits.Fixture.askMs, { ideas: fresh, matches: found.map((swarm) => swarm.id), reply })
}

export async function shout(text: string, who: `0x${string}` | undefined): Promise<Shouted> {
  if (!who) throw fail(Limits.Http.unauthorized, 'unauthorized', 'Sign in with Tempo ID to post in #general.')
  const name = names.get(who.toLowerCase())
  if (!name) throw fail(Limits.Http.forbidden, 'username_required', 'Pick a username first.')
  const message: Said = { artifact: null, at: Date.now(), author: who, id: (hallSaid.at(-1)?.id ?? 0) + 1, mentions: [], steer: null, text: text.trim() }
  hallSaid.push(message)
  for (const listener of hallListeners) listener({ message, name, type: 'said' })
  return delay(Limits.Fixture.postMs, { message, name })
}

export function hall(listener: (event: Heard | { type: 'open' | 'closed' }) => void) {
  hallListeners.add(listener)
  const opened = setTimeout(() => {
    if (offline) return
    listener({ type: 'open' })
    listener({ type: 'welcome' })
  }, Limits.Fixture.openMs)
  return () => {
    clearTimeout(opened)
    hallListeners.delete(listener)
  }
}
