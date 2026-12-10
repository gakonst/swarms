import * as Memo from '../shared/Memo.ts'
import * as Mention from '../shared/Mention.ts'
import * as Texts from '../shared/Texts.ts'
import * as Tree from '../shared/Tree.ts'
import { redact } from '../shared/Trail.ts'
import * as Chat from './Chat.ts'
import * as Flow from './Flow.ts'
import * as Store from './Store.ts'
import type { Swarm } from './Swarm.ts'
import * as Telegram from './Telegram.ts'
import * as Verify from './Verify.ts'
import * as Machine from './machines/Tree.ts'
import * as Work from './Work.ts'
import * as Limits from '../shared/Limits.ts'
import * as Assert from '../shared/Assert.ts'

export const root = 'root'

export const triage = 'triage'

export type Settings = { ideaMin: string; quietRuns: number; runCap: string; runMin: string; runStep: string; slots: number; triageShare: number }

export const defaults: Settings = {
  ideaMin: '1.000000',
  quietRuns: Limits.Nodes.quietRuns,
  runCap: '25.000000',
  runMin: '0.500000',
  runStep: '5.000000',
  slots: Limits.Nodes.slots,
  triageShare: Limits.Nodes.triageShare,
}

export const retry: Work.Retry = { ...Limits.Nodes.retry }

export const guards = { inherit: true, orphan: true, quiet: true, seed: true, step: true, told: true }

export const stuckRuns = Limits.Nodes.stuckRuns

const lockMs = Limits.Nodes.lockMs

export const schema = [
  'CREATE TABLE IF NOT EXISTS tree_deltas (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, node TEXT NOT NULL, event TEXT NOT NULL, text TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS tree_deltas_node ON tree_deltas (node, seq)',
  'CREATE TABLE IF NOT EXISTS tree_weights (node TEXT PRIMARY KEY, weight INTEGER NOT NULL, at INTEGER NOT NULL)',
]

export type Event = Tree.Delta['event']

export type Pick = { harness: string; model: string; spent: string; turn?: string; why: string | null }

export type Spawned = { agent: string; at: number; pick?: Pick; sub: number; turn?: string }

export type Live = { budget: string; spent: string }

export type Result = {
  children: { needs: string[]; spec: string; statement: string | null; title: string }[]
  commit: string | null
  outcome: 'proved' | 'refuted' | 'split' | 'progress' | 'stuck'
  summary: string
  theorem: string | null
  why: string | null
}

export function nodeId(nid: string) {
  return 'n:' + nid
}

export function runId(nid: string, k: number) {
  return 'r:' + nid + ':' + k
}

export function verifyId(nid: string, sha: string) {
  return 'v:' + nid + ':' + sha.slice(0, Limits.Nodes.verifyShaChars)
}

export function settleId(id: string) {
  return 's:' + id
}

export function nidOf(id: string) {
  return id.split(':')[1] ?? ''
}

export function kOf(id: string) {
  return Number(id.split(':')[2] ?? 0)
}

export function normalized(title: string) {
  return title.trim().replace(/\s+/g, ' ')
}

export async function nid(parent: string, title: string) {
  return (await Store.noteId(parent + '\n' + normalized(title))).slice(0, Limits.Nodes.nidChars)
}

const childId = nid

export async function stmt(statement: string | null) {
  if (!statement?.trim()) return 'none'
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(statement.trim()))
  return Array.from(new Uint8Array(digest).slice(0, Limits.Nodes.statementBytes), (byte) => byte.toString(Limits.Hex.radix).padStart(2, '0')).join('')
}

const fence = '```'

export function spec(input: { statement: string | null; title: string; words: string }) {
  const parts = [normalized(input.title)]
  if (input.words.trim()) parts.push(input.words.trim())
  if (input.statement?.trim()) parts.push(fence + 'lean\n' + input.statement.trim() + '\n' + fence)
  return parts.join('\n\n')
}

export function parse(text: string) {
  const [title = '', ...rest] = text.split('\n')
  const body = rest.join('\n')
  const found = body.match(new RegExp(fence + 'lean\\n([\\s\\S]*?)\\n' + fence))
  return { statement: found?.[1]?.trim() ?? null, title, words: body.replace(found?.[0] ?? '\u0000', '').trim() }
}

export function settings(self: Swarm): Settings {
  return self.kv.get<Settings>('tree') ?? defaults
}

export function units(self: Swarm) {
  const set = settings(self)
  return {
    ideaMin: Memo.units(set.ideaMin),
    quietRuns: set.quietRuns ?? defaults.quietRuns,
    runCap: Memo.units(set.runCap),
    runMin: Memo.units(set.runMin),
    runStep: Memo.units(set.runStep),
    slots: set.slots,
    triageShare: set.triageShare,
  }
}

export function swarm(self: Swarm) {
  const id = self.kv.get<string>('id')
  if (!id) throw new Error('The swarm has no id yet.')
  return id
}

export function changed(self: Swarm) {
  self.treeVersion += 1
  self.touch()
}

function terminal(task: Work.Task | undefined) {
  return !task || Work.terminal(task.phase)
}

export type State = {
  ledger: Flow.Ledger
  nodes: Map<string, Work.Task>
  rows: Flow.Row[]
  runs: Map<string, Work.Task[]>
  tasks: Map<string, Work.Task>
  verifies: Map<string, Work.Task[]>
}

export async function state(self: Swarm): Promise<State> {
  const [tasks, rows] = await Promise.all([self.board.tasks(), Flow.rows(self.env, swarm(self))])
  const nodes = new Map<string, Work.Task>()
  const runs = new Map<string, Work.Task[]>()
  const verifies = new Map<string, Work.Task[]>()
  for (const task of tasks) {
    const kind = task.labels['kind']
    if (kind === 'node') nodes.set(nidOf(task.id), task)
    const node = task.labels['node']
    if (node === undefined) continue
    if (kind === 'run') runs.set(node, [...(runs.get(node) ?? []), task])
    if (kind === 'verify') verifies.set(node, [...(verifies.get(node) ?? []), task])
  }
  return { ledger: Flow.fold(rows), nodes, rows, runs, tasks: new Map(tasks.map((task) => [task.id, task])), verifies }
}

export function needs(task: Work.Task) {
  const label = task.labels['needs']
  return label ? label.split(',').filter(Boolean) : []
}

export function parentOf(task: Work.Task) {
  return task.parent ? nidOf(task.parent) : null
}

export function statusOf(found: State, nid: string): Tree.Status {
  const node = found.nodes.get(nid)
  if (!node) return 'proposed'
  return Tree.status({ node, runs: found.runs.get(nid) ?? [], verifies: found.verifies.get(nid) ?? [] })
}

export function nodeState(found: State, nid: string): Machine.NodeState {
  const task = found.nodes.get(nid)
  if (!task) return { kind: 'proposed' }
  if (task.phase === 'done') return { check: task.outcome && 'done' in task.outcome ? task.outcome.done : '', kind: 'proven' }
  if (terminal(task)) return { end: task.reason ?? '', kind: 'ended' }
  const run = openRun(found, nid)
  const check = (found.verifies.get(nid) ?? []).find((one) => !terminal(one))
  if (run) return { ...(check ? { check: check.id } : {}), kind: 'running', run: run.id }
  if (check) return { check: check.id, kind: 'checking' }
  return { kind: 'open' }
}

function settled(found: State, run: string) {
  return found.tasks.get(settleId(run))?.phase === 'done'
}

function openRun(found: State, nid: string) {
  return (found.runs.get(nid) ?? []).find((task) => !terminal(task) && !settled(found, task.id))
}

function children(found: State, nid: string) {
  return [...found.nodes.values()].filter((task) => parentOf(task) === nid).map((task) => nidOf(task.id))
}

function needsMet(found: State, task: Work.Task) {
  return needs(task).every((need) => found.nodes.get(need)?.phase === 'done')
}

function weights(self: Swarm) {
  return new Map(
    self.ctx.storage.sql
      .exec<{ node: string; weight: number }>('SELECT node, weight FROM tree_weights')
      .toArray()
      .map((row) => [row.node, Number(row.weight)]),
  )
}

export function weigh(self: Swarm, nid: string, weight: number) {
  self.ctx.storage.sql.exec(
    'INSERT INTO tree_weights (node, weight, at) VALUES (?, ?, ?) ON CONFLICT (node) DO UPDATE SET weight = excluded.weight, at = excluded.at',
    nid,
    Math.max(0, Math.min(Limits.Nodes.weightMost, Math.round(weight))),
    Date.now(),
  )
  changed(self)
}

function bucketTotal(found: State, run: string) {
  return found.ledger.runs.get(run) ?? 0n
}

function left(found: State, nid: string) {
  return found.ledger.left.get(nid) ?? 0n
}

function waiting(self: Swarm, nid: string) {
  return (self.kv.get<number>('stuck:' + nid) ?? 0) >= stuckRuns || paused(self, nid) !== null
}

export function paused(self: Swarm, nid: string) {
  const quiet = self.kv.get<number>('quiet:' + nid) ?? 0
  return guards.quiet && quiet >= units(self).quietRuns ? quiet : null
}

export function resume(self: Swarm, nid: string) {
  if (paused(self, nid) === null) return false
  self.kv.delete('quiet:' + nid)
  return true
}

export function emit(self: Swarm, nid: string, event: Event, text: string) {
  const at = Date.now()
  const seq = Number(
    self.ctx.storage.sql
      .exec<{ seq: number }>('INSERT INTO tree_deltas (at, node, event, text) VALUES (?, ?, ?, ?) RETURNING seq', at, nid, event, redact(text))
      .one().seq,
  )
  changed(self)
  if (Chat.threadedEvents.has(event)) Chat.follow(self, nid, text)
  self.ctx.waitUntil(
    Store.find(self.env, swarm(self))
      .then((row) => row && self.beacon(row))
      .catch(() => undefined),
  )
  const told = event === 'proven' || event === 'ended'
  if (!told && !self.listened() && !self.treeWatchers.size) return
  self.ctx.waitUntil(
    view(self)
      .then(async (shown) => {
        const node = shown.nodes.get(nid)
        if (!node) return
        const delta: Tree.Delta = { at, event, node, seq, text: redact(text) }
        if (told)
          await Telegram.announce(self.env, swarm(self), shown.nodes.get(root)?.title ?? '', delta).catch((error: unknown) =>
            console.error('Announcing a delta failed', error),
          )
        await send(self, delta, true)
      })
      .catch((error: unknown) => console.error('Sending a tree delta failed', error)),
  )
}

async function send(self: Swarm, delta: Tree.Delta, stored: boolean) {
  if (self.listened()) Chat.broadcast(self, { delta, type: 'delta' })
  const frame = new TextEncoder().encode((stored ? 'id: ' + delta.seq + '\n' : '') + 'data: ' + JSON.stringify(delta) + '\n\n')
  await Promise.all([...self.treeWatchers].map((writer) => writer.write(frame).catch(() => self.treeWatchers.delete(writer))))
}

export function doing(self: Swarm, nid: string) {
  if (!self.listened() && !self.treeWatchers.size) return
  self.ctx.waitUntil(
    view(self)
      .then(async (shown) => {
        const node = shown.nodes.get(nid)
        if (node) await send(self, { at: node.run?.doing?.at ?? Date.now(), event: 'doing', node, seq: shown.seq, text: node.run?.doing?.text ?? '' }, false)
      })
      .catch((error: unknown) => console.error('Sending what a run is doing failed', error)),
  )
}

export function seq(self: Swarm) {
  return Number(self.ctx.storage.sql.exec<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM tree_deltas').one().seq ?? 0)
}

export type Posting = {
  by: string
  form: Tree.Form
  needs: string[]
  nid?: string
  parent: string | null
  statement: string | null
  title: string
  words: string
}

export async function post(self: Swarm, input: Posting) {
  const id = input.nid ?? (input.parent === null ? root : await nid(input.parent, input.title))
  const posted = await self.board.post({
    id: nodeId(id),
    ...(input.parent === null ? {} : { parent: nodeId(input.parent) }),
    labels: { by: input.by.toLowerCase(), form: input.form, kind: 'node', needs: input.needs.join(','), stmt: await stmt(input.statement) },
    spec: spec(input),
  })
  if (posted.ok) {
    if (!posted.found || !guards.told || !told(self, id)) emit(self, id, 'posted', normalized(input.title))
    if (input.statement !== null && !posted.found) {
      self.kv.put('statement:' + id, input.statement)
      if (self.kv.get<number>('seeded')) self.ctx.waitUntil(statements(self).catch((error: unknown) => console.error('Committing statements failed', error)))
    }
    return { created: !posted.found, nid: id }
  }
  if (posted.rejection.kind === 'Exists') return { created: false, nid: id }
  throw new Error('Posting node ' + id + ' was refused: ' + (Texts.refused("The node's text", posted.rejection) ?? posted.rejection.kind))
}

function told(self: Swarm, nid: string) {
  return self.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM tree_deltas WHERE node = ? AND event = 'posted'", nid).one().n > 0
}

const flushing = new WeakSet<Swarm>()

export async function statements(self: Swarm) {
  if (!self.kv.get<number>('seeded') || flushing.has(self)) return
  flushing.add(self)
  try {
    for (const [key, text] of [...self.kv.list<string>({ prefix: 'statement:' })]) {
      const nid = key.slice('statement:'.length)
      if (text !== '') {
        if (!(await Verify.statement(self.env, swarm(self), nid, text).catch(() => false))) continue
        self.kv.put(key, '')
      }
      if (await charge(self, nid, 'git:statement:' + nid, Verify.cost.commit)) self.kv.delete(key)
    }
  } finally {
    flushing.delete(self)
  }
}

export async function seed(self: Swarm) {
  if (self.kv.get<number>('seeded')) return true
  self.kv.put('seeding', Date.now())
  if (!guards.seed) return seeding(self)
  return Work.serial(self.board, 'seeding', lockMs, () => seeding(self)).catch((error: unknown) => {
    console.error('Seeding the proofs repository waited too long', error)
    return false
  })
}

async function seeding(self: Swarm) {
  if (self.kv.get<number>('seeded')) return true
  const id = swarm(self)
  try {
    if (!self.kv.get<string>('proofsRepo')) {
      const made = await Verify.create(self.env, id)
      if (!made) return false
      self.kv.put('proofsRepo', made)
    }
    if (self.kv.get<string>('proofsRepo') === 'created' && !(await charge(self, root, 'git:create', Verify.cost.create))) return false
    if (!self.kv.get<number>('seedCommitted')) {
      const included = [...self.kv.list<string>({ prefix: 'statement:' })].map(([key]) => key)
      if (!(await Verify.commit(self.env, id, await project(self), Verify.seedMessage))) return false
      self.kv.put('seedCommitted', Date.now())
      for (const key of included) self.kv.delete(key)
    }
    if (!(await charge(self, root, 'git:seed', Verify.cost.commit))) return false
    self.kv.put('seeded', Date.now())
    self.kv.delete('seeding')
    return true
  } catch (error) {
    console.error('Seeding the proofs repository failed', error)
    return false
  }
}

export async function git(self: Swarm) {
  if (!self.kv.get<number>('seeded') && self.kv.get<number>('seeding')) await seed(self)
  await statements(self)
}

export function gitDue(self: Swarm) {
  if (!self.kv.get<number>('seeded')) return !!self.kv.get<number>('seeding')
  return [...self.kv.list({ limit: 1, prefix: 'statement:' })].length > 0
}

async function project(self: Swarm) {
  const [found, template] = await Promise.all([state(self), Verify.template()])
  const files = new Map(template.map((file) => [file.path, file]))
  for (const [nid, task] of found.nodes) {
    const statement = parse(task.spec).statement
    if (statement !== null) files.set(Verify.statementPath(nid), { path: Verify.statementPath(nid), text: Verify.statementFile(nid, statement) })
  }
  return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1))
}

function lineage(found: State, nid: string) {
  const chain = [nid]
  for (let task = found.nodes.get(nid); task;) {
    const parent = parentOf(task)
    if (parent === null || chain.includes(parent)) break
    chain.push(parent)
    task = found.nodes.get(parent)
  }
  return chain
}

export async function charge(self: Swarm, nid: string, key: string, amount: bigint) {
  return budgeting(self, async () => {
    const id = swarm(self)
    if (await Flow.written(self.env, id, key)) return true
    const found = await state(self)
    const chain = [...lineage(found, nid), Flow.free]
    const rest = [...found.ledger.left]
      .filter(([node, value]) => value > 0n && !chain.includes(node))
      .sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0))
      .map(([node]) => node)
    const buckets = [...chain, ...rest].map((node) => ({ held: Flow.shares(found.rows, { node, run: null }), node }))
    const from = buckets.find((one) => Flow.sum(one.held.values()) >= amount)
    if (!from) return false
    const wrote = await Flow.write(self.env, {
      from: { node: from.node, run: null },
      id: key,
      kind: 'spend',
      parts: Flow.split(from.held, amount),
      swarm: id,
      to: null,
    })
    if (wrote) changed(self)
    return wrote
  })
}

export function budgeting<T>(self: Swarm, work: () => Promise<T>) {
  return Work.serial(self.board, 'budgeting', lockMs, work)
}

export function once<T>(self: Swarm, id: string, parent: string, work: () => Promise<T>) {
  return Work.once(self.board, id, lockMs, work, { claims: self.settling, labels: { kind: 'settle', of: parent }, spec: 'settle ' + parent })
}

function nextK(found: State, nid: string) {
  let k = 0
  for (const task of found.runs.get(nid) ?? []) k = Math.max(k, kOf(task.id))
  for (const run of found.ledger.runs.keys()) if (Flow.runNode(run) === nid) k = Math.max(k, kOf(run))
  return k + 1
}

function weight(self: Swarm, found: State, weighed: Map<string, number>, nid: string) {
  const set = weighed.get(nid)
  if (set !== undefined) return set
  const task = found.nodes.get(nid)
  if (!task) return 0
  const by = task.labels['by'] ?? ''
  const parent = parentOf(task)
  if (by === 'seed' || (parent !== null && by === 'agent:n:' + parent)) return 1
  return !guards.inherit || (found.ledger.pledged.get(nid) ?? 0n) >= units(self).ideaMin ? 1 : 0
}

function eligible(self: Swarm, found: State, weighed: Map<string, number>, nid: string) {
  const task = found.nodes.get(nid)
  if (!task || terminal(task) || nid === triage || waiting(self, nid) || !needsMet(found, task)) return false
  const run = openRun(found, nid)
  if (run && bucketTotal(found, run.id) >= units(self).runStep) return false
  return weight(self, found, weighed, nid) > 0
}

async function grant(self: Swarm, found: State, from: string, to: string, amount: bigint, key: string) {
  const parts = Flow.split(Flow.shares(found.rows, { node: from, run: null }), amount)
  if (!parts.length) return 0n
  const written = await Flow.write(self.env, {
    from: { node: from, run: null },
    id: key,
    kind: 'grant',
    parts,
    swarm: swarm(self),
    to: { node: to, run: null },
  })
  if (!written) return 0n
  await refresh(self, found)
  return Flow.sum(parts.map(([, value]) => value))
}

async function refresh(self: Swarm, found: State) {
  found.rows = await Flow.rows(self.env, swarm(self))
  found.ledger = Flow.fold(found.rows)
  changed(self)
}

function grantKey(found: State, from: string, to: string) {
  const prefix = 'grant:' + from + ':' + to + ':'
  let n = 0
  for (const row of found.rows) if (row.kind === 'grant' && row.node === to && row.peer === from) n += 1
  return prefix + n + ':' + found.rows.length
}

function reach(self: Swarm, found: State, weighed: Map<string, number>, nid: string): bigint {
  const task = found.nodes.get(nid)
  const parent = task ? parentOf(task) : null
  if (parent === null) return 0n
  const siblings = children(found, parent).filter((child) => child === nid || eligible(self, found, weighed, child))
  const total = siblings.reduce((sum, child) => sum + weight(self, found, weighed, child), 0)
  if (total <= 0) return 0n
  const above = parent === root ? 0n : reach(self, found, weighed, parent)
  return ((left(found, parent) + above) * BigInt(weight(self, found, weighed, nid))) / BigInt(total)
}

export async function pull(self: Swarm, found: State, nid: string, want: bigint, weighed = weights(self)): Promise<bigint> {
  const task = found.nodes.get(nid)
  const parent = task ? parentOf(task) : null
  if (parent === null || want <= 0n) return 0n
  const share = () => {
    const siblings = children(found, parent).filter((child) => child === nid || eligible(self, found, weighed, child))
    const total = siblings.reduce((sum, child) => sum + weight(self, found, weighed, child), 0)
    const mine = weight(self, found, weighed, nid)
    return total > 0 ? (left(found, parent) * BigInt(mine)) / BigInt(total) : 0n
  }
  if (share() < want && parent !== root) await pull(self, found, parent, want - share(), weighed)
  const take = share() < want ? share() : want
  if (take <= 0n) return 0n
  return grant(self, found, parent, nid, take, grantKey(found, parent, nid))
}

async function commit(self: Swarm, found: State, nid: string, run: string, amount: bigint, key: string) {
  const parts = Flow.split(Flow.shares(found.rows, { node: nid, run: null }), amount)
  if (!parts.length) return false
  const written = await Flow.write(self.env, { from: { node: nid, run: null }, id: key, kind: 'commit', parts, swarm: swarm(self), to: { node: nid, run } })
  if (written) await refresh(self, found)
  return written
}

export async function postRun(self: Swarm, found: State, nid: string, run: string) {
  const node = found.nodes.get(nid)
  const posted = await self.board.post(
    {
      id: run,
      labels: { kind: 'run', node: nid },
      needs: node ? needs(node).map(nodeId) : [],
      parent: nodeId(nid),
      spec: 'run ' + kOf(run) + ' of ' + nid,
      terms: { retry },
    },
    { key: 'commit:' + nid + ':' + kOf(run) },
  )
  if (!posted.ok && posted.rejection.kind !== 'Exists') throw new Error('Posting ' + run + ' was refused: ' + posted.rejection.kind)
  changed(self)
}

export async function start(self: Swarm, found: State, nid: string, weighed = weights(self)) {
  const task = found.nodes.get(nid)
  if (!task || nid === triage || waiting(self, nid) || !needsMet(found, task)) return false
  const k = nextK(found, nid)
  if (!Machine.node(nodeState(found, nid), { kind: 'start', run: runId(nid, k) }).ok) return false
  if (children(found, nid).some((child) => child !== triage && !terminal(found.nodes.get(child)))) return false
  const set = units(self)
  const want = set.runStep < set.runCap ? set.runStep : set.runCap
  const short = want - left(found, nid)
  if (short > 0n && !self.kv.get<number>('bounded:' + nid)) {
    const could = reach(self, found, weighed, nid)
    if (left(found, nid) + (could < short ? could : short) < set.runMin) return false
    await pull(self, found, nid, short, weighed)
  }
  const have = left(found, nid)
  const amount = have < want ? have : want
  if (amount < set.runMin) return false
  const run = runId(nid, k)
  if (!(await commit(self, found, nid, run, amount, 'commit:' + nid + ':' + kOf(run)))) return false
  await postRun(self, found, nid, run)
  found.tasks = new Map((await self.board.tasks()).map((one) => [one.id, one]))
  const posted = found.tasks.get(run)
  if (posted) found.runs.set(nid, [...(found.runs.get(nid) ?? []), posted])
  emit(self, nid, 'funded', '$' + Memo.decimal(amount).replace(/\.?0+$/, '') + ' committed to run ' + kOf(run))
  return true
}

export async function consider(self: Swarm) {
  if (self.kv.get<number>('archivedAt')) return 0
  return budgeting(self, async () => {
    const found = await state(self)
    const weighed = weights(self)
    const depth = (nid: string) => {
      let d = 0
      for (let at = found.nodes.get(nid); at && parentOf(at) !== null; at = found.nodes.get(parentOf(at) ?? '')) d += 1
      return d
    }
    const order = [...found.nodes.keys()].sort((a, b) => depth(b) - depth(a) || (left(found, b) > left(found, a) ? 1 : -1))
    let started = 0
    for (const nid of order) if (await start(self, found, nid, weighed)) started += 1
    return started
  })
}

export async function topUp(self: Swarm, run: string, spent: bigint) {
  return budgeting(self, async () => {
    const found = await state(self)
    const nid = Flow.runNode(run)
    const task = found.tasks.get(run)
    if (terminal(task)) return null
    const set = units(self)
    const total = bucketTotal(found, run)
    if (total >= set.runCap || total - spent > set.runStep / 2n) return null
    const room = set.runCap - total
    const want = guards.step && set.runStep < room ? set.runStep : room
    if (left(found, nid) < want) await pull(self, found, nid, want - left(found, nid))
    const have = left(found, nid)
    const amount = have < want ? have : want
    if (amount < set.runMin) return null
    if (!(await commit(self, found, nid, run, amount, 'commit:' + nid + ':' + kOf(run) + ':' + total))) return null
    emit(self, nid, 'funded', '$' + Memo.decimal(amount).replace(/\.?0+$/, '') + ' more for run ' + kOf(run))
    return bucketTotal(found, run)
  })
}

export async function settleRun(self: Swarm, run: string, spent: bigint, hold = false) {
  const nid = Flow.runNode(run)
  const ran = await once(self, settleId(run), run, () =>
    budgeting(self, async () => {
      const id = swarm(self)
      const bucket = { node: nid, run }
      let rows = await Flow.rows(self.env, id)
      const held = Flow.shares(rows, bucket)
      await Flow.write(self.env, { from: bucket, id: 'settle:' + run + ':spend', kind: 'spend', parts: Flow.split(held, spent), swarm: id, to: null })
      rows = await Flow.rows(self.env, id)
      if (!hold)
        await Flow.write(self.env, {
          from: bucket,
          id: 'settle:' + run + ':settle',
          kind: 'settle',
          parts: [...Flow.shares(rows, bucket)],
          swarm: id,
          to: { node: nid, run: null },
        })
      self.kv.delete('live:' + run)
      changed(self)
      return Flow.sum(held.values())
    }),
  )
  return ran.ran
}

export async function release(self: Swarm, run: string) {
  const nid = Flow.runNode(run)
  await budgeting(self, async () => {
    const id = swarm(self)
    const bucket = { node: nid, run }
    const found = await state(self)
    const node = found.nodes.get(nid)
    const parts = [...Flow.shares(found.rows, bucket)]
    if (node && Work.terminal(node.phase))
      await Flow.write(self.env, { from: bucket, id: 'settle:' + run + ':settle', kind: 'return', parts, swarm: id, to: { node: Flow.free, run: null } })
    else await Flow.write(self.env, { from: bucket, id: 'settle:' + run + ':settle', kind: 'settle', parts, swarm: id, to: { node: nid, run: null } })
    changed(self)
  })
}

export async function settleNode(self: Swarm, nid: string) {
  const id = swarm(self)
  return once(self, settleId(nodeId(nid)), nodeId(nid), () =>
    budgeting(self, async () => {
      const found = await state(self)
      const task = found.nodes.get(nid)
      const parent = task ? parentOf(task) : null
      const bucket = { node: nid, run: null }
      const own = new Map<string, bigint>()
      const inherited = new Map<string, bigint>()
      for (const row of found.rows) {
        if (row.node !== nid || row.run !== null) continue
        const mine = row.kind === 'pledge' || row.kind === 'move' || (row.kind === 'return' && row.amount < 0n && row.peer === Flow.free)
        const theirs = row.kind === 'grant' ? row.amount > 0n : row.kind === 'return' && row.amount < 0n && row.peer !== Flow.free
        if (mine) own.set(row.contributor, (own.get(row.contributor) ?? 0n) + row.amount)
        if (theirs) inherited.set(row.contributor, (inherited.get(row.contributor) ?? 0n) + row.amount)
      }
      const toParent: Flow.Part[] = []
      for (const [contributor, held] of Flow.shares(found.rows, bucket)) {
        const a = inherited.get(contributor) ?? 0n
        const b = own.get(contributor) ?? 0n
        const up = parent === null ? 0n : a <= 0n ? 0n : b <= 0n ? held : (held * a) / (a + b)
        if (up > 0n) toParent.push([contributor, up])
      }
      if (parent !== null)
        await Flow.write(self.env, {
          from: bucket,
          id: 'return:' + nid + ':parent',
          kind: 'return',
          parts: toParent,
          swarm: id,
          to: { node: parent, run: null },
        })
      const rest = Flow.shares(await Flow.rows(self.env, id), bucket)
      await Flow.write(self.env, {
        from: bucket,
        id: 'return:' + nid + ':free',
        kind: 'return',
        parts: [...rest],
        swarm: id,
        to: { node: Flow.free, run: null },
      })
      changed(self)
    }),
  )
}

export type Halt = (self: Swarm, run: string) => Promise<void>

export async function end(self: Swarm, nid: string, ended: Tree.End, halt: Halt) {
  const found = await state(self)
  if (!Machine.node(nodeState(found, nid), { end: ended.kind, kind: 'end' }).ok) return false
  for (const child of children(found, nid))
    if (!terminal(found.nodes.get(child))) await end(self, child, { ...ended, check: null, why: 'Its parent ended: ' + ended.why }, halt)
  for (const run of found.runs.get(nid) ?? []) if (!terminal(run)) await halt(self, run.id)
  const cancelled = await self.board.cancel(nodeId(nid), JSON.stringify(ended))
  if (!cancelled.ok && cancelled.rejection.kind !== 'Terminal') throw new Error('Ending ' + nid + ' was refused: ' + cancelled.rejection.kind)
  await settleNode(self, nid)
  emit(self, nid, 'ended', ended.kind + ': ' + ended.why)
  return true
}

export async function proven(self: Swarm, nid: string, check: Tree.Check, halt: Halt) {
  const found = await state(self)
  if (!Machine.node(nodeState(found, nid), { check: check.commit, kind: 'prove' }).ok) return false
  const held = await claimNode(self, nid)
  if (!held.ok) throw new Error('Claiming ' + nid + ' to finish it was refused: ' + held.rejection.kind)
  const finished = await self.board.finish(nodeId(nid), held.claim, { done: JSON.stringify(check) })
  if (!finished.ok) {
    await self.board.release(nodeId(nid), held.claim)
    throw new Error('Finishing ' + nid + ' was refused: ' + finished.rejection.kind)
  }
  for (const child of children(found, nid))
    if (!terminal(found.nodes.get(child))) await end(self, child, { at: check.at, check: null, into: nid, kind: 'merged', why: 'Its parent was proven.' }, halt)
  for (const run of found.runs.get(nid) ?? []) if (!terminal(run)) await halt(self, run.id)
  await settleNode(self, nid)
  emit(self, nid, 'proven', 'Checked by Lean at ' + check.commit.slice(0, Limits.SharedTree.shortSha))
  return true
}

export const heldMs = Limits.Nodes.heldMs

async function claimNode(self: Swarm, nid: string) {
  const until = Date.now() + heldMs
  let held = await Work.claimed(self.board, nodeId(nid), { leaseMs: lockMs })
  for (let tries = 1; !held.ok && held.rejection.kind === 'Held' && Date.now() < until && tries < Limits.Nodes.claimTries; tries++) {
    await new Promise((resolve) => setTimeout(resolve, Limits.Nodes.claimPollMs))
    held = await Work.claimed(self.board, nodeId(nid), { leaseMs: lockMs })
  }
  return held
}

export async function heedNode(self: Swarm, nid: string, upto: number) {
  const held = await Work.claimed(self.board, nodeId(nid), { leaseMs: lockMs })
  if (!held.ok) return false
  try {
    const heeded = await self.board.heed(nodeId(nid), held.claim, upto)
    return heeded.ok
  } finally {
    await self.board.release(nodeId(nid), held.claim)
  }
}

export async function unheeded(self: Swarm, nid: string): Promise<Work.Steer[]> {
  return self.board.steers(nodeId(nid))
}

function resolveNeeds(names: readonly string[], titled: Map<string, string>, found: State) {
  return names.flatMap((name) => {
    const byTitle = titled.get(normalized(name).toLowerCase())
    if (byTitle) return [byTitle]
    const bare = name.startsWith('n:') ? name.slice(2) : name
    return found.nodes.has(bare) ? [bare] : []
  })
}

export type Folding = Machine.Fold

export const foldKey = Machine.foldKey

export async function ran(self: Swarm, run: string, result: Result, verify: (nid: string, sha: string, theorem: string, refutes: boolean) => Promise<void>) {
  const nid = Flow.runNode(run)
  const commit = result.commit
  const theorem = result.theorem
  const proof = (result.outcome === 'proved' || result.outcome === 'refuted') && !!commit && /^[0-9a-f]{40}$/.test(commit) && !!theorem
  const listed = result.outcome === 'split' ? result.children.slice(0, Limits.Nodes.childrenMost) : []
  let read: Promise<{ found: State; titled: Map<string, string> }> | undefined
  const prepared = () =>
    (read ??= (async () => {
      const found = await state(self)
      const ids = await Promise.all(result.children.map((child) => childId(nid, child.title)))
      const titled = new Map(result.children.map((child, index) => [normalized(child.title).toLowerCase(), ids[index] ?? '']))
      return { found, titled }
    })())
  return Machine.runFold(
    {
      emit: (event, text) => emit(self, nid, event, text),
      fresh: async () => {
        const { found, titled } = await prepared()
        return listed.map((child) => titled.get(normalized(child.title).toLowerCase()) ?? '').filter((id) => !found.nodes.has(id))
      },
      kv: self.kv,
      node: nid,
      post: async (index) => {
        const child = listed[index]
        if (!child) return
        const { found, titled } = await prepared()
        await post(self, {
          by: 'agent:n:' + nid,
          form: child.statement ? 'lemma' : 'approach',
          needs: resolveNeeds(child.needs, titled, found).filter((need) => need !== titled.get(normalized(child.title).toLowerCase())),
          parent: nid,
          statement: child.statement,
          title: child.title,
          words: child.spec,
        })
      },
      verify: async () => {
        if (!commit || !theorem) return null
        await verify(nid, commit, theorem, result.outcome === 'refuted')
        return 'Checking ' + commit.slice(0, Limits.SharedTree.shortSha) + ' in Lean'
      },
    },
    run,
    { children: listed.length, outcome: result.outcome, proof, summary: result.summary },
  )
}

export async function reconcile(self: Swarm, spentOf: (run: string) => Promise<bigint | null>) {
  const found = await state(self)
  for (const [run, amount] of found.ledger.runs) {
    const task = found.tasks.get(run)
    const nid = Flow.runNode(run)
    if (!task && amount > 0n && !terminal(found.nodes.get(nid))) await postRun(self, found, nid, run)
    if (task && terminal(task) && amount > 0n) {
      const spent = await spentOf(run)
      if (spent !== null) await settleRun(self, run, spent)
    }
  }
  const orphans = [...found.runs.values()]
    .flat()
    .filter((task) => guards.orphan && !terminal(task) && !found.ledger.runs.has(task.id) && task.labels['node'] !== undefined)
  await Promise.all(orphans.map((task) => self.board.cancel(task.id, 'orphan')))
  for (const [nid, task] of found.nodes) if (terminal(task) && left(found, nid) > 0n) await settleNode(self, nid)
}

function whoOf(by: string, names: Map<string, string>): Tree.Who {
  if (/^0x[0-9a-f]{40}$/.test(by)) return { address: by as `0x${string}`, agent: null, handle: names.get(by) ?? Mention.short(by as `0x${string}`) }
  if (by.startsWith('agent:')) return { address: null, agent: by, handle: 'agent' }
  return { address: null, agent: by || null, handle: by || 'swarm' }
}

function json<T>(text: string | undefined): T | null {
  if (!text) return null
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

function ending(task: Work.Task): Tree.End | null {
  if (task.phase !== 'failed' && task.phase !== 'cancelled') return null
  const text = task.outcome && 'failed' in task.outcome ? task.outcome.failed : task.reason
  return json<Tree.End>(text) ?? { at: 0, check: null, into: null, kind: 'exhausted', why: text ?? '' }
}

function ranOf(runs: readonly Work.Task[]): Tree.Ran | null {
  const task = runs.filter((run) => run.phase === 'done' || run.phase === 'failed').sort((a, b) => kOf(b.id) - kOf(a.id))[0]
  if (!task) return null
  if (task.phase === 'failed')
    return { k: kOf(task.id), outcome: 'failed', summary: (task.outcome && 'failed' in task.outcome ? task.outcome.failed : task.reason) ?? '' }
  const done = json<{ outcome?: Tree.Ran['outcome']; summary?: string }>(task.outcome && 'done' in task.outcome ? task.outcome.done : undefined)
  return done?.outcome ? { k: kOf(task.id), outcome: done.outcome, summary: done.summary ?? '' } : null
}

export type View = { nodes: Map<string, Tree.Node>; seq: number; state: State }

export async function view(self: Swarm): Promise<View> {
  const version = self.treeVersion
  const kept = self.treeView
  if (kept && kept.version === version) return busy(self, kept.value)
  const found = await state(self)
  const value = fold(self, found, await handles(self, found))
  if (self.treeVersion === version) self.treeView = { value, version }
  return busy(self, value)
}

function busy(self: Swarm, value: View): View {
  if (!self.treeDoing.size) return value
  const nodes = new Map(value.nodes)
  for (const [nid, node] of value.nodes) {
    const doing = node.run && !node.run.checking ? self.treeDoing.get(node.run.task) : undefined
    if (node.run && doing) nodes.set(nid, { ...node, run: { ...node.run, doing } })
  }
  return { ...value, nodes }
}

async function handles(self: Swarm, found: State) {
  const addresses = new Set<`0x${string}`>()
  for (const task of found.nodes.values()) if (/^0x[0-9a-f]{40}$/.test(task.labels['by'] ?? '')) addresses.add(task.labels['by'] as `0x${string}`)
  for (const funders of found.ledger.funders.values()) for (const address of funders.keys()) addresses.add(address as `0x${string}`)
  return Store.handles(self.env, [...addresses])
}

const zero = (): Record<Tree.Status, number> => ({ 'dead end': 0, funded: 0, 'in flight': 0, proposed: 0, proven: 0 })

function fold(self: Swarm, found: State, names: Map<string, string>): View {
  const times = new Map(
    self.ctx.storage.sql
      .exec<{ first: number; last: number; node: string }>('SELECT node, MIN(at) AS first, MAX(at) AS last FROM tree_deltas GROUP BY node')
      .toArray()
      .map((row) => [row.node, { first: Number(row.first), last: Number(row.last) }]),
  )
  const lasts = new Map(
    self.ctx.storage.sql
      .exec<{ at: number; event: Tree.Last['event']; node: string; text: string }>(
        `SELECT node, event, text, at FROM tree_deltas WHERE seq IN (SELECT MAX(seq) FROM tree_deltas WHERE event IN (${Tree.worked.map(() => '?').join(', ')}) GROUP BY node)`,
        ...Tree.worked,
      )
      .toArray()
      .map((row) => [row.node, { at: Number(row.at), event: row.event, text: row.text }]),
  )
  const kids = new Map<string, string[]>()
  for (const [nid, task] of found.nodes) {
    const parent = parentOf(task)
    if (parent !== null) kids.set(parent, [...(kids.get(parent) ?? []), nid])
  }
  const nodes = new Map<string, Tree.Node>()
  const build = (nid: string, depth: number): Tree.Node => {
    Assert.bounded(depth, Limits.Nodes.depthMost, 'A node tree depth')
    const task = found.nodes.get(nid)
    Assert.assert(task !== undefined, 'A node in the tree has its task.', nid)
    const runs = found.runs.get(nid) ?? []
    const verifies = found.verifies.get(nid) ?? []
    const status = Tree.status({ node: task, runs, verifies })
    const open = runs.find((run) => !terminal(run))
    const liveOf = open ? self.kv.get<Live>('live:' + open.id) : undefined
    const live = liveOf ? Memo.units(liveOf.spent) : 0n
    const bucket = open ? bucketTotal(found, open.id) : 0n
    const checking = verifies.some((one) => !terminal(one))
    const last = open ?? (checking ? runs.at(-1) : undefined)
    const spawned = last ? self.kv.get<Spawned>('run:' + last.id) : undefined
    const run: Tree.Run | null = last
      ? {
          agent: spawned?.sub ?? null,
          attempt: last.attempts,
          budget: Flow.usd(bucket),
          checking,
          doing: null,
          k: kOf(last.id),
          model: spawned?.pick?.model ?? null,
          since: spawned?.at ?? 0,
          spent: Flow.usd(live),
          task: last.id,
          until: last.untilMs ?? 0,
        }
      : null
    const parsed = parse(task.spec)
    const childIds = (kids.get(nid) ?? []).sort()
    const built = childIds.map((child) => build(child, depth + 1))
    const counts = zero()
    counts[status] += 1
    let subSpent = (found.ledger.spent.get(nid) ?? 0n) + live
    let subLeft = left(found, nid)
    let subPledged = found.ledger.pledged.get(nid) ?? 0n
    for (const child of built) {
      for (const key of Object.keys(counts) as Tree.Status[]) counts[key] += child.counts[key]
      subSpent += Memo.units(child.money.subtree.spent)
      subLeft += Memo.units(child.money.subtree.left)
      subPledged += Memo.units(child.money.subtree.pledged)
    }
    const funders = [...(found.ledger.funders.get(nid) ?? new Map()).entries()]
      .sort((a, b) => (b[1].amount > a[1].amount ? 1 : b[1].amount < a[1].amount ? -1 : 0))
      .map(([address, held]) => ({ amount: Flow.usd(held.amount), since: held.since, who: whoOf(address, names) }))
    const committed = bucket - live
    const node: Tree.Node = {
      by: whoOf(task.labels['by'] ?? '', names),
      children: childIds,
      counts,
      createdAt: times.get(nid)?.first ?? 0,
      end: ending(task),
      form: (task.labels['form'] ?? 'idea') as Tree.Form,
      funders,
      id: nid,
      last: lasts.get(nid) ?? null,
      ran: ranOf(runs),
      money: {
        committed: Flow.usd(committed > 0n ? committed : 0n),
        granted: Flow.usd(found.ledger.granted.get(nid) ?? 0n),
        inherited: Flow.usd(found.ledger.inherited.get(nid) ?? 0n),
        left: Flow.usd(left(found, nid)),
        pledged: Flow.usd(found.ledger.pledged.get(nid) ?? 0n),
        spent: Flow.usd((found.ledger.spent.get(nid) ?? 0n) + live),
        subtree: { left: Flow.usd(subLeft), pledged: Flow.usd(subPledged), spent: Flow.usd(subSpent) },
      },
      needs: needs(task),
      parent: parentOf(task),
      paused: paused(self, nid),
      review: task.labels['by'] === 'seed' && parsed.statement !== null && !self.kv.get('seedReviewed') && !self.kv.get('reviewed:' + nid),
      proof: task.phase === 'done' && task.outcome && 'done' in task.outcome ? json<Tree.Check>(task.outcome.done) : null,
      riders: funders.length,
      run,
      spec: task.spec,
      statement: parsed.statement,
      status,
      title: parsed.title,
      updatedAt: times.get(nid)?.last ?? 0,
    }
    Assert.assert((status === 'proven') === (task.phase === 'done') && (node.proof === null || status === 'proven'), 'Only a proven node holds a proof.', {
      nid,
      status,
    })
    Assert.assert((status === 'dead end') === (node.end !== null), 'A node is a dead end exactly when it has ended.', { nid, status })
    nodes.set(nid, node)
    return node
  }
  for (const [nid, task] of found.nodes) if (parentOf(task) === null || !found.nodes.has(parentOf(task) ?? '')) build(nid, 0)
  for (const node of nodes.values()) node.funders = node.funders.slice(0, Limits.Nodes.fundersShown)
  return { nodes, seq: seq(self), state: found }
}

export function allFunders(found: State, nid: string, names: Map<string, string>) {
  return [...(found.ledger.funders.get(nid) ?? new Map()).entries()]
    .sort((a, b) => (b[1].amount > a[1].amount ? 1 : -1))
    .map(([address, held]) => ({ amount: Flow.usd(held.amount), since: held.since, who: whoOf(address, names) }))
}

export { whoOf as who, handles as names }
