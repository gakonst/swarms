import type { Board, Item } from './Drive.ts'
import type { Picture } from './Picture.ts'
import type * as Setup from './Setup.ts'
import type * as Tree from './Tree.ts'

export type Status = 'funding' | 'running' | 'paused' | 'archived'

export type Token = 'ousd' | 'pathusd' | 'usdce'

export type Currency = 'mach' | Token

export type Answer = { at: number; done: boolean; text: string }

export type Cover = { form: 'image' | 'page'; url: string }

export type SwarmForm = 'agent' | 'tree'

export type Summary = {
  ai?: { address: `0x${string}`; handle: string } | null
  answer: Answer | null
  archivedAt: number | null
  form: SwarmForm
  balance: string
  contributors: number
  cover: Cover | null
  createdAt: number
  goal: string
  id: string
  machines: number
  nickname: string | null
  picture?: Picture | null
  pool: string
  problem: string | null
  remaining: string
  setup: Setup.Setup | null
  spent: string
  status: Status
  creator?: `0x${string}` | null
  title: string
  updatedAt: number
  waiting?: Waiting | null
  wallet?: `0x${string}` | null | undefined
  why: Why | null
}

export const plans = ['claude', 'codex', 'antigravity'] as const

export type Plan = (typeof plans)[number]

export const planStates = ['authenticated', 'pending', 'signed_out', 'expired', 'unavailable'] as const

export type PlanState = {
  email?: string
  expires_at?: number
  poll_after_ms?: number
  state: (typeof planStates)[number] | (string & Record<never, never>)
  user_code?: string
  verification_url?: string
}

export type Signing =
  | { at: 'signed-in'; email: string | null; expires: number | null }
  | { at: 'pending'; code: string | null; expires: number | null; pollMs: number | null; url: string }
  | { at: 'signed-out' }
  | { at: 'unavailable' }

export function signing(plan: PlanState | undefined, now: number): Signing {
  if (!plan) return { at: 'unavailable' }
  switch (plan.state) {
    case 'authenticated':
      return { at: 'signed-in', email: plan.email ?? null, expires: plan.expires_at ?? null }
    case 'pending': {
      const url = plan.verification_url
      const live = plan.expires_at === undefined || plan.expires_at > now
      return url && live
        ? { at: 'pending', code: plan.user_code ?? null, expires: plan.expires_at ?? null, pollMs: plan.poll_after_ms ?? null, url }
        : { at: 'signed-out' }
    }
    case 'unavailable':
      return { at: 'unavailable' }
    default:
      return { at: 'signed-out' }
  }
}

export type OwnAi = {
  keys: { added_at: number; hint: string; provider: 'anthropic' | 'openai' }[]
  plans: { claude: PlanState } & Partial<Record<Exclude<Plan, 'claude'>, PlanState>>
  subject: string
}

export type SignIn = { code?: string | undefined; expires_at?: number | undefined; poll_after_ms?: number | undefined; url: string }

export type Listing = { funders: Record<string, Tree.Funder[]>; heads: Record<string, Tree.Headline>; riders: number; swarms: Summary[] }

export type Named = { name: string; nickname: string | null; swarm: string }

export type BranchState = 'pending' | 'running' | 'completed' | 'interrupted' | 'failed' | 'closing' | 'closed'

export type Funder = { address: `0x${string}`; amount: string; handle: string }

export type Branch = {
  budget: string | null
  error: string | null
  funded: string
  funders: Funder[]
  id: number
  left: string | null
  model?: string | null
  parent: number | null
  result: string | null
  role: string
  spent: string | null
  starved: boolean
  state: BranchState
  task: string
  thinking?: string | null
  who: string
}

export type Branches = { branches: Branch[] }

export type Contribution = {
  amount: string
  at: number
  contributor: `0x${string}`
  hash: `0x${string}` | null
  note: string | null
  token: Currency
}

export type Note = {
  backers: number
  id: string
  note: string
  share: number
  steered: boolean
  weight: string
}

export type Update = { at: number; base: string | null; commits: string[]; done: boolean; spent: string; text: string }

export type Pushed = Omit<Update, 'text'>

export type Working = { progressed?: number; since: number; stalled?: boolean }

export type Kind = 'tool' | 'output' | 'message' | 'thinking' | 'steer' | 'funds' | 'status' | 'machine' | 'error'

export type Entry = {
  at: number
  detail: string | null
  event: number | null
  kind: Kind
  seq: number
  text: string
  who: string | null
}

export type Hand = { connected: boolean; name: string }

export type Code = { app: string; backend?: 'nanoversion' | 'git'; clone: string; name: string; owner: string; url?: string }

export type Unavailable = { message: string; reason: 'treasury'; state: 'unavailable' }

export type Snapshot = {
  at: number
  branches?: { name: string; sha: string }[]
  commits: { author?: { email: string | null; name: string | null }; date: string | null; message: string; parents?: string[]; sha: string }[]
  diff: { additions: number; deletions: number; oldPath: string | null; patch: string; path: string; state: string | null }[] | null
  files: string[]
  name: string
  readme: { path: string; text: string } | null
}

export type Prepared = {
  amount: string | null
  call: { data: `0x${string}`; to: `0x${string}` } | null
  link: string
  memo: `0x${string}`
  memoText: string
  note: string | null
  swarm: string
  symbol: string
  to: `0x${string}`
  token: Currency
  tokenAddress: `0x${string}`
}

export type Terms = { channels: string | null; charged: string | null; earned: string | null; price: string | null; requests: number }

export type Lent = { at: number; connected: boolean; contributor?: string | null; label: string; name: string } & Terms

export type Issued = {
  cli: string
  command: string
  label: string
  library: string
  name: string
  npm: string
  swarm: string
  tab: string | null
  token: string
  url: string
}

export type Live =
  | { at: number; type: 'start' }
  | { channel: 'input' | 'text' | 'thinking'; delta: string; item: string; offset: number | null; type: 'delta'; who: string | null }
  | { entry: Entry; type: 'entry' }
  | { type: 'end' | 'idle' }

export type PoolMember = {
  at: number
  calls?: number
  inFlight?: number
  plans?: readonly Plan[]
  resting: number | null
  rider: `0x${string}`
  spentMicro?: number
}

export type PoolCredit = {
  calls: number
  inFlight: number
  resting: number | null
  spentMicro: number
}

export type PoolView = {
  credit?: PoolCredit
  last: `0x${string}` | null
  members: PoolMember[]
}

export type Detail = Summary & {
  about: string | null
  lenders?: `0x${string}`[]
  lenderPool?: PoolView
  board?: Board | null
  cause?: Cause | null | undefined
  code: Code | null
  contributions: Contribution[]
  failure: Failure | null
  feed: Entry[]
  handles?: Record<string, string>
  hands: Hand[]
  notes: Note[]
  reason: string | null
  updates: Pushed[]
  why: Why | null
  working: Working | null
}

export type Config = {
  auth: string
  chainId: number
  explorer: string
  gateway: string
  models: Setup.Price[]
  ownAi: boolean
  reserve: string
  rpc: string
  credit: Credit | null
  machChannel?: MachChannel | undefined
  tokens: { address: `0x${string}`; id: Currency; symbol: string }[]
}

export type Credit = { owner: `0x${string}`; recipient: `0x${string}` }

export type MachChannel = { escrow: `0x${string}`; feeToken: `0x${string}`; operator: `0x${string}`; payee: `0x${string}`; token: `0x${string}` }

export type Brief = Omit<Update, 'text'> & { excerpt: string }

export type Failure = { at: number; code: string | null; message: string; route: string; status: number | null }

export type Provider = 'browserbase' | 'e2b' | 'gateway'

export type Waiting = 'tempo' | Provider

export type Why = 'unfunded' | 'money' | 'provider' | 'costly' | 'rest' | 'idle' | 'stuck'

export type Halt = Why

export const causes = ['starved', 'refused', 'sponsor', 'outage', 'unfunded', 'resting', 'board', 'stalled', 'failing'] as const

export type Cause = (typeof causes)[number]

export type Lifecycle = { status: 'funding'; why: Halt | null } | { status: 'paused'; why: Halt } | { status: 'running'; why: 'stuck' | null }

export type Overview = Summary & {
  about: string | null
  board?: Board | null
  cause?: Cause | null | undefined
  code: Code | null
  contributions: Contribution[]
  failure: Failure | null
  hands: Hand[]
  notes: Note[]
  reason: string | null
  updates: Brief[]
  why: Why | null
  working: Working | null
}

export type Answered = { answer: Answer | null; status: Status; swarm: string; title: string; working: Working | null }

export type Page = { entries: Entry[]; last?: number; next: number }

export type Lanes = { lanes: Record<string, Entry[]>; last: number }

export type Hit = {
  at: number | null
  entry: Pick<Entry, 'kind' | 'seq'> | null
  kind: 'swarm' | 'update' | 'note' | 'feed'
  snippet: string
  swarm: { id: string; status: Status; title: string }
}

export type Found = { hits: Hit[]; terms: string[] }

export type Waited = {
  changed: boolean
  reason: 'updated' | 'idle' | 'timeout'
  swarm: Summary
  update: Update | null
  waited: number
  working: Working | null
}

export type Contributed = { contribution: Contribution; swarm: Summary }

export type Problem = { code: string; detail: string; status: number }

export type Way = 'transfer' | 'machine'

export type Member = {
  address: `0x${string}`
  available: string
  backed: string
  handle: string
  since: number
  steered: string
  ways: Way[]
}

export type Me = Member & { member: boolean }

export type Account = { address: `0x${string}`; handle: string; name: string | null }

export type Steer = { amount: string; backers: number; live: boolean; note: string; noteId: string; share: number; weight: string }

export type Form = 'page' | 'image' | 'markdown' | 'table' | 'json' | 'text'

export type Artifact = {
  cover: boolean
  entry: string
  form: Form
  kind: string
  slug: string
  summary: string | null
  title: string
  updatedAt: number | null
  url: string
  version: number
}

export type Shown = { slug: string; title: string }

export type Reaction = { emoji: string; who: `0x${string}`[] }

export type Replies = { at: number; count: number; who: (`0x${string}` | null)[] }

export type Said = {
  artifact: Shown | null
  at: number
  author: `0x${string}` | null
  id: number
  mentions: `0x${string}`[]
  node?: string
  parent?: number
  peer?: { id: number; name: string }
  reactions?: Reaction[]
  replies?: Replies
  steer: Steer | null
  text: string
}

export type Replied = { me: Me | null; members: Member[]; next: number; parent: Said; replies: Said[] }

export type Reacted = { id: number; reactions: Reaction[] }

export type Room = { items?: Item[]; me: Me | null; members: Member[]; messages: Said[]; next: number }

export type Posted = { me: Me; message: Said }

export type Thought = { ideas: { goal: string; title: string }[]; matches: string[]; reply: string }

export type Part = 'artifacts' | 'branches' | 'code' | 'detail' | 'feed' | 'hands' | 'members' | 'roster'

export type Pulse = { cause?: Cause | null; hands: Hand[]; reason: string | null; swarm: Summary; working: Working | null }

export type Pulsed = Pulse & { why: Why | null }

export type Chatter =
  | { message: Said; type: 'said' }
  | { id: number; reactions: Reaction[]; type: 'reacted' }
  | { id: number; replies: Replies; type: 'replies' }
  | { online: `0x${string}`[]; type: 'presence'; watching: number }
  | { address: `0x${string}`; type: 'typing' }
  | { type: 'welcome'; version: string }
  | ({ type: 'pulse'; version: string } & Pulse)
  | { parts: Part[]; type: 'changed'; version: string }
  | { artifacts: Artifact[]; type: 'artifacts' }
  | { delta: Tree.Delta; type: 'delta' }
  | { entry: Entry; type: 'entry' }

export type TreeView = { headline: Tree.Headline; maxText?: number; nodes: Tree.Node[]; seq: number }

export type NodeRun = {
  budget: string
  commit: string | null
  k: number
  outcome: 'proved' | 'refuted' | 'split' | 'progress' | 'stuck' | null
  since: number
  spent: string
  summary: string
  task: string
  until: number | null
}

export type NodeSteer = { amount: string; at: number; note: string; who: Tree.Who }

export type Suggestion = { at: number; id: string; text: string; who: Tree.Who }

export type NodeView = Tree.Node & { funders: Tree.Funder[]; runs: NodeRun[]; steers: NodeSteer[]; suggestions: Suggestion[] }

export type NodeUpdates = { deltas: Tree.Delta[]; next: number }

export type ProgressView = { burn: Tree.Burn }

export type ProofsView = { proofs: { check: Tree.Check; node: string; title: string }[] }

export type Proposed = { nid: string; transfer: Prepared }

export type Suggested = { id: string }

export type Bucket = { amount: string; node: string; title: string }

export type Standing = { buckets: Bucket[]; committed: string; free: string; refundable: string; spent: string; swarm: string }

export type Ledgered = {
  drift: string
  gateway: { deposited: string; left: string; spent: string } | null
  held: string
  live: string
  ok: boolean
  pledged: string
  spent: string
  swarm: string
}

export type Lobby = { swarm: Summary; type: 'swarm' } | { type: 'welcome' }

export type Hall = { messages: Said[]; names: Record<string, string>; next: number }

export type Shouted = { message: Said; name: string }

export type Heard = { message: Said; name: string; type: 'said' } | { type: 'welcome' }

export type Rode = {
  balance: string
  form: SwarmForm
  id: string
  nickname: string | null
  ridden: string
  riders: number
  since: number
  started: boolean
  title: string
}

export type RodeItem = { created: boolean; node: string; ridden: string; status: Tree.Status; swarm: string; title: string }

export type Profile = { items: RodeItem[]; rider: Account; ridden: string; swarms: Rode[] }
