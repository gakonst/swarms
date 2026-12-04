import type { Detail, Plan, Summary } from '../shared/Api.ts'
import * as Drive from '../shared/Drive.ts'
import * as Limits from '../shared/Limits.ts'
import * as Setup from '../shared/Setup.ts'
import * as Status from '../shared/Status.ts'
import type * as Tree from '../shared/Tree.ts'
import { usd } from './format.ts'

export type Phase =
  'archived' | 'capped' | 'goal-met' | 'needs-money' | 'not-started' | 'paused' | 'plan-signed-out' | 'rate-limited' | 'starting' | 'stuck' | 'working'

export type Mood = 'done' | 'idle' | 'live' | 'money' | 'stuck'

export type Action = 'ai' | 'back' | 'connect' | 'lend' | 'own-ai' | 'traces' | 'unlend'

export type Now = {
  badge: string
  cta: { action: Action; label: string } | null
  detail: string | null
  headline: string
  mood: Mood
  phase: Phase
  runsOn: string
}

export type Brief = {
  badge: string
  mood: Mood
  phase: Phase
  short: string
}

export type Context = {
  archived?: boolean | undefined
  canSteer?: boolean | undefined
  me?: string | undefined
  ownAi?: boolean | undefined
  waiting?: number | undefined
}

const planNames: Record<Setup.Harness | Plan, string> = {
  antigravity: 'Gemini',
  claude: 'Claude',
  codex: 'OpenAI',
}

function clipped(text: string, limit: number) {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= limit) return flat
  return flat.slice(0, limit).trimEnd() + '…'
}

function queued(count: number) {
  if (count <= 0) return ''
  return count === 1 ? ' · 1 message queued for AI' : ' · ' + String(count) + ' messages queued for AI'
}

function clock(until: number) {
  return new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function clean(raw: string) {
  return Drive.plain(raw)
    .replace(/^(Paused|Stuck)(?:,\s*here's why)?:\s*/i, '')
    .replace(/\s*Reply in this thread[^.]*\.?/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function explainStuck(raw: string | null | undefined, waiting: ReturnType<typeof Status.waiting>) {
  if (waiting === 'tempo') return 'Waiting on Tempo network fee sponsor to resume.'
  if (waiting) return clean(raw || Status.outage(waiting, false))
  if (!raw) return 'Hit a snag and needs direction to continue.'
  if (/session became unusable|fresh sessions in the last/i.test(raw))
    return 'Stopped after repeated session crashes (daily restart limit). Send a message to the AI to restart it.'
  if (/treasury cannot cover|code storage|503/i.test(raw)) return 'Blocked on a tool error (Code Storage unavailable right now).'
  if (/exceed your account's monthly spend limit|rate limit|429/i.test(raw)) return 'The AI plan running this swarm hit its usage limit.'
  const cleaned = clean(raw)
  return cleaned ? clipped(cleaned, Limits.WebNow.headlineChars) : 'Hit a snag and needs direction to continue.'
}

export function runsOn(swarm: Pick<Detail, 'board' | 'lenders' | 'remaining' | 'setup'>) {
  const crew = swarm.board?.crew ?? 'both'
  if (crew === 'connected') {
    const count = (swarm.board?.peers ?? []).length
    return count === 1 ? '1 connected agent' : String(count) + ' connected agents'
  }
  const harness = swarm.setup?.harness ?? 'claude'
  const plan = planNames[harness]
  const lenders = swarm.lenders?.length ?? 0
  const left = Math.max(0, Number(swarm.remaining))
  const purse = left > 0 ? usd(swarm.remaining) + ' left' : 'Out of money'
  if (Setup.planned(swarm.setup)) return "Creator's " + plan + ' plan'
  if (lenders > 0) {
    const pool = lenders === 1 ? '1 ' + plan + ' plan' : String(lenders) + ' ' + plan + ' plans'
    return left > 0 ? pool + ' · ' + purse : pool + ' · $0 for tools'
  }
  return purse
}

export function summary(swarm: Summary, head?: Tree.Headline): Brief {
  const stood = Status.standing({ ...swarm, inFlight: head?.inFlight })
  const short = Setup.planned(swarm.setup) ? 'Plan' : Number(swarm.remaining) > 0 ? usd(swarm.remaining) : 'Out'
  if (stood.word === 'Stopped') return { badge: 'Archived', mood: 'idle', phase: 'archived', short }
  if (stood.word === 'Working') return { badge: 'Working', mood: 'live', phase: 'working', short }
  if (stood.word === 'Needs money') return { badge: 'Needs money', mood: 'money', phase: 'needs-money', short }
  if (stood.word === 'Stuck') return { badge: 'Stuck', mood: 'stuck', phase: 'stuck', short }
  if (stood.word === 'Paused') return { badge: 'Paused', mood: 'idle', phase: 'paused', short }
  if (stood.word === 'Not started') return { badge: 'Ready', mood: 'idle', phase: 'not-started', short }
  return { badge: 'Starting', mood: 'live', phase: 'starting', short }
}

export function describe(swarm: Detail, ctx: Context = {}): Now {
  const stood = Status.standing(swarm)
  const board = swarm.board
  const halt = board?.state === 'paused' ? board.halt : null
  const crew = board?.crew ?? 'both'
  const hosted = Drive.hosts(crew)
  const harness = swarm.setup?.harness ?? 'claude'
  const plan = planNames[harness]
  const lenders = swarm.lenders ?? []
  const me = ctx.me?.toLowerCase()
  const lending = !!me && lenders.some((one) => one.toLowerCase() === me)
  const canLend = hosted && swarm.form !== 'tree' && ctx.ownAi !== false && !Setup.planned(swarm.setup)
  const waiting = ctx.waiting ?? (board?.items ?? []).filter((item) => item.source === 'human' && item.state === 'open').length
  const tail = queued(waiting)
  const compute = runsOn(swarm)
  const raw = swarm.reason?.trim() || (halt?.why === 'stuck' ? halt.question.trim() : null) || null

  if (swarm.archivedAt || stood.word === 'Stopped') {
    return {
      badge: 'Archived',
      cta: null,
      detail: null,
      headline: 'This swarm is archived and read-only.',
      mood: 'idle',
      phase: 'archived',
      runsOn: compute,
    }
  }

  if (stood.word === 'Working') {
    const active = (board?.items ?? []).find((item) => item.state === 'flying' || item.state === 'held')
    const headline = active
      ? 'Working on #' + String(active.id) + ': ' + clipped(active.title, Limits.WebNow.titleChars)
      : 'AI is actively working on this swarm.'
    return {
      badge: 'Working',
      cta: { action: 'traces', label: 'Live trace' },
      detail: null,
      headline,
      mood: 'live',
      phase: 'working',
      runsOn: compute,
    }
  }

  if (stood.word === 'Needs money') {
    const left = Math.max(0, Number(swarm.remaining))
    const headline = (left <= 0 ? 'Out of money for machines and tools.' : 'Needs more money for its next step (' + usd(swarm.remaining) + ' left).') + tail
    const detail = raw && Status.starved(raw) && clean(raw) !== headline ? clean(raw) : null
    return {
      badge: 'Needs money',
      cta: hosted ? { action: 'back', label: 'Back from $1' } : { action: 'connect', label: 'Connect agent' },
      detail,
      headline,
      mood: 'money',
      phase: 'needs-money',
      runsOn: compute,
    }
  }

  if (halt?.why === 'limited') {
    const limitedPlan = planNames[halt.plan]
    const headline = limitedPlan + ' hit its usage limit — retries automatically at ' + clock(halt.until) + '.' + tail
    const cta: Now['cta'] = canLend
      ? lending
        ? { action: 'unlend', label: 'Take my ' + plan + ' back' }
        : { action: 'lend', label: 'Lend my ' + plan }
      : hosted
        ? { action: 'back', label: 'Back from $1' }
        : { action: 'connect', label: 'Connect agent' }
    return {
      badge: 'Rate limited',
      cta,
      detail: Drive.plain(Drive.reason(halt)),
      headline,
      mood: 'money',
      phase: 'rate-limited',
      runsOn: compute,
    }
  }

  if (halt?.why === 'revoked') {
    const revokedPlan = planNames[halt.plan]
    const headline = 'The ' + revokedPlan + ' plan running this swarm is disconnected.' + tail
    const cta: Now['cta'] =
      halt.plan === 'antigravity'
        ? { action: 'own-ai', label: 'Connect Gemini' }
        : canLend
          ? { action: 'lend', label: 'Lend my ' + plan }
          : hosted
            ? { action: 'back', label: 'Back from $1' }
            : null
    return {
      badge: 'Plan signed out',
      cta,
      detail: Drive.plain(Drive.reason(halt)),
      headline,
      mood: 'stuck',
      phase: 'plan-signed-out',
      runsOn: compute,
    }
  }

  if (halt?.why === 'met') {
    return {
      badge: 'Goal met',
      cta: ctx.canSteer !== false ? { action: 'ai', label: 'Give it a next task' } : null,
      detail: null,
      headline: 'The AI marked the goal complete. Send a task to keep going.' + tail,
      mood: 'done',
      phase: 'goal-met',
      runsOn: compute,
    }
  }

  if (halt?.why === 'capped') {
    return {
      badge: 'Turn cap',
      cta: null,
      detail: Drive.plain(Drive.reason(halt)),
      headline: 'Paused at its ' + String(halt.cap) + '-turn cap.' + tail,
      mood: 'money',
      phase: 'capped',
      runsOn: compute,
    }
  }

  if (stood.word === 'Stuck') {
    const held = Status.waiting(swarm)
    const summaryLine = explainStuck(raw, held)
    const headline = summaryLine + tail
    const detail = raw && clean(raw) !== summaryLine ? clean(raw) : null
    const rate = !!raw && /exceed your account's monthly spend limit|rate limit|429/i.test(raw)
    const cta: Now['cta'] =
      rate && canLend
        ? lending
          ? { action: 'unlend', label: 'Take my ' + plan + ' back' }
          : { action: 'lend', label: 'Lend my ' + plan }
        : ctx.canSteer !== false
          ? { action: 'ai', label: 'Tell AI what to try' }
          : canLend && !lenders.length
            ? { action: 'lend', label: 'Lend my ' + plan }
            : hosted
              ? { action: 'back', label: 'Back from $1' }
              : null
    return {
      badge: 'Stuck',
      cta,
      detail,
      headline,
      mood: 'stuck',
      phase: 'stuck',
      runsOn: compute,
    }
  }

  if (stood.word === 'Paused') {
    const connected = crew === 'connected'
    const body = connected
      ? 'Waiting for a connected agent to pick up work.'
      : raw
        ? clipped(clean(raw), Limits.WebNow.headlineChars)
        : 'Paused until the next task arrives.'
    const cta: Now['cta'] = connected
      ? { action: 'connect', label: 'Connect agent' }
      : ctx.canSteer !== false
        ? { action: 'ai', label: 'Tell AI what to try' }
        : null
    return {
      badge: 'Paused',
      cta,
      detail: raw && clean(raw) !== body ? clean(raw) : null,
      headline: body + tail,
      mood: 'idle',
      phase: 'paused',
      runsOn: compute,
    }
  }

  if (stood.word === 'Not started') {
    const connected = crew === 'connected'
    const headline = connected
      ? 'Not started yet. Connect your agent to pick up work.'
      : canLend
        ? 'Not started yet. Lend your ' + plan + ' plan or back from $1 to kick it off.'
        : 'Not started yet. Back from $1 to kick it off.'
    const cta: Now['cta'] = connected
      ? { action: 'connect', label: 'Connect agent' }
      : canLend
        ? { action: 'lend', label: 'Lend my ' + plan }
        : hosted
          ? { action: 'back', label: 'Back from $1' }
          : null
    return {
      badge: 'Ready',
      cta,
      detail: null,
      headline,
      mood: 'idle',
      phase: 'not-started',
      runsOn: compute,
    }
  }

  return {
    badge: 'Starting',
    cta: { action: 'traces', label: 'Live trace' },
    detail: null,
    headline: 'Spinning up the agent…' + tail,
    mood: 'live',
    phase: 'starting',
    runsOn: compute,
  }
}
