import * as Feed from './Feed.ts'
import * as Drive from './Drive.ts'
import * as Machine from './machines/Drive.ts'
import type * as Board from '../shared/Drive.ts'
import * as Shared from '../shared/Drive.ts'
import type { Hand, Note } from '../shared/Api.ts'
import { redact } from '../shared/Trail.ts'
import * as Answer from '../shared/Answer.ts'
import * as Assert from '../shared/Assert.ts'
import * as Memo from '../shared/Memo.ts'
import * as Mention from '../shared/Mention.ts'
import * as Setup from '../shared/Setup.ts'
import * as Site from '../shared/Site.ts'
import * as Status from '../shared/Status.ts'
import { sponsorless } from '../shared/Status.ts'
import * as Runtime from './Runtime.ts'
import * as Hands from './Hands.ts'
import * as Persona from './Persona.ts'
import * as Phase from './Phase.ts'
import * as Search from './Search.ts'
import * as Store from './Store.ts'
import * as Words from './Words.ts'
import * as Relay from './Relay.ts'
import * as Clock from './Clock.ts'
import * as Money from './Money.ts'
import * as Follow from './Follow.ts'
import * as Nanoversion from './Nanoversion.ts'
import * as Repo from './Repo.ts'
import * as Branching from './Branching.ts'
import * as Chat from './Chat.ts'
import * as Work from './Work.ts'
import * as Run from './machines/Run.ts'
import * as Leader from './machines/Lead.ts'
import * as Provider from './Provider.ts'
import * as Handoff from './Handoff.ts'
import * as Session from './machines/Session.ts'
import type { Lead, Swarm, Turning } from './Swarm.ts'
import * as Limits from '../shared/Limits.ts'
import * as Pool from './Pool.ts'

const repoCost = Limits.Turns.repoCost

export function repoed(repo: { name: string; state: 'none' | 'ready' }, left: bigint, base = Site.nanoversion) {
  const root = base.replace(/\/+$/, '')
  const api = `${root}/api/r/${repo.name}`
  const view = `${root}/${repo.name}`
  if (repo.state === 'ready')
    return `The swarm's repository is ${repo.name} on nanoversion (${view}). Commit and land with POST ${api}/write, merge branches with POST ${api}/merge, create or move refs with POST ${api}/ref/<branch>, and read refs/log/raw under ${api}. Do not call git_create.`
  if (left < repoCost) return ''
  return `Before anything else, seed the swarm's public nanoversion repository ${repo.name} (${view}) with a first commit to main via POST ${api}/write (JSON body: { "ref": "main", "author": "swarm", "message": "...", "files": [{ "path": "README.md", "text": "..." }] }; public, free, no auth needed). Do not call git_create. Keep the swarm's work in this repository: main is the best version so far, every branch of work is a branch ref (POST ${api}/write with { "ref": "<branch>", "base": "main", ... }), and a branch that beats main is merged into main (POST ${api}/merge with { "ours": "main", "theirs": "<branch>", "message": "merge <branch>: ...", "land": "main" }).`
}

function brief(row: Store.Row, notes: Note[], repo: string, room: string) {
  const setup = Store.setup(row)
  return [row.title, row.goal, setup ? Setup.told(setup) : '', repo, room, ...notes.map(weighed)].filter(Boolean).join('\n\n')
}

function next(notes: Note[], repo: string, room: string) {
  return ['Keep going. Never stop to wait for backers: pick the next most useful step toward the goal.', repo, room, ...notes.map(weighed)]
    .filter(Boolean)
    .join('\n\n')
}

export function roomed(origin: string, swarm: string) {
  return `Your room, where backers talk and answer your Wishlist, is ${origin.replace(/\/+$/, '')}/v1/swarms/${swarm}/chat (public, free to read).`
}

export { sponsorless }

function aiRefused(message: string | null) {
  return !!message && (/\b(Messages|Responses|Chat Completions|Chat)\b[^:]*\bHTTP 40[13]\b/.test(message) || / attached any more\b/.test(message))
}

async function unhost(self: Swarm, row: Store.Row, detail: string | null) {
  const handle = row.ai_name ? '@' + row.ai_name : row.ai ? Mention.short(row.ai) : 'The rider'
  await Store.host(self.env, row.id, null)
  await self.hosted(row.id)
  self.log(
    'error',
    `${handle}'s own AI can no longer run the agent, so the swarm runs on its riders' money again. Attach a working key or plan under Use your own AI and turn it back on.`,
    detail === null ? null : redact(detail),
  )
  return { ...row, ai: null, ai_name: null }
}

const billingError =
  /\bHTTP 402\b|\b402 Payment Required\b|billing_error|payment_required|insufficient_funds|positive credit balance|cannot verify the active session|insufficient (?:credit|credits|balance|funds)|credit balance is too low|not enough credit|maxDeposit|exceeds local max.?deposit/i

const upstreamError = /\bHTTP 50[234]\b|upstream_failed|service unavailable|bad gateway|gateway timeout|failed upstream/i

export type FailureKind = 'billing' | 'crash' | 'other' | 'plan_limit' | 'provider'

export function broke(message: string | null) {
  if (!message) return false
  if (message.includes("This app's credit has $") || message.includes(' was not paid: ') || message.includes('cannot pay the network fee')) return true
  return guards.classify && billingError.test(message)
}

export function classify(message: string | null, errors: readonly string[] = []): FailureKind {
  const all = [message, ...errors].filter((one): one is string => typeof one === 'string' && one.length > 0)
  if (guards.classify) {
    if (all.some((one) => broke(one))) return 'billing'
    if (all.some((one) => Machine.limited(one))) return 'plan_limit'
    if (all.some((one) => upstreamError.test(one))) return 'provider'
  }
  if (crashed(message)) return 'crash'
  return 'other'
}

function billingNote(kind: FailureKind, source: string | null) {
  if (!source || sponsorless(source)) return undefined
  if (kind === 'billing') {
    if (/positive credit balance|insufficient_funds|insufficient (?:credit|credits|balance|funds)|credit balance is too low/i.test(source))
      return 'Paused: inference payment failed with HTTP 402 (insufficient credit balance). Top up the inference wallet to resume; it retries automatically.'
    if (/cannot verify the active session/i.test(source)) return 'Paused: inference payment session verification failed (HTTP 402). It retries automatically.'
    return undefined
  }
  if (kind === 'plan_limit') return 'Paused: the AI provider hit a spend or rate limit (HTTP 429). It retries automatically once the limit window resets.'
  if (kind === 'provider') return 'Paused: the inference provider returned an upstream error. It retries automatically.'
  return undefined
}

function grown(told: bigint | null | undefined, weight: bigint) {
  if (told === undefined) return true
  if (told === null) return false
  return weight >= told + (told / Limits.Turns.reweighDivisor > Limits.Turns.reweighLeast ? told / Limits.Turns.reweighDivisor : Limits.Turns.reweighLeast)
}

export function weighed(note: Note) {
  const backers = note.backers === 1 ? '1 backer' : `${note.backers} backers`
  return `[${Words.dollars(Memo.units(note.weight))} behind this, from ${backers}] ${Mention.claimed(note.note)}`
}

export const leaseMs = Limits.Turns.leaseMs

const sendingMs = Limits.Turns.sendingMs

export const retry: Work.Retry = { ...Limits.Turns.retry }

export const paying: Work.Retry = { backoffMs: Phase.rereadMs, maxAttempts: Limits.Turns.retry.maxAttempts }

export const guards = {
  autoResume: true,
  classify: true,
  flightNotStalled: true,
  fresh: true,
  gone: true,
  ignoreBillingStuck: true,
  known: true,
  limitWhenResting: true,
  ordered: true,
  rotateStalled: true,
  since: true,
  switch: true,
}

export const sponsorWaitMs = Limits.Turns.sponsorWaitMs

export function wakeIn(attempts: number, sponsor: boolean) {
  const backoff = Work.delay(paying, attempts)
  return sponsor ? Math.min(backoff, sponsorWaitMs) : backoff
}

export const noteboard = 'notes'

const quickMs = Limits.Turns.quickMs

const settleMs = Limits.Turns.settleMs

const calmMs = Limits.Turns.calmMs

const heldMs = Limits.Turns.heldMs

export function holding(env: Cloudflare.Env, swarm: string) {
  const list = (env as unknown as { SWARMS_HELD?: string }).SWARMS_HELD ?? ''
  return list
    .split(',')
    .map((id) => id.trim())
    .includes(swarm)
}

export async function step(self: Swarm) {
  const id = self.kv.get<string>('id')
  const row = id ? await self.found(id) : null
  if (!row) return null

  if (await self.project(row)) self.beacon(row)
  const run = self.run()
  if (holding(self.env, row.id)) {
    if (run.state === 'working') {
      const agent = self.agent()
      if (agent && run.turn) await Runtime.cancel(self.env, row.id, agent.id, run.turn).catch(() => undefined)
      return Follow.follow(self, row, await adopted(self, run))
    }
    if (run.state !== 'paused') await hold(self, row, { why: 'idle' }, Run.rev(run))
    return Date.now() + heldMs
  }
  if (run.state === 'paused') {
    const settling = await settle(self, row, run)
    if (self.run().state === 'paused') return settling
  }
  if (run.state === 'working') return Run.kind(run) === 'ending' ? ended(self, row, run.n) : Follow.follow(self, row, await adopted(self, run))
  return advance(self, row)
}

async function posted(self: Swarm, n: number) {
  const live = (await self.board.tasks()).find((found) => found.labels['kind'] === 'turn' && !Work.terminal(found.phase))
  if (live) return live.id
  for (let k = 0; k < Limits.Turns.tasksPerTurn; k++) {
    const id = k ? `turn:${n}.${k}` : `turn:${n}`
    const found = await self.board.task(id)
    if (guards.fresh && found && Work.terminal(found.phase)) continue
    if (!found) await Work.ensure(self.board, { id, labels: { kind: 'turn' }, spec: `turn ${n}`, terms: { retry } })
    return id
  }
  throw new Error('Turn ' + n + ' already ended ' + Limits.Turns.tasksPerTurn + ' tasks, so it posts no more.')
}

async function adopted(self: Swarm, run: Turning): Promise<Turning> {
  if (run.task && run.claim) return run
  const task = await posted(self, run.n)
  const claimed = await self.board.claim(task, { leaseMs })
  if (!claimed.ok) return run
  leased(self, task, claimed.untilMs)
  const next = { ...run, claim: claimed.claim, task }
  self.set(next, Run.rev(run))
  return next
}

type Taken = { claim: string; task: string } | { untilMs: number }

async function take(self: Swarm, run: Phase.Run): Promise<Taken> {
  const board = self.board
  const now = Date.now()
  const task = await posted(self, self.turned() + 1)
  const found = await board.task(task)
  if (found?.phase === 'claimed' && found.claim) {
    const ours = found.claim === Phase.sent(run)?.id
    if (ours && (await board.renew(task, found.claim, sendingMs)).ok) return { claim: found.claim, task }
    if (!ours) await board.release(task, found.claim, 'its holder restarted')
  }
  const claimed = await Work.claimed(board, task, { leaseMs: sendingMs })
  if (claimed.ok) return { claim: claimed.claim, task }
  if (claimed.rejection.kind === 'Terminal' || claimed.rejection.kind === 'UnknownTask') {
    const next = await posted(self, self.turned() + 1)
    const again = await Work.claimed(board, next, { leaseMs: sendingMs })
    if (again.ok) return { claim: again.claim, task: next }
  }
  const rejection = claimed.rejection
  return { untilMs: rejection.untilMs ?? (await board.task(task))?.dueAtMs ?? now + Clock.retryMs }
}

async function attempted(self: Swarm, task: string, claim: string, outcome: Work.Outcome, blamed = true) {
  const verdict = await self.board.finish(task, claim, outcome)
  const left = await self.board.task(task)
  if (verdict.ok && blamed && left?.phase === 'failed') exhausted(self, left.attempts, 'failed' in outcome ? outcome.failed : '')
  return { attempts: left?.attempts ?? 1, due: left?.phase === 'open' ? (left.dueAtMs ?? Date.now()) : undefined, finished: verdict.ok }
}

function exhausted(self: Swarm, attempts: number, detail: string) {
  rotate(self, `The agent's turn failed ${attempts} tries in a row.`, detail)
}

export async function lease(self: Swarm, run: Turning) {
  return run.task ? (await self.board.task(run.task))?.untilMs : undefined
}

function leased(self: Swarm, task: string, untilMs: number) {
  self.kv.put('lease', { task, untilMs })
}

export function progress(self: Swarm, run: Turning) {
  const lease = self.kv.get<{ task: string; untilMs: number }>('lease')
  const until = lease && lease.task === run.task ? lease.untilMs : undefined
  const activeFlight = guards.flightNotStalled && (self.flights?.size ?? 0) > 0
  return {
    progressed: Math.max(until === undefined ? 0 : until - leaseMs, run.started),
    stalled: !activeFlight && until !== undefined && until - Date.now() <= leaseMs / Limits.Turns.stallDivisor,
  }
}

export const failsToStick = Limits.Turns.failsToStick

export function stuck(self: Swarm) {
  const run = self.run()
  if (run.state === 'new' || run.state === 'paused') return false
  if (run.state === 'working') {
    if (guards.flightNotStalled && (self.flights?.size ?? 0) > 0) return false
    if (progress(self, run).stalled) return true
    if ((self.kv.get<number>('advanced') ?? 0) >= run.started) return false
  }
  const since = self.kv.get<number>('renewedAt') ?? 0
  const ended = self.ctx.storage.sql
    .exec<{ message: string | null; spent: string; status: string }>(
      'SELECT status, spent, message FROM turns WHERE started_at >= ? AND ended_at IS NOT NULL ORDER BY n DESC LIMIT ?',
      since,
      failsToStick,
    )
    .toArray()
  return (
    ended.length === failsToStick &&
    ended.every((turn) => {
      if (turn.status === 'completed' || BigInt(turn.spent) !== 0n) return false
      if (!guards.ignoreBillingStuck) return true
      const kind = classify(turn.message)
      return kind !== 'billing' && kind !== 'plan_limit' && kind !== 'provider'
    })
  )
}

export async function progressed(self: Swarm) {
  const run = self.run()
  const at = self.kv.get<number>('advanced') ?? 0
  if (run.state !== 'working' || !run.task || !run.claim || at <= progress(self, run).progressed) return
  const until = Work.until(await self.board.renew(run.task, run.claim, leaseMs))
  if (until !== undefined) leased(self, run.task, until)
}

export function heard(self: Swarm, run: Turning): Phase.Told[] {
  const found = self.kv.get<{ told: Phase.Told[]; turn: string }>('heard')
  return found?.turn === run.turn ? found.told : []
}

export function hear(self: Swarm, run: Turning, told: Phase.Told) {
  self.kv.put('heard', { told: [...heard(self, run), told], turn: run.turn })
}

export function said(steer: Work.Steer): Phase.Told {
  try {
    const parsed = JSON.parse(steer.body) as { note?: unknown; weight?: unknown }
    if (parsed && typeof parsed === 'object' && typeof parsed.note === 'string' && typeof parsed.weight === 'string') return [parsed.note, parsed.weight]
  } catch {
    undefined
  }
  return [steer.body, '0']
}

export async function pending(self: Swarm) {
  return new Set((await self.board.steers(noteboard)).map((steer) => said(steer)[0]))
}

export async function steer(self: Swarm, told: readonly Phase.Told[]) {
  await Work.ensure(self.board, { id: noteboard, labels: Work.instance, spec: "backers' notes" })
  for (const [note, weight] of told) await self.board.steer(noteboard, JSON.stringify({ note, weight }), { key: `${note}:${weight}` })
}

export async function heed(self: Swarm, told: readonly Phase.Told[]) {
  if (!told.length) return
  await steer(self, told)
  const board = self.board
  const wanted = new Set(told.map(([note, weight]) => `${note}:${weight}`))
  const upto = (await board.steers(noteboard)).filter((found) => wanted.has(said(found).join(':'))).at(-1)
  const held = upto && (await Work.acquire(board, noteboard, Clock.minuteMs))
  if (upto && held?.ok) {
    await board.heed(noteboard, held.claim, upto.seq)
    await board.release(noteboard, held.claim)
  }
  const at = Date.now()
  for (const [note, weight] of told) {
    self.ctx.storage.sql.exec('INSERT OR REPLACE INTO steered (note, at, weight) VALUES (?, ?, ?)', note, at, weight)
    self.kv.delete('collapse:' + note)
  }
}

export async function remodel(self: Swarm, row: Store.Row): Promise<Store.Row | { detail: string; error: string }> {
  const setup = Store.setup(row)
  if (!setup || ![setup.model, ...(setup.subagents?.models ?? [])].some(Setup.direct)) return row
  const prices = await Runtime.prices(self.env)
  if (!prices) return row
  const next = Setup.moved(setup, prices)
  if (!next) return row
  const priced = Setup.priced(next, prices)
  if (typeof priced === 'string') return { detail: priced, error: 'The swarm could not be moved to Boundless models.' }
  await Store.update(self.env, row.id, { setup: JSON.stringify(priced) })
  const moved = { ...row, setup: JSON.stringify(priced) }
  self.remember(moved)
  const known = Leader.read(self.kv)
  if (known) Leader.retire(self.kv, known.id)
  self.kv.delete('instructions')
  self.log(
    'status',
    `Moved the swarm onto Boundless: it runs on ${Setup.name(priced.model)} now. It starts a new agent, which keeps the repository, the results and the notes.`,
    `${setup.model} -> ${priced.model}`,
  )
  self.changed('detail')
  return moved
}

function held(self: Swarm, run: Phase.Run, taken: Taken) {
  if (!('untilMs' in taken)) return undefined
  if (run.state === 'starting') self.set({ since: run.since, state: 'waiting', until: taken.untilMs }, Run.rev(run))
  return taken.untilMs
}

async function stumble(self: Swarm, row: Store.Row, run: Phase.Run, error: string, detail: string) {
  const taken = await take(self, run)
  return held(self, run, taken) ?? ('claim' in taken ? fail(self, row, taken.task, taken.claim, error, detail) : null)
}

export async function advance(self: Swarm, found: Store.Row) {
  const run = self.run()
  if (run.state !== 'starting' && !Shared.hosts(Drive.crew(self))) return null
  const sessions = Session.kv(self.kv)
  const session = Session.read(sessions)
  if (session.kind === 'Spent' && !Session.guards.neverPause && !session.paused) {
    await halting(self, found, run, spent(Session.readyAt(session)))
    const held = Session.read(sessions)
    Session.write(sessions, Session.step(held, { type: 'paused' }), Session.rev(held))
    return null
  }
  if (session.kind === 'Spent') Session.write(sessions, Session.step(session, { type: 'resumed' }), Session.rev(session))
  const remodeled = await remodel(self, found)
  if ('error' in remodeled) return stumble(self, found, run, remodeled.error, remodeled.detail)
  const row = remodeled
  const worked = self.turned()
  const money = await Money.refresh(self, row, { credit: true, hands: Follow.handsDue(self, Date.now()) })
  const choice = await choose(self, money.row, money.left)
  const planned = 'source' in choice && choice.source === 'plan'
  if ('halt' in choice) return halting(self, money.row, run, choice.halt)
  const connected = (money.listed ?? self.kv.get<{ connected?: boolean }[]>('hands') ?? []).some((hand) => hand.connected)
  if (run.state !== 'starting' && !planned && !connected && money.left < Store.reserveOf(money.row)) {
    if (!money.known)
      return stumble(
        self,
        money.row,
        run,
        'The gateway did not say how much money the swarm has.',
        'Reading its credit and backings failed, so the last figures were not taken as the answer.',
      )
    await hold(
      self,
      money.row,
      worked || money.row.contributors
        ? {
            balance: String(money.row.balance),
            left: String(money.left),
            needs: String(Store.reserveOf(money.row)),
            remaining: String(BigInt(money.row.balance) - BigInt(money.row.spent)),
            wake: null,
            why: 'money',
          }
        : { why: 'unfunded' },
      Run.rev(run),
    )
    return null
  }
  const n = run.state === 'starting' ? run.n : worked + 1
  const ordered = Drive.order(self, { choice, n, now: Date.now() })
  if ('halt' in ordered) return halting(self, money.row, run, ordered.halt)
  const taken = await take(self, run)
  const later = held(self, run, taken)
  if (later !== undefined || !('claim' in taken)) return later ?? null
  const { claim, task } = taken
  const repo = await Repo.located(self, row)

  const agent = await lead(self, row)
  if ('error' in agent) return fail(self, money.row, task, claim, agent.error, agent.detail)
  const seeding = Session.read(sessions)
  const handing = seeding.kind === 'Seeding' && seeding.agent === agent.id && !agent.briefed
  const handoff = handing ? await Handoff.brief(self, money.row, seeding.from, repo) : ''

  const since = Phase.since(run)
  const notes = await self.notes(money.row)
  const seen = self.kv.get<string>('seen')
  const base =
    repo.state !== 'ready' ? null : seen && !Follow.cued(self, 'git', self.kv.get<number>('seenAt') ?? 0) ? seen : await Repo.head(self, row.id, repo.name)
  if (base) Repo.saw(self, base)
  else self.kv.delete('seen')
  const weights = self.told()
  const waiting = await pending(self)
  const included = agent.briefed ? notes.filter((note) => waiting.has(note.id) || grown(weights.get(note.id), Memo.units(note.weight))) : notes
  const repoLine = repoed(repo, money.left, Nanoversion.origin(self.env))
  const room = roomed(Site.home(self.env), row.id)
  const told = agent.briefed
    ? next(self.tell(included), repo.state === 'ready' ? '' : repoLine, Persona.frozen(self.kv, Store.setup(row)).includes(Persona.roomless) ? room : '')
    : brief(money.row, self.tell(notes), repoLine, room)
  const at = Date.now()
  const readyLenders = Pool.lenders(self.kv).filter((one) => Pool.resting(self.kv, one.rider, at) === null).length
  const connectedCount = (money.listed ?? self.kv.get<{ connected?: boolean }[]>('hands') ?? []).filter((hand) => hand.connected).length
  const peerCount = Drive.activePeers(self, at)
  const hasCredit = money.left >= Store.reserveOf(money.row)
  const parallelParts = [
    ...(readyLenders > 0 ? [readyLenders + ' lent ' + (readyLenders === 1 ? 'subscription' : 'subscriptions')] : []),
    ...(hasCredit ? ['funded swarm credit'] : []),
    ...(connectedCount > 0 ? [connectedCount + ' connected ' + (connectedCount === 1 ? 'machine' : 'machines')] : []),
    ...(peerCount > 0 ? [peerCount + ' connected ' + (peerCount === 1 ? 'agent' : 'agents')] : []),
  ]
  const parallelCue =
    parallelParts.length > 1 || readyLenders > 1 || connectedCount > 1
      ? 'Parallel resources live right now: ' +
        parallelParts.join(', ') +
        '. Fan out independent subtasks concurrently via parallel spawn_agent calls so all contributed subscriptions, credit and machines run at full parallel throughput; model calls are automatically load-balanced and billed fairly across every contributor.'
      : ''
  const text = [told, handoff, ordered.text, parallelCue].filter(Boolean).join('\n\n')
  const tried = Phase.sent(run)
  const again = tried?.id === claim ? tried : undefined
  const start: Extract<Phase.Run, { state: 'starting' }> =
    run.state === 'starting' && run.id === claim
      ? run
      : {
          ...(Phase.again(run) ? { again: true } : {}),
          balance: String(money.row.balance),
          id: claim,
          n,
          prompt: again?.prompt ?? text,
          since,
          state: 'starting',
          told: again?.told ?? included.map((note) => [note.id, String(Memo.units(note.weight))]),
        }
  const prompt = start.prompt ?? text
  const begun = await self.move(money.row, start, Run.rev(run))
  const lender = choice.source === 'plan' && choice.rider ? { plan: choice.plan, rider: choice.rider } : undefined
  const rider = lender?.rider
  const credentials = rider
    ? Runtime.subject(rider)
    : money.row.ai
      ? Runtime.subject(money.row.ai)
      : planned && money.row.creator
        ? Runtime.subject(money.row.creator)
        : undefined
  const sent = await Runtime.prompt(self.env, row.id, agent.id, { ...(credentials ? { credentials } : {}), id: claim, prompt, steer: false })
  if (rider && sent.ok) Pool.used(self.kv, rider)
  const turned = lender && !sent.ok ? Drive.refusal({ detail: sent.detail, now: Date.now(), plan: lender.plan, status: sent.status }) : null
  if (lender && rider && turned) {
    Pool.rest(self.kv, rider, turned.why === 'limited' ? turned.until : Date.now() + Limits.Drive.revokedReadMs)
    const next = await Pool.pick(self.kv, self.env, money.row, Store.setup(money.row)?.harness ?? 'claude', Date.now())
    if (next && 'rider' in next) {
      self.log('status', Pool.rested(rider, turned), redact(sent.ok ? '' : sent.detail))
      await self.move(money.row, { sent: { id: claim, prompt, told: start.told }, since, state: 'waiting', until: Date.now() }, Run.rev(begun))
      return Date.now()
    }
    if (Machine.credited(lender.plan) && money.left >= Store.reserveOf(money.row)) {
      self.log('status', "All lent subscriptions are resting; continuing on the swarm's balance.", redact(sent.ok ? '' : sent.detail))
      Drive.unhalt(self, true)
      await self.move(money.row, { sent: { id: claim, prompt, told: start.told }, since, state: 'waiting', until: Date.now() }, Run.rev(begun))
      return Date.now()
    }
  }
  const stopped = !sent.ok && planned ? Drive.refused(self, { detail: sent.detail, now: Date.now(), status: sent.status }) : null
  if (stopped) {
    const parked = await self.move(money.row, { sent: { id: claim, prompt, told: start.told }, since, state: 'waiting', until: Date.now() }, Run.rev(begun))
    await hold(self, money.row, { drive: stopped, why: 'idle' }, Run.rev(parked))
    return null
  }
  if (!sent.ok && rider && sent.status === Limits.Http.invalid) {
    Pool.lend(self.kv, rider, false, Date.now())
    self.log('error', Pool.dropped(rider), redact(sent.detail))
    await self.move(money.row, { sent: { id: claim, prompt, told: start.told }, since, state: 'waiting', until: Date.now() }, Run.rev(begun))
    return Date.now()
  }
  if (!sent.ok && money.row.ai && sent.status === Limits.Http.invalid) {
    await unhost(self, money.row, sent.detail)
    await self.move(money.row, { sent: { id: claim, prompt, told: start.told }, since, state: 'waiting', until: Date.now() }, Run.rev(begun))
    return Date.now()
  }
  if (!sent.ok && sent.status !== Limits.Http.conflict) {
    if (sent.status === Limits.Http.missing) Leader.retire(self.kv, agent.id)
    if (sent.status < Limits.Http.failed) return fail(self, money.row, task, claim, 'The gateway did not take the next message for the agent.', sent.detail)
    failed(self, 'The gateway did not take the next message for the agent.', sent.detail)
    const until = Date.now() + Clock.retryMs
    const parked = await self.move(money.row, { sent: { id: claim, prompt, told: start.told }, since, state: 'waiting', until }, Run.rev(begun))
    const stall = Provider.stalled(self.kv.get<Provider.Stalled>('gateway'), sent.detail)
    if (!Provider.halted(stall)) {
      self.kv.put('gateway', stall)
      return until
    }
    const tries = stall.tries + 1
    self.kv.put('gateway', { ...stall, count: 0, tries })
    await hold(
      self,
      money.row,
      {
        gateway: { message: stall.message, tries },
        left: String(money.left),
        wake: Date.now() + Provider.later(tries),
        why: 'money',
      },
      Run.rev(parked),
    )
    return null
  }
  self.kv.delete('gateway')

  const now = Date.now()
  const turn = sent.ok ? sent.value.request_id : claim
  const until = Work.until(await self.board.renew(task, claim, leaseMs))
  if (until !== undefined) leased(self, task, until)
  await Money.cap(self, row, money.left / Hands.share, money.listed)
  await heed(self, start.told)
  Leader.patch(self.kv, agent.id, { briefed: true })
  const seeded = Session.read(sessions)
  if (seeded.kind === 'Seeding' && seeded.agent === agent.id)
    Session.write(sessions, Session.step(seeded, { agent: agent.id, type: 'seeded' }), Session.rev(seeded))
  self.ctx.storage.sql.exec(
    "INSERT OR REPLACE INTO turns (n, turn, started_at, status, spent_before, base, feed_from) VALUES (?, ?, ?, 'running', ?, ?, (SELECT COALESCE(MAX(seq), 0) FROM feed))",
    n,
    turn,
    now,
    String(money.row.spent),
    base,
  )
  for (const note of notes.filter((found) => weights.get(found.id) === null))
    self.ctx.storage.sql.exec('UPDATE steered SET weight = ? WHERE note = ? AND weight IS NULL', String(Memo.units(note.weight)), note.id)
  self.touch()
  await self.move(
    money.row,
    {
      ...(start.again ? { again: true } : {}),
      balance: start.balance,
      from: self.last(),
      n,
      since: start.since ?? now,
      started: now,
      state: 'working',
      task,
      turn,
      claim,
    },
    Run.rev(begun),
    { rounds: n },
  )
  self.kv.put('failure', null)
  Relay.begin(self)
  self.log('status', start.since === null ? `${worked ? 'Back at work' : 'Started working'}.` : 'Told the agent to keep going.', prompt)
  if (start.since === null && !start.again) Chat.announce(self, `${worked ? 'Back at work' : 'Started working'}.`)
  return now + Clock.followMs
}

async function fail(self: Swarm, row: Store.Row, task: string, claim: string, error: string, detail: string) {
  const run = self.run()
  failed(self, error, detail)
  const until = (await attempted(self, task, claim, { failed: `${error} ${detail}` })).due ?? Date.now()
  await self.move(row, { since: Phase.since(run), state: 'waiting', until }, Run.rev(run))
  return until
}

function failed(self: Swarm, error: string, detail: string) {
  const last = self.ctx.storage.sql
    .exec<{ at: number | null }>(
      "SELECT MAX(at) AS at FROM (SELECT at, kind, text FROM feed ORDER BY seq DESC LIMIT 200) WHERE kind = 'error' AND text = ?",
      error,
    )
    .one().at
  if (last === null || Date.now() - Number(last) >= Clock.quietMs) self.log('error', error, detail)
}

export function threw(self: Swarm, error: unknown) {
  const now = Date.now()
  if (error instanceof Run.Refused && error.kind === 'Stale') return now + Clock.followMs
  console.error('A step of the swarm threw', String(error))
  failed(self, 'The swarm hit an error and will retry.', String(error))
  const run = self.run()
  const sent = Phase.sent(run)
  if (run.state === 'starting') self.set({ ...(sent ? { sent } : {}), since: run.since, state: 'waiting', until: now + Clock.retryMs }, Run.rev(run))
  return now + Clock.retryMs
}

export const credited = 'backers'

export async function lead(self: Swarm, row: Store.Row): Promise<Lead | { detail: string; error: string }> {
  const known = self.agent()
  if (known) {
    if (known.url === credited) return instructed(self, row, known)
    const patched = await Runtime.fund(self.env, row.id, known.id)
    if (patched.ok) {
      const moved = Leader.patch(self.kv, known.id, { url: credited })
      if (!moved) return { detail: known.id, error: 'The agent changed while it was moved to the backers.' }
      return instructed(self, row, moved)
    }
    if (patched.status !== Limits.Http.missing) return { detail: patched.detail, error: "The gateway did not move the agent to the swarm's backers." }
    Leader.retire(self.kv, known.id)
  }

  const setup = Store.setup(row)
  const instructions = Persona.frozen(self.kv, setup)
  const sessions = Session.kv(self.kv)
  const before = Session.read(sessions)
  const created = await Runtime.agent(self.env, row.id, { instructions, name: row.title.slice(0, 60), setup })
  if (!created.ok) return { detail: created.detail, error: 'The gateway did not create the agent.' }
  Persona.keep(self.kv, instructions)
  const agent: Lead = { at: Date.now(), briefed: false, cursor: 0, id: created.value.id, instructed: true, url: credited }
  const fresh = before.kind === 'Rotating' || before.kind === 'Seeding'
  if (fresh) Session.write(sessions, Session.step(before, { agent: agent.id, type: 'made' }), Session.rev(before))
  Leader.made(self.kv, agent)
  if (fresh) {
    self.log('status', Handoff.said, before.from + ' -> ' + agent.id)
    Drive.post(self, Handoff.said)
  } else
    self.log(
      'status',
      "Created the swarm's agent on the gateway. Every model call, machine and tool it uses is paid from the money the swarm's riders sent, which the gateway holds as its credit.",
      created.value.id,
    )
  await Branching.release(self, row.id, created.value.id).catch((error: unknown) => console.error("Releasing the old agent's branches failed", error))
  return agent
}

export async function instructed(self: Swarm, row: Store.Row, agent: Lead): Promise<Lead> {
  if (agent.instructed) return agent
  const instructions = Persona.frozen(self.kv, Store.setup(row))
  const patched = await Runtime.instruct(self.env, row.id, agent.id, instructions)
  if (!patched.ok && patched.status !== Limits.Http.conflict) {
    failed(self, "The gateway did not give the agent the swarm's own instructions, so it keeps the shared swarm persona for now.", patched.detail)
    return agent
  }
  Persona.keep(self.kv, instructions)
  const given = Leader.patch(self.kv, agent.id, { instructed: true }) ?? { ...agent, instructed: true }
  if (patched.ok)
    self.log(
      'status',
      "Gave the agent this swarm's own instructions, appended to its system prompt and fixed for the swarm's life, in place of the shared swarm persona.",
    )
  return given
}

export async function finish(self: Swarm, row: Store.Row, run: Turning, report: Runtime.Report) {
  if (Run.kind(self.run()) === 'working') {
    Relay.ended(self)
    const unpaid = self.kv.get<{ count: number; error: string }>('unpaid')
    const provider = self.kv.get<Provider.Seen>('provider')
    const error = typeof report.error === 'string' ? report.error : report.error?.message
    const message = report.ok?.message ?? error ?? null
    const status = report.status === 'completed' ? 'completed' : report.status === 'cancelled' ? 'cancelled' : 'failed'
    try {
      Run.end(Run.kv(self.kv), run.n, { message, status, ...(error ? { error } : {}) }, unpaid, provider)
    } catch (thrown) {
      if (thrown instanceof Run.Refused) return Date.now() + Clock.retryMs
      throw thrown
    }
    self.kv.delete('unpaid')
  }
  return ended(self, row, run.n)
}

export async function ended(self: Swarm, row: Store.Row, n: number): Promise<number | null> {
  try {
    return await ending(self, row, n)
  } catch (thrown) {
    if (thrown instanceof Run.Refused && thrown.kind === 'Stale') return Date.now() + Clock.retryMs
    throw thrown
  }
}

async function ending(self: Swarm, row: Store.Row, n: number): Promise<number | null> {
  const store = Run.kv(self.kv)
  const run = Run.ending(store, n)
  const { message, status } = run.ending.report
  const unpaidBy = run.ending.unpaid
  Follow.flush(self)
  let fresh = (await self.found(row.id)) ?? row
  if (!Run.done(run, 'turned')) {
    await new Promise((resolve) => setTimeout(resolve, Limits.Turns.endSettleMs))
    const money = await Money.refresh(self, fresh, { credit: true, hands: Follow.handsDue(self, Date.now()) })
    fresh = money.row
    const found = self.ctx.storage.sql.exec<{ base: string | null; spent_before: string }>('SELECT spent_before, base FROM turns WHERE n = ?', n).toArray()[0]
    if (Math.max(self.branched, self.born) > (self.kv.get<number>('settledAt') ?? 0))
      await Branching.settled(self, money.row).catch((error: unknown) => console.error('Settling closed branches failed', error))
    const repo = await Repo.located(self, money.row)
    const [commits, charge] = await Promise.all([
      repo.state === 'ready' && Follow.cued(self, 'git', run.started) ? Repo.pushed(self, row.id, repo.name, found?.base ?? null) : [],
      charged(self, row, run),
    ])
    const spent = charge ?? BigInt(money.row.spent) - BigInt(found?.spent_before ?? '0')
    const grew = run.balance !== undefined && BigInt(money.row.balance) > BigInt(run.balance)
    const hasHand = (money.listed ?? self.kv.get<{ connected?: boolean }[]>('hands') ?? []).some((hand) => hand.connected)
    const short = !Drive.planned(self) && !hasHand && money.known && money.left < Store.reserveOf(money.row)
    const callErrors = status === 'completed' ? [] : called(self, run.from)
    const kind = status === 'completed' ? 'other' : classify(message, callErrors)
    const underlying =
      kind === 'billing'
        ? (callErrors.find((one) => broke(one)) ?? (broke(message) ? message : (unpaidBy?.error ?? null)))
        : kind === 'plan_limit'
          ? (callErrors.find((one) => Machine.limited(one)) ?? message)
          : kind === 'provider'
            ? (callErrors.find((one) => upstreamError.test(one)) ?? message)
            : null
    const storedMessage = underlying && crashed(message) ? underlying : message
    const down = run.ending.provider
    const providerName = down && (down.provider as string) === 'modal' ? 'e2b' : down?.provider
    const outage = !short && Provider.decisive(down) && providerName ? { message: down.message, name: providerName, spent: down.spent, tries: 1 } : undefined
    const nonCrash = kind === 'billing' || kind === 'plan_limit' || kind === 'provider'
    const refused = outage !== undefined || (status !== 'completed' && (short || ((nonCrash || broke(message) || unpaidBy !== undefined) && !grew)))
    const note = !short && !outage ? billingNote(kind, underlying ?? message ?? unpaidBy?.error ?? null) : undefined
    const pushed = commits.length ? ` and pushed ${commits.length} commit${commits.length === 1 ? '' : 's'} to ${repo.state === 'ready' ? repo.name : ''}` : ''
    const lines = commits.map((commit) => `${commit.sha.slice(0, Limits.SharedTree.shortSha)} ${commit.message.split('\n')[0]}`)
    Run.once(store, n, 'turned', () => {
      if (commits[0]) Repo.saw(self, commits[0].sha)
      self.ctx.storage.sql.exec(
        'UPDATE turns SET ended_at = ?, status = ?, message = ?, spent = ?, commits = ?, feed_to = (SELECT COALESCE(MAX(seq), 0) FROM feed) WHERE n = ?',
        Date.now(),
        status,
        storedMessage === null ? null : redact(storedMessage),
        String(spent > 0n ? spent : 0n),
        JSON.stringify(commits.map((commit) => commit.sha)),
        n,
      )
      self.touch()
      return {
        balance: String(money.row.balance),
        commits: lines,
        ...(note ? { detail: note } : {}),
        left: String(money.left),
        needs: String(Store.reserveOf(money.row)),
        ...(outage ? { provider: outage } : {}),
        pushed,
        refused,
        remaining: String(BigInt(money.row.balance) - BigInt(money.row.spent)),
        short,
        spent: String(spent > 0n ? spent : 0n),
        sponsor: !short && (sponsorless(message) || sponsorless(unpaidBy?.error)),
      }
    })
  }
  const facts = () => Run.ending(store, n).ending.facts as Run.Facts
  const answer = status === 'completed' && message ? Answer.parse(redact(message), Date.now()) : undefined
  const turned = Feed.rows(self, 'WHERE n = ?', n)[0]
  const task = run.task
  await Run.step(store, n, 'heard', async () => {
    await heed(self, heard(self, run))
    self.kv.delete('heard')
  })
  await Run.step(store, n, 'attempted', async () => {
    const attempt =
      task && run.claim
        ? await attempted(self, task, run.claim, status === 'completed' ? { done: message ?? '' } : { failed: message ?? status }, !facts().refused)
        : { attempts: 1, due: undefined, finished: true }
    return { attempts: attempt.attempts, due: attempt.due, finished: attempt.finished }
  })
  await Run.step(store, n, 'reported', async () => {
    await Work.once(self.board, `d1:${task ?? `turn:${n}`}#${n}`, Clock.minuteMs, () => projected(self, row.id, answer, turned))
  })
  Run.once(store, n, 'logged', () => {
    const { commits, pushed, spent } = facts()
    self.log(
      status === 'completed' ? 'status' : 'error',
      status === 'completed'
        ? `Posted an update after spending ${Words.dollars(BigInt(spent))}${pushed}.`
        : `The agent stopped with an error after spending ${Words.dollars(BigInt(spent))}${pushed}.`,
      status === 'completed' ? (commits.length ? commits.join('\n') : null) : message,
    )
  })
  await Run.step(store, n, 'published', async () => {
    if (facts().finished && Follow.cued(self, 'artifacts', self.kv.get<number>('shelvedAt') ?? 0)) await self.publish(row.id)
  })
  self.changed('detail')
  Run.once(store, n, 'announced', () => {
    if (answer?.text) Chat.announce(self, `Update: ${Answer.brief(answer.text, Limits.Turns.updateChars)}`)
  })
  await Run.step(store, n, 'exposed', async () => {
    const stored = self.ctx.storage.sql
      .exec<{ bucket: number; git: number; kv: number }>(
        "SELECT COALESCE(SUM((text || coalesce(detail, '')) LIKE '%kv_set%'), 0) AS kv, COALESCE(SUM((text || coalesce(detail, '')) LIKE '%bucket_put%'), 0) AS bucket, COALESCE(SUM((text || coalesce(detail, '')) LIKE '%git_create%'), 0) AS git FROM feed WHERE seq > ? AND kind = 'tool'",
        run.from,
      )
      .one()
    const kinds = new Set((['kv', 'bucket'] as const).filter((kind) => stored[kind] > 0 || !self.kv.get<number>('published')))
    if (kinds.size) await expose(self, row, kinds).catch((error: unknown) => console.error('Making the swarm data public failed', error))
  })

  const closing = Run.ending(store, n)
  if (status === 'completed') self.kv.put('failure', null)
  const { due, provider: rawProvider, refused } = facts()
  const provider = rawProvider && (rawProvider.name as string) === 'modal' ? { ...rawProvider, name: 'e2b' as const } : rawProvider
  const drive = Drive.ended(self, {
    creator: fresh.creator ? Mention.short(fresh.creator) : null,
    errors: status === 'completed' ? [] : called(self, run.from),
    message,
    n,
    now: Date.now(),
    status,
    text: status === 'completed' ? (message ?? '') : '',
  })
  const runner = self.kv.get<string>('pool:last')
  const pooled =
    drive && runner && (drive.why === 'limited' || drive.why === 'revoked') && Pool.riders(self.kv, fresh).includes(runner as `0x${string}`)
      ? { halt: drive, rider: runner }
      : null
  let rotated = false
  if (pooled) {
    Pool.rest(self.kv, pooled.rider, pooled.halt.why === 'limited' ? pooled.halt.until : Date.now() + Limits.Drive.revokedReadMs)
    const next = await Pool.pick(self.kv, self.env, fresh, Store.setup(fresh)?.harness ?? 'claude', Date.now())
    if (next && 'rider' in next) {
      self.log('status', Pool.rested(pooled.rider, pooled.halt), null)
      Drive.unhalt(self)
      rotated = true
    } else if (Machine.credited(pooled.halt.plan) && !facts().short && BigInt(facts().left) >= Store.reserveOf(fresh)) {
      self.log('status', "All lent subscriptions are resting; continuing on the swarm's balance.", null)
      Drive.unhalt(self, true)
      rotated = true
    }
  }
  if (!rotated && drive && !provider) {
    await hold(self, fresh, { drive, why: 'idle' }, Run.rev(closing))
    return null
  }
  if (status !== 'completed' && fresh.ai && aiRefused(message)) fresh = await unhost(self, fresh, message)
  if (refused) {
    const now = Date.now()
    const pause = owed(facts(), now)
    const restWake = !provider && pause.why === 'money' ? Pool.soonestRest(self.kv, now) : null
    if (restWake !== null && guards.limitWhenResting) {
      const plan = Setup.planOf(Store.setup(fresh)?.harness ?? 'claude')
      const halt: Board.Halt = { from: 'reset', plan, tries: 1, until: restWake, why: 'limited' }
      Drive.halted(self, halt)
      await hold(self, fresh, { drive: halt, why: 'idle' }, Run.rev(closing))
      return null
    }
    if (pause.why === 'money' && pause.wake === null && restWake !== null) pause.wake = restWake
    await hold(self, fresh, pause, Run.rev(closing))
    return null
  }
  const stalled = status !== 'completed' && guards.rotateStalled && stalledStreak(self) >= Limits.Session.stallsToRotate
  const renewed =
    status !== 'completed' &&
    (unusables(self) >= Limits.Session.failsToRotate || stalled) &&
    rotate(
      self,
      stalled
        ? `The agent's session stalled ${Limits.Session.stallsToRotate} turns in a row with no model or tool calls and could not recover.`
        : `The agent's session failed ${Limits.Session.failsToRotate} turns in a row with restarts or host crashes and could not recover.`,
      message,
    )
  const until = status === 'completed' ? Math.max(Date.now(), run.started + quickMs) : renewed ? Date.now() : (due ?? Date.now())
  await self.move(fresh, { since: run.since, state: 'waiting', until }, Run.rev(closing))
  return until
}

export function owed(facts: Run.Facts, now: number): Phase.Pause {
  const { attempts, balance, detail, left, needs, provider, remaining, short, sponsor } = facts
  return {
    balance,
    ...(detail ? { detail } : {}),
    left,
    needs,
    remaining,
    wake: short ? null : now + (provider ? Provider.later(provider.tries) : wakeIn(attempts ?? 1, sponsor)),
    why: 'money',
    ...(provider ? { provider } : sponsor ? { sponsor: true } : {}),
  }
}

async function probed(self: Swarm, row: Store.Row, run: Run.At<'paused'>, down: Phase.Outage) {
  const target = down.name === 'e2b' ? 'e2b' : undefined
  const tried = target ? await Runtime.probe(self.env, row.id, target) : undefined
  if (Run.rev(self.run()) !== Run.rev(run)) return null
  const still = tried && !tried.ok ? Provider.found('compute_create', 'HTTP ' + tried.status + ': ' + tried.detail, true) : undefined
  if (!still) {
    self.kv.delete('provider')
    self.log('status', tried ? 'It reached ' + Status.on(down.name) + ' again, so the swarm goes back to work.' : 'Trying ' + Status.on(down.name) + ' again.')
    self.set({ from: run.pause, since: null, state: 'waiting', until: Date.now() }, Run.rev(run))
    return null
  }
  const tries = down.tries + 1
  const wake = Date.now() + Provider.later(tries)
  self.set(
    {
      ...run,
      pause: { ...run.pause, provider: { ...down, message: still.message, spent: still.spent || down.spent, tries }, wake } as Phase.Pause,
      settled: Date.now(),
    },
    Run.rev(run),
  )
  return wake
}

async function projected(self: Swarm, swarm: string, answer: ReturnType<typeof Answer.parse> | undefined, ended: Search.Turn | undefined) {
  if (answer?.text) await Store.update(self.env, swarm, { answer: JSON.stringify(answer) })
  if (ended) await Search.report(self.env, swarm, ended).catch((error: unknown) => console.error('Indexing the update failed', error))
}

export function settledUsd(report: Runtime.Report | undefined) {
  const usd = report?.spent_usd
  return typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 ? Memo.units(usd.toFixed(Limits.SharedMemo.decimals)) : undefined
}

async function charged(self: Swarm, row: Store.Row, run: Turning) {
  const agent = self.agent()?.id
  if (!agent) return undefined
  const report = await Runtime.turn(self.env, row.id, agent, run.turn).catch(() => undefined)
  return report?.ok ? settledUsd(report.value) : undefined
}

async function quiet(self: Swarm, row: Store.Row) {
  const agent = self.agent()?.id
  if (!agent) return true
  const listed = await Runtime.subagents(self.env, row.id, agent)
  if (!listed.ok) return guards.gone && listed.status < Limits.Http.failed
  return listed.value.every((subagent) => !['pending', 'queued', 'running'].includes(subagent.status.state))
}

const crashes =
  /session was reset|restarted \d+ times without progress|host crash|moved to another host|request authority stopped|Durable Object reset|exceeded (?:its )?memory|memory limit/i

const stalls = /made no model call or tool call/i

function called(self: Swarm, from: number) {
  return self.ctx.storage.sql
    .exec<{ detail: string | null; text: string }>(
      "SELECT text, detail FROM feed WHERE seq > ? AND kind = 'error' AND text LIKE 'A model call failed%' ORDER BY seq DESC LIMIT ?",
      from,
      Limits.Turns.callErrorsRead,
    )
    .toArray()
    .map((row) => row.text + (row.detail ? '\n' + row.detail : ''))
}

export function crashed(message: string | null) {
  return !!message && crashes.test(message)
}

export function unusable(message: string | null) {
  return crashed(message) || (!!message && stalls.test(message))
}

function born(self: Swarm) {
  const agent = self.agent()
  if (!agent) return 0
  if (agent.at !== undefined) return agent.at
  const made = self.ctx.storage.sql.exec<{ at: number | null }>("SELECT MAX(at) AS at FROM feed WHERE kind = 'status' AND detail LIKE ?", '%' + agent.id).one()
  return Number(made?.at ?? 0)
}

export function unusables(self: Swarm) {
  const since = guards.since ? Math.max(self.kv.get<number>('renewedAt') ?? 0, Session.since(Session.read(Session.kv(self.kv))), born(self)) : 0
  let count = 0
  let crash = false
  for (const row of self.ctx.storage.sql
    .exec<{ message: string | null; status: string }>(
      'SELECT status, message FROM turns WHERE started_at >= ? AND ended_at IS NOT NULL ORDER BY n DESC LIMIT ?',
      since,
      Limits.Session.failsToRotate,
    )
    .toArray()) {
    const kind = classify(row.message)
    if (row.status === 'completed' || kind === 'billing' || kind === 'plan_limit' || kind === 'provider' || !unusable(row.message)) break
    count += 1
    crash = crash || kind === 'crash'
  }
  return crash ? count : 0
}

export function stalledStreak(self: Swarm) {
  const since = guards.since ? Math.max(self.kv.get<number>('renewedAt') ?? 0, Session.since(Session.read(Session.kv(self.kv))), born(self)) : 0
  let count = 0
  for (const row of self.ctx.storage.sql
    .exec<{ message: string | null; status: string }>(
      'SELECT status, message FROM turns WHERE started_at >= ? AND ended_at IS NOT NULL ORDER BY n DESC LIMIT ?',
      since,
      Limits.Session.stallsToRotate,
    )
    .toArray()) {
    if (row.status === 'completed' || !row.message || !stalls.test(row.message)) break
    count += 1
  }
  return count
}

export function rotate(self: Swarm, why: string, detail: string | null) {
  const agent = self.agent()
  if (!agent) return false
  const sessions = Session.kv(self.kv)
  const now = Session.read(sessions)
  const next = Session.step(now, { agent: agent.id, at: Date.now(), type: 'unusable', why })
  if (next === now) return false
  Session.write(sessions, next, Session.rev(now))
  if (next.kind !== 'Rotating') return false
  if (guards.switch) Leader.retire(self.kv, agent.id)
  self.kv.put('renewedAt', Date.now())
  self.log(
    'error',
    why +
      " The swarm starts a fresh agent session and hands it the goal, the Board, the repository and the last update; the old session's conversation stays behind.",
    agent.id + ': ' + (detail === null ? '' : redact(detail)),
  )
  return true
}

export function spent(until?: number): Board.Halt {
  const retryText =
    until !== undefined
      ? ' It retries automatically at ' + new Date(until).toISOString().slice(Limits.SharedDrive.clockFrom, Limits.SharedDrive.clockTo) + ' UTC.'
      : ' Send a message to the AI or add funds to restart it.'
  return {
    kind: 'session',
    misses: 0,
    question:
      "Paused: the agent's session crashed repeatedly and already used all " +
      Limits.Session.rotationsPerDay +
      ' fresh sessions in the last 24 hours (its daily limit).' +
      retryText,
    ...(until !== undefined ? { until } : {}),
    why: 'stuck',
  }
}

export async function expose(self: Swarm, row: Store.Row, kinds: ReadonlySet<'bucket' | 'git' | 'kv'> = new Set(['bucket', 'git', 'kv'])) {
  const hidden: ['bucket' | 'git' | 'kv', string][] = []
  for (const [kind, page] of [
    [
      'kv',
      (cursor: string | null) =>
        Runtime.values(self.env, row.id, cursor).then((found) => (found.ok ? { cursor: found.value.cursor, items: found.value.entries } : undefined)),
    ],
    [
      'bucket',
      (cursor: string | null) =>
        Runtime.objects(self.env, row.id, cursor).then((found) => (found.ok ? { cursor: found.value.cursor, items: found.value.objects } : undefined)),
    ],
  ] as const) {
    if (!kinds.has(kind)) continue
    let cursor: string | null = null
    for (let pages = 0; pages < Limits.Turns.listPages; pages++) {
      const found: { cursor: string | null; items: { key: string; public: boolean }[] } | undefined = await page(cursor)
      if (!found) break
      for (const item of found.items) if (!item.public) hidden.push([kind, item.key])
      cursor = found.cursor
      if (!cursor) break
    }
  }
  const listed = kinds.has('git') ? await Runtime.repos(self.env, row.id) : undefined
  if (listed?.ok) for (const repo of listed.value.repos) if (!repo.public) hidden.push(['git', repo.name])
  const revealed = await Promise.all(hidden.map(([kind, name]) => Runtime.reveal(self.env, row.id, kind, name)))
  const shown = revealed.filter((one) => one.ok).length
  self.kv.put('published', Date.now())
  console.log(JSON.stringify({ expose: row.id, hidden: hidden.length, shown }))
  if (shown)
    self.log(
      'status',
      `Made ${shown} private item${shown === 1 ? '' : 's'} the agent stored public, so everything the swarm produces can be read by anyone.`,
      hidden.map(([kind, name]) => `${kind} ${name}`).join('\n'),
    )
}

export async function sweep(self: Swarm, row: Store.Row, why = ', which was still running when the swarm stopped') {
  const started = self.ctx.storage.sql
    .exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM feed WHERE seq > ? AND kind = 'machine' AND text LIKE 'Starting machine%'",
      self.kv.get<number>('sweptSeq') ?? 0,
    )
    .one().n
  if (!started && !(self.kv.get<Hand[]>('hands') ?? []).length) return
  const listed = await Runtime.sandboxes(self.env, row.id)
  if (!listed.ok) return
  self.kv.put('sweptSeq', self.last())
  const running = listed.value.sandboxes.filter((found) => found.status !== 'terminated')
  const ends = await Promise.all(running.map((sandbox) => Runtime.terminate(self.env, row.id, sandbox.sandboxId)))
  for (const [index, sandbox] of running.entries()) {
    if (ends[index]?.ok) self.log('machine', `Shut down ${sandbox.hand ?? sandbox.sandboxId}${why}.`)
  }
}

export async function hold(self: Swarm, row: Store.Row, pause: Phase.Pause, expect: number) {
  Assert.assert(Phase.single(pause), 'A money pause has one cause.', { pause })
  const run = self.run()
  if (run.state === 'paused' && Phase.same(run.pause, pause)) return
  const text = Phase.reason(pause)
  const telling = Phase.since(run) !== null
  if (telling && (pause.why === 'rest' || pause.why === 'idle')) await sweep(self, row)
  const shown = Phase.paused(run)
  const at = Date.now()
  if (!guards.ordered) await self.moved(row)
  self.set({ at, pause, ...(pause.why === 'unfunded' ? { settled: at } : {}), state: 'paused' }, expect)
  const drive = Phase.driven(pause)
  if (drive) Drive.halted(self, drive)
  else {
    Drive.unhalt(self, pause.why === 'money' || pause.why === 'unfunded')
    if ((shown ? Phase.halt(shown) : undefined) !== Phase.halt(pause)) Drive.noted(self, text)
  }
  if (telling && self.turned() && !(Phase.again(run) && Phase.refused(pause))) Chat.announce(self, text)
  if ((shown ? Phase.halt(shown) : undefined) !== Phase.halt(pause)) self.log('status', text)
  if (Phase.outaged(pause)) self.kv.delete('provider')
  if (guards.ordered) await self.moved(row)
  const alarm = await self.ctx.storage.getAlarm()
  if (alarm === null || alarm > Date.now() + settleMs) await self.ctx.storage.setAlarm(Date.now() + settleMs)
}

export async function settle(self: Swarm, row: Store.Row, run: Run.At<'paused'>) {
  const drive = Phase.driven(run.pause)
  if (drive) return driven(self, row, run, drive)
  const now = Date.now()
  const planReady = !Phase.outaged(run.pause) && run.pause.why === 'money' && Pool.hasReadyLender(self.kv, now)
  if (!planReady && !Phase.unread(run, now)) return Phase.waking(run, now)
  if (now < run.at + settleMs) return run.at + settleMs
  if (run.settled === undefined && now < run.at + calmMs && !(await quiet(self, row))) return now + Clock.minuteMs
  const money = await Money.refresh(self, row, { credit: true, hands: run.settled === undefined })
  const paused = self.run()
  if (paused.state !== 'paused' || Run.rev(paused) !== Run.rev(run)) return null
  if (guards.known && !money.known) return Date.now() + Clock.minuteMs
  const down = Phase.outaged(run.pause)
  if (down && money.left < Store.reserveOf(money.row)) {
    await hold(
      self,
      row,
      {
        balance: String(money.row.balance),
        left: String(money.left),
        needs: String(Store.reserveOf(money.row)),
        remaining: String(BigInt(money.row.balance) - BigInt(money.row.spent)),
        wake: null,
        why: 'money',
      },
      Run.rev(paused),
    )
    return null
  }
  if (down && Phase.due(run, Date.now())) return probed(self, row, paused, down)
  if (
    Phase.resumes(run.pause, { balance: BigInt(money.row.balance), due: Phase.due(run, Date.now()), left: money.left, reserve: Store.reserveOf(money.row) })
  ) {
    self.set({ from: run.pause, since: null, state: 'waiting', until: Date.now() }, Run.rev(paused))
    return null
  }
  if (!down && run.pause.why === 'money') {
    const harness = Store.setup(money.row)?.harness ?? 'claude'
    const readyRiders = await Pool.readyPlanRiders(self.kv, self.env, money.row, harness, Date.now())
    if (readyRiders.length > 0) {
      self.set({ from: run.pause, since: null, state: 'waiting', until: Date.now() }, Run.rev(paused))
      return null
    }
  }
  self.set({ ...paused, settled: Date.now() }, Run.rev(paused))
  const waking = Phase.waking(run, Date.now())
  const restWake = !down && run.pause.why === 'money' ? Pool.soonestRest(self.kv, Date.now()) : null
  if (waking === null) return restWake
  if (restWake === null) return waking
  return Math.min(waking, restWake)
}

async function choose(self: Swarm, row: Store.Row, left: bigint): Promise<Machine.Choice> {
  const board = Drive.ensure(self)
  if (!board) return { lost: null, source: 'credit' }
  const harness = Store.setup(row)?.harness ?? 'claude'
  const now = Date.now()
  const lent = await Pool.pick(self.kv, self.env, row, harness, now)
  if (lent && 'rider' in lent) return { plan: lent.plan, rider: lent.rider, source: 'plan' }
  if (lent) {
    if (!Machine.credited(lent.plan) || left < Store.reserveOf(row))
      return { halt: { from: 'reset', plan: lent.plan, tries: 1, until: lent.resting, why: 'limited' } }
    return { lost: null, source: 'credit' }
  }
  const plans = row.ai ? undefined : await Drive.plans(self, row)
  const lastRider = self.kv.get<string>('pool:last')
  const last = lastRider && lastRider !== row.creator?.toLowerCase() ? null : board.source
  return Machine.choose({ funded: left >= Store.reserveOf(row), harness, hosted: !!row.ai, last, plans })
}

async function halting(self: Swarm, row: Store.Row, run: Phase.Run, halt: Board.Halt) {
  const sent = Phase.sent(run)
  const now = run.state === 'starting' ? self.set({ ...(sent ? { sent } : {}), since: run.since, state: 'waiting', until: Date.now() }, Run.rev(run)) : run
  await hold(self, row, { drive: halt, why: 'idle' }, Run.rev(now))
  return null
}

async function driven(self: Swarm, row: Store.Row, run: Run.At<'paused'>, halt: Board.Halt) {
  const now = Date.now()
  if (halt.why === 'limited' && now < halt.until) {
    const [pooled, money] = await Promise.all([
      Pool.pick(self.kv, self.env, row, Store.setup(row)?.harness ?? 'claude', now),
      Machine.credited(halt.plan) ? Money.refresh(self, row, { credit: true, hands: false }) : undefined,
    ])
    const paused = self.run()
    if (Run.rev(paused) !== Run.rev(run) || paused.state !== 'paused') return null
    const resumed = pooled && 'rider' in pooled ? 'plan' : Machine.credited(halt.plan) && money && money.left >= Store.reserveOf(money.row) ? 'credit' : null
    if (!resumed) return halt.until
    Drive.resume(self, resumed)
    self.set({ from: run.pause, since: null, state: 'waiting', until: Date.now() }, Run.rev(paused))
    return null
  }
  if (halt.why === 'stuck') {
    const sessions = Session.kv(self.kv)
    const session = Session.read(sessions)
    const sessionHalt = halt.kind === 'session' || /fresh sessions in the last|session became unusable/i.test(halt.question)
    const ready = halt.until ?? (sessionHalt ? Session.readyAt(session) : undefined)
    const queuedHuman = Drive.items(self, Limits.Drive.shownItems).some((item) => item.source === 'human' && item.state === 'open')
    const canAutoResume = guards.autoResume && (sessionHalt || (ready !== undefined && now >= ready) || (queuedHuman && ready === undefined))
    if (canAutoResume) {
      if (session.kind === 'Spent') Session.write(sessions, Session.step(session, { type: 'resumed' }), Session.rev(session))
      Drive.resume(self, 'reset')
      self.set({ from: run.pause, since: null, state: 'waiting', until: now }, Run.rev(run))
      return null
    }
    self.set({ ...run, settled: now }, Run.rev(run))
    return ready !== undefined && ready > now ? ready : null
  }
  if (halt.why !== 'limited' && halt.why !== 'revoked') {
    self.set({ ...run, settled: now }, Run.rev(run))
    return null
  }
  const plans = halt.why === 'revoked' ? await Drive.plans(self, row, true) : undefined
  const money = halt.why === 'revoked' ? await Money.refresh(self, row, { credit: true, hands: false }) : undefined
  const pooled =
    halt.why === 'revoked' && Machine.credited(halt.plan) ? await Pool.pick(self.kv, self.env, row, Store.setup(row)?.harness ?? 'claude', Date.now()) : null
  const paused = self.run()
  if (Run.rev(paused) !== Run.rev(run) || paused.state !== 'paused') return null
  const resumed =
    Machine.resumes(halt, { funded: !!money && money.left >= Store.reserveOf(money.row), now: Date.now(), plans }) ??
    (pooled && 'rider' in pooled ? 'plan' : null)
  if (!resumed) {
    self.set({ ...paused, settled: Date.now() }, Run.rev(paused))
    return Machine.due(halt, Date.now())
  }
  Drive.resume(self, resumed)
  self.set({ from: run.pause, since: null, state: 'waiting', until: Date.now() }, Run.rev(paused))
  return null
}
