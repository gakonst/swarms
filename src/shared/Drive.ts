import type { Plan } from './Api.ts'
import * as Limits from './Limits.ts'

export type Halt =
  | { from: 'backoff' | 'reset' | 'retry-after'; plan: Plan; tries: number; until: number; why: 'limited' }
  | { plan: Plan; why: 'revoked' }
  | { why: 'met' }
  | { cap: number; turns: number; why: 'capped' }
  | { kind?: 'board' | 'session' | undefined; misses: number; question: string; until?: number | undefined; why: 'stuck' }

export type Source = 'plan' | 'credit'

export const itemStates = ['open', 'flying', 'held', 'done', 'dead'] as const

export type ItemState = (typeof itemStates)[number]

export type Origin = 'human' | 'lead' | 'agent'

export type Holder = { agent: number; name: string; until: number }

export const crews = ['both', 'hosted', 'connected'] as const

export type Crew = (typeof crews)[number]

export type PeerState = 'working' | 'idle' | 'away'

export type Peer = { at: number; done: number; id: number; item: number | null; model: string; name: string; owner: string; seen: number; state: PeerState }

export type Worker = { agent: string; item: number; startedAt: number }

export type Item = {
  at: number
  by?: string
  holder?: Holder
  id: number
  message: number | null
  replies?: number
  source: Origin
  state: ItemState
  title: string
  turn: number | null
  why: string | null
}

export const heldOnce = 'A Board item is held exactly when it names its holder and its lease end.'

export type Topic = { id: number; kind: 'agent' | 'item' | 'peer' }

export const topicPattern = /^(agent|item|peer):([1-9][0-9]*)$/

export function topic(text: string): Topic | null {
  const found = topicPattern.exec(text)
  return found?.[1] && found[2] ? { id: Number(found[2]), kind: found[1] === 'agent' ? 'agent' : found[1] === 'peer' ? 'peer' : 'item' } : null
}

export function topicOf(kind: Topic['kind'], id: number) {
  return kind + ':' + id
}

export type Phase = { halt: null; state: 'planning' | 'driving' } | { halt: Halt; state: 'paused' }

export type State = Phase['state']

export type Board = Phase & {
  cap: number | null
  counts: Record<ItemState, number>
  crew?: Crew
  peers?: Peer[]
  workers?: Worker[]
  items: Item[]
  plan: Plan | null
  root: number
  source: Source | null
  turns: number
}

export type Mood = 'live' | 'money' | 'stuck' | 'done'

export const node = 'board'

const named: Record<Plan, string> = { antigravity: 'Antigravity', claude: 'Claude', codex: 'ChatGPT' }

export const connect = 'Connect your Antigravity'

export const ownAi = '/me/ai'

export function planName(plan: Plan) {
  return named[plan]
}

export function pill(board: Phase): { mood: Mood; text: string } {
  if (board.state !== 'paused') return board.state === 'planning' ? { mood: 'live', text: 'Planning' } : { mood: 'live', text: 'Driving' }
  const halt = board.halt
  switch (halt.why) {
    case 'limited':
      return { mood: 'money', text: 'Plan rate limit' }
    case 'revoked':
      return { mood: 'stuck', text: halt.plan === 'antigravity' ? connect : 'Plan signed out' }
    case 'met':
      return { mood: 'done', text: 'Goal met' }
    case 'capped':
      return { mood: 'money', text: 'Cap reached' }
    case 'stuck':
      return { mood: 'stuck', text: 'Stuck' }
  }
}

export function card(halt: Halt): string {
  switch (halt.why) {
    case 'limited':
      return 'Paused · its plan is rate limited'
    case 'revoked':
      return halt.plan === 'antigravity' ? 'Paused · connect its Antigravity plan' : 'Paused · its plan is signed out'
    case 'met':
      return 'Paused · the goal is met'
    case 'capped':
      return 'Paused · it reached its turn cap'
    case 'stuck':
      return 'Stuck · waiting for a reply'
  }
}

export function reason(halt: Halt): string {
  switch (halt.why) {
    case 'limited':
      return `Paused: the ${planName(halt.plan)} plan it runs on hit its limit. It tries again by itself at ${new Date(halt.until).toISOString().slice(Limits.SharedDrive.clockFrom, Limits.SharedDrive.clockTo)} UTC${halt.from === 'backoff' ? ', a backoff since the provider named no reset' : ''}.`
    case 'revoked':
      if (halt.plan === 'antigravity')
        return `Paused: this swarm runs only on its creator's Antigravity plan, and none is connected. It starts again on the plan within ${Limits.Drive.revokedReadMs / Limits.SharedDrive.minuteMs} minutes of [connecting it on ${ownAi}](${ownAi}), and never runs on credit.`
      return `Paused: the creator's ${planName(halt.plan)} plan is signed out. Reconnect it on /me/ai, or ride the swarm so it runs on credit.`
    case 'met':
      return 'Paused: the lead says the goal is met. Send a message to the AI to keep going.'
    case 'capped':
      return `Paused at the creator's cap of ${halt.cap} turns. The creator raises the cap to keep going.`
    case 'stuck':
      return halt.question
  }
}

export function plain(text: string) {
  return text.replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
}

export function connects(halt: Halt | null) {
  return halt?.why === 'revoked' && halt.plan === 'antigravity'
}

export function open(state: ItemState) {
  return state === 'open' || state === 'flying' || state === 'held'
}

export function hosts(crew: Crew) {
  return crew !== 'connected'
}

export function welcomes(crew: Crew) {
  return crew !== 'hosted'
}
