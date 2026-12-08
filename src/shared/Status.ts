import { cash } from './Answer.ts'
import type { Cause, Failure, Provider, Summary, Waiting, Why } from './Api.ts'
import { assert } from './Assert.ts'
import type { Crew, Peer, Source } from './Drive.ts'
import { decimal } from './Memo.ts'
import * as Setup from './Setup.ts'
import * as Limits from './Limits.ts'

export type Word = 'Working' | 'Stuck' | 'Paused' | 'Starting' | 'Needs money' | 'Not started' | 'Stopped'

export const words: readonly Word[] = ['Working', 'Stuck', 'Paused', 'Starting', 'Needs money', 'Not started', 'Stopped']

export type Mood = 'live' | 'stuck' | 'money' | 'new'

export type Standing = { action: string | null; mood: Mood; word: Word }

export type Stood = Pick<Summary, 'balance' | 'remaining' | 'status'> & {
  pool?: Summary['pool'] | undefined
  spent?: Summary['spent'] | undefined
  archivedAt?: number | null | undefined
  board?: { crew?: Crew | undefined; peers?: readonly Pick<Peer, 'state'>[] | undefined; source: Source | null } | null | undefined
  cause?: Cause | null | undefined
  inFlight?: number | undefined
  setup?: Summary['setup'] | undefined
  why?: Summary['why'] | undefined
  reason?: string | null | undefined
  failure?: Partial<Failure> | null | undefined
  waiting?: Waiting | null | undefined
}

export const reasons = {
  broke: 'Out of money. Ride it to keep it going.',
  refused: 'Its last step could not be paid for, though it has money. It tries again by itself.',
  sponsor: "Waiting on Tempo, not on money: Tempo can't pay the network fee for its AI calls right now. It tries again by itself.",
  stalled: 'Its last turns made no progress. It tries again by itself.',
  unfunded: 'Nobody is riding it yet.',
} as const

export const resting = {
  costly: 'Paused: its next step costs more than it can spend now. A note or a new ride wakes it.',
  idle: 'Paused: it has nothing left to do. A note or a new ride wakes it.',
  rest: 'Resting after turns that failed. A note or a new ride wakes it.',
} as const

const parts: Record<Provider, { many: boolean; noun: string }> = {
  browserbase: { many: false, noun: 'its browser' },
  e2b: { many: true, noun: 'its machines' },
  gateway: { many: false, noun: 'its AI' },
}

const fallbackPart = { many: true, noun: 'its machines' }

export function outage(provider: Provider, spent: boolean) {
  const part = parts[provider] ?? fallbackPart
  if (provider === 'gateway') return "Waiting on its AI: the agent's next message keeps failing to go through. It tries again by itself."
  const said = spent ? (part.many ? 'are over their spend limit' : 'is over its spend limit') : part.many ? 'keep failing' : 'keeps failing'
  return `Waiting on ${part.noun}, which ${said}. It tries again by itself.`
}

export function on(waiting: Waiting) {
  return waiting === 'tempo' ? 'Tempo' : (parts[waiting] ?? fallbackPart).noun
}

const before = {
  sponsor:
    "Waiting on the gateway's fee sponsor: the gateway cannot pay the network fee for its AI calls right now, though the swarm has money. It tries again by itself.",
} as const

export type Short = { left: string; needs?: string | undefined; remaining?: string | undefined }

function usd(atomics: bigint) {
  return cash(Number(decimal(atomics)))
}

export function short(money: Short) {
  const left = BigInt(money.left)
  const has = money.remaining === undefined ? left : BigInt(money.remaining)
  if (money.needs === undefined || has <= 0n) return reasons.broke
  const needs = usd(BigInt(money.needs))
  if (has < BigInt(money.needs)) return `Needs more money: it has ${usd(has)} left, and its next step can cost up to ${needs}. Ride it to keep it going.`
  if (left <= 0n)
    return `No spendable funds in the swarm wallet (${usd(has)} recorded, $0.00 on-chain). Fund the wallet, lend a plan, or connect an agent to keep going.`
  return `Needs more money: it has ${usd(left)} spendable, and its next step can cost up to ${needs}. Fund the wallet, lend a plan, or connect an agent to keep going.`
}

export const guards = { live: true }

export function restated(reason: string | null, live: { needs: bigint; remaining: bigint }) {
  if (reason !== reasons.broke || !guards.live || live.remaining <= 0n) return reason
  if (live.remaining < live.needs) return short({ left: String(live.remaining), needs: String(live.needs), remaining: String(live.remaining) })
  return `No spendable funds in the swarm wallet (${usd(live.remaining)} recorded, $0.00 on-chain). Fund the wallet, lend a plan, or connect an agent to keep going.`
}

export function starved(reason: string | null | undefined) {
  return !!reason && (reason === reasons.broke || /^(Needs more money|Capped by approvals): |^No spendable funds in the swarm wallet/.test(reason))
}

export function starving(swarm: Pick<Stood, 'cause' | 'reason'>) {
  return swarm.cause === undefined ? starved(swarm.reason) : swarm.cause === 'starved'
}

export function sponsorless(message: string | null | undefined) {
  return !!message && message.includes('cannot pay the network fee') && message.includes('fee sponsor is out of funds')
}

export function waiting(swarm: Stood): Waiting | null {
  if (swarm.why === 'provider') return swarm.waiting ?? null
  if (swarm.why !== 'money' && swarm.why !== 'stuck') return null
  if (swarm.waiting) return swarm.waiting
  return sponsorless(swarm.failure?.message) || swarm.reason === reasons.sponsor || swarm.reason === before.sponsor ? 'tempo' : null
}

export function failing(answer: number | string | null) {
  return answer === null ? 'Its AI calls keep failing. It tries again by itself.' : `Its AI calls keep failing (error ${answer}). It tries again by itself.`
}

const pills: Record<Word, string> = {
  'Needs money': 'Needs money',
  'Not started': 'No riders yet',
  Paused: 'Paused',
  Starting: 'Starting',
  Stopped: 'Archived',
  Stuck: 'Stuck',
  Working: 'Working now',
}

const lines: Record<Word, string> = {
  'Needs money': 'Needs more money for its next step: ride it to keep it going.',
  'Not started': 'Ride it to get it started.',
  Paused: 'Paused: it goes on when what it waits for arrives.',
  Starting: 'Getting back to work.',
  Stopped: 'Archived: nothing here runs or takes rides.',
  Stuck: 'Stuck: it hit a problem it cannot get past yet.',
  Working: 'AI is working on it right now.',
}

const tags: Record<Word, string | null> = {
  'Needs money': 'needs money',
  'Not started': null,
  Paused: 'paused',
  Starting: null,
  Stopped: 'archived',
  Stuck: 'stuck',
  Working: 'working now',
}

export function tag(word: Word) {
  return tags[word]
}

export function tagged(swarm: Stood, word = standing(swarm).word) {
  const held = word === 'Stuck' ? waiting(swarm) : null
  return held ? 'waiting on ' + on(held) : tag(word)
}

export function pill(word: Word) {
  return pills[word]
}

export function line(word: Word) {
  return lines[word]
}

export const fuel = Limits.SharedStatus.fuel

export type Purse = Pick<Summary, 'remaining'> & {
  pool?: Summary['pool'] | undefined
  setup?: Summary['setup'] | undefined
  spent?: Summary['spent'] | undefined
  why?: Summary['why'] | undefined
}

export function spendable(swarm: Purse) {
  if (swarm.pool === undefined) return swarm.remaining
  const pool = Number(swarm.pool)
  const remaining = Number(swarm.remaining)
  if (pool <= 0 && Number(swarm.spent ?? 0) <= 0 && swarm.why !== 'money') return swarm.remaining
  return pool < remaining ? swarm.pool : swarm.remaining
}

export function fueled(swarm: Purse) {
  return Number(spendable(swarm)) >= (swarm.setup ? Number(swarm.setup.most) / Limits.SharedSetup.microsPerDollar : fuel)
}

export function refused(swarm: Stood) {
  return swarm.status === 'paused' && swarm.why === 'money' && fueled(swarm)
}

export function planned(swarm: Pick<Stood, 'board' | 'setup'>) {
  return swarm.board?.source ? swarm.board.source === 'plan' : Setup.planned(swarm.setup)
}

export function broke(swarm: Purse) {
  return !Setup.planned(swarm.setup) && !(Number(spendable(swarm)) > 0)
}

export function money(swarm: Purse) {
  if (Setup.planned(swarm.setup)) return 'Runs on its plan'
  const left = Number(spendable(swarm))
  return left > 0 ? cash(left) + ' left' : 'Out of money'
}

export type Life =
  | { state: 'archived' }
  | { nodes: number; state: 'flying' }
  | { state: 'funding'; why: Why | null }
  | { state: 'paused'; why: Why | null }
  | { state: 'running'; stuck: boolean }

export function life(swarm: Stood): Life {
  if (swarm.archivedAt || swarm.status === 'archived') return { state: 'archived' }
  if ((swarm.inFlight ?? 0) > 0) return { nodes: swarm.inFlight ?? 0, state: 'flying' }
  if (swarm.status === 'running') {
    assert(!swarm.why || swarm.why === 'stuck', 'A running swarm is stuck or not, never halted.', swarm)
    return { state: 'running', stuck: swarm.why === 'stuck' }
  }
  if (swarm.status === 'paused') return { state: 'paused', why: swarm.why ?? null }
  return { state: 'funding', why: swarm.why ?? null }
}

const rests: readonly (Why | null)[] = ['idle', 'rest', 'costly']

export function standing(swarm: Stood): Standing {
  const now = life(swarm)
  if (now.state === 'archived') return { action: null, mood: 'new', word: 'Stopped' }
  const peers = swarm.board?.peers ?? []
  if (peers.some((peer) => peer.state === 'working')) return { action: null, mood: 'live', word: 'Working' }
  if (swarm.board?.crew === 'connected')
    return {
      action: peers.length ? 'Connect your agent to keep it going' : 'Connect your agent to start it',
      mood: 'new',
      word: peers.length ? 'Paused' : 'Not started',
    }
  if (now.state === 'flying') return { action: null, mood: 'live', word: 'Working' }
  if (now.state === 'running' && !now.stuck && Number(spendable(swarm)) > 0) return { action: null, mood: 'live', word: 'Working' }
  if (now.state === 'funding' && Number(swarm.balance) <= 0) return { action: 'Ride it to start it', mood: 'new', word: 'Not started' }
  const why = now.state === 'running' ? (now.stuck ? 'stuck' : null) : now.why
  if ((!planned(swarm) && !fueled(swarm)) || why === 'unfunded' || (now.state === 'paused' && why === 'money' && starving(swarm)))
    return { action: 'Ride it to keep it going', mood: 'money', word: 'Needs money' }
  if (why === 'money' || why === 'provider' || why === 'stuck') return { action: null, mood: 'stuck', word: 'Stuck' }
  if (now.state === 'running') return { action: null, mood: 'live', word: 'Working' }
  if (now.state === 'paused' || rests.includes(why)) return { action: null, mood: 'new', word: 'Paused' }
  return { action: null, mood: 'live', word: 'Starting' }
}

export function told(swarm: Stood) {
  const word = standing(swarm).word
  const held = word === 'Stuck' ? waiting(swarm) : null
  if (held && held !== 'tempo') return swarm.reason ?? outage(held, false)
  if (held) return reasons.sponsor
  if (word === 'Needs money') return starved(swarm.reason) && swarm.reason ? swarm.reason : line(word)
  return (word === 'Stuck' || word === 'Paused') && swarm.reason ? swarm.reason : line(word)
}

export function badge(swarm: Stood, word = standing(swarm).word) {
  const held = word === 'Stuck' ? waiting(swarm) : null
  return held ? 'Waiting on ' + on(held) : pill(word)
}

export function word(swarm: Stood): Word {
  return standing(swarm).word
}

export function live(swarm: Stood) {
  return word(swarm) === 'Working'
}

const tests =
  /operator test|fund flow check|model guard check|headless check|channel check|audit fixes check|second audit check|template check|settle check|start exactly two subagents|stop stays stopped|steer and stop check|branch budget check|channel open check|setup check|\bL3 reliability\b|\be2e test\b|^asdasd$/i

export function test(swarm: Pick<Summary, 'title'>) {
  return tests.test(swarm.title)
}

export function count(swarms: readonly Stood[]) {
  const running = swarms.filter(live).length
  return { open: swarms.length, running, text: running ? `${running} running` : `${swarms.length} open` }
}

export function lively(swarm: Stood & Pick<Summary, 'updatedAt'>, now: number) {
  const hours = Math.max(0, now - swarm.updatedAt) / Limits.Clock.hourMs
  return (live(swarm) ? 1_000 : 0) + (1 + Number(swarm.balance)) / (1 + hours / 24)
}

export function ranked<T extends Stood & Pick<Summary, 'createdAt' | 'updatedAt'>>(swarms: readonly T[], now: number) {
  return [...swarms].sort((a, b) => lively(b, now) - lively(a, now) || b.createdAt - a.createdAt)
}

export function ideas(count: number) {
  return `${count} idea${count === 1 ? '' : 's'} waiting`
}
