import type { Branch, Detail, Plan, PoolView, Summary } from '../shared/Api.ts'
import * as Drive from '../shared/Drive.ts'
import * as Prose from '../shared/Prose.ts'
import * as Limits from '../shared/Limits.ts'
import * as Setup from '../shared/Setup.ts'
import * as Status from '../shared/Status.ts'
import type * as Tree from '../shared/Tree.ts'
import { short, usd } from './format.ts'

export type Phase =
  'archived' | 'capped' | 'goal-met' | 'needs-money' | 'not-started' | 'paused' | 'plan-signed-out' | 'rate-limited' | 'starting' | 'stuck' | 'working'

export type Mood = 'done' | 'idle' | 'live' | 'money' | 'stuck'

export type Action = 'ai' | 'back' | 'connect' | 'lend' | 'own-ai' | 'traces' | 'unlend'

export type PoolSlot = {
  label: string
  rider: string
  state: 'active' | 'ready' | 'resting'
  until: number | null
}

export type Now = {
  badge: string
  cta: { action: Action; label: string } | null
  detail: string | null
  headline: string
  mood: Mood
  phase: Phase
  pool?: readonly PoolSlot[]
  runsOn: string
  secondaryCta?: { action: Action; label: string } | null
}

export type Brief = {
  badge: string
  mood: Mood
  phase: Phase
  short: string
}

export type Context = {
  agents?: readonly Branch[] | undefined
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

function poolView(swarm: { lenderPool?: PoolView }): PoolView | null {
  const view = swarm.lenderPool
  return view && Array.isArray(view.members) ? view : null
}

function buildPoolSlots(view: PoolView | null, me: string | undefined, now: number, running: boolean): PoolSlot[] {
  if (!view || !view.members.length) return []
  return view.members.map((member) => {
    const resting = member.resting !== null && member.resting > now
    const active = running && !resting && ((member.inFlight ?? 0) > 0 || (!!view.last && member.rider.toLowerCase() === view.last.toLowerCase()))
    const label = me && member.rider.toLowerCase() === me ? 'You' : short(member.rider)
    return {
      label,
      rider: member.rider,
      state: resting ? 'resting' : active ? 'active' : 'ready',
      until: resting ? member.resting : null,
    }
  })
}

function clean(raw: string) {
  const first =
    raw
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean) ?? raw
  const stripped = Prose.plain(Drive.plain(first))
    .replace(/^(Paused|Stuck)(?:,\s*here's why)?:\s*/i, '')
    .replace(/\s*Reply in this thread[^.]*\.?/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  return stripped ? stripped.charAt(0).toUpperCase() + stripped.slice(1) : stripped
}

function explainStuck(raw: string | null | undefined, waiting: ReturnType<typeof Status.waiting>, queuedCount: number, _until?: number) {
  if (waiting === 'tempo') return 'Waiting on Tempo network fee sponsor to resume.'
  if (waiting) return clean(raw || Status.outage(waiting, false))
  if (!raw) return 'Hit a snag and needs direction to continue.'
  if (/HTTP 402|billing_error|insufficient_funds|positive credit balance|cannot verify the active session|inference payment failed/i.test(raw))
    return clean(raw)
  if (/session became unusable|session crashed repeatedly|fresh sessions in the last/i.test(raw)) {
    return queuedCount > 0 ? 'Restarting session automatically for queued messages.' : 'Restarting fresh session automatically.'
  }
  if (/treasury cannot cover|code storage|503/i.test(raw)) return 'Blocked on a tool error (Code Storage unavailable right now).'
  if (/exceed your account's monthly spend limit|rate limit|429/i.test(raw)) return 'The AI plan running this swarm hit its usage limit.'
  const cleaned = clean(raw)
  return cleaned ? clipped(cleaned, Limits.WebNow.headlineChars) : 'Hit a snag and needs direction to continue.'
}

export function runsOn(swarm: Pick<Detail, 'board' | 'lenderPool' | 'lenders' | 'pool' | 'remaining' | 'setup' | 'spent' | 'why'>, now = Date.now()) {
  const crew = swarm.board?.crew ?? 'both'
  if (crew === 'connected') {
    const count = (swarm.board?.peers ?? []).length
    return count === 1 ? '1 connected agent' : String(count) + ' connected agents'
  }
  const harness = swarm.setup?.harness ?? 'claude'
  const plan = planNames[harness]
  const lenders = swarm.lenders?.length ?? 0
  const avail = Status.spendable(swarm)
  const left = Math.max(0, Number(avail))
  const purse = left > 0 ? usd(avail) + ' left' : 'Out of money'
  if (Setup.planned(swarm.setup)) return "Creator's " + plan + ' plan'
  const view = poolView(swarm)
  if (view && view.members.length > 0) {
    const total = view.members.length
    const ready = view.members.filter((member) => member.resting === null || member.resting <= now).length
    if (total > 1) {
      const summaryText = ready > 0 ? String(total) + ' accounts rotating (' + String(ready) + ' ready)' : 'All ' + String(total) + ' accounts resting'
      return left > 0 ? summaryText + ' · ' + purse : summaryText
    }
    const only = view.members[0]!
    if (only.resting !== null && only.resting > now) {
      const solo = '1 connected account (limit resets ' + clock(only.resting) + ')'
      return left > 0 ? solo + ' · ' + purse : solo
    }
    return left > 0 ? '1 connected account · ' + purse : '1 connected account · $0 for tools'
  }
  if (lenders > 0) {
    const pool = lenders === 1 ? '1 connected account' : String(lenders) + ' connected accounts'
    return left > 0 ? pool + ' · ' + purse : pool + ' · $0 for tools'
  }
  return purse
}

export function summary(swarm: Summary, head?: Tree.Headline): Brief {
  const stood = Status.standing({ ...swarm, inFlight: head?.inFlight })
  const avail = Status.spendable(swarm)
  const short = Setup.planned(swarm.setup) ? 'Plan' : Number(avail) > 0 ? usd(avail) : 'Out'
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
  const lenders = swarm.lenders ?? []
  const me = ctx.me?.toLowerCase()
  const lending = !!me && lenders.some((one) => one.toLowerCase() === me)
  const canLend = hosted && swarm.form !== 'tree' && ctx.ownAi !== false && !Setup.planned(swarm.setup)
  const waiting = ctx.waiting ?? (board?.items ?? []).filter((item) => item.source === 'human' && item.state === 'open').length
  const tail = queued(waiting)
  const now = Date.now()
  const poolSlots = buildPoolSlots(poolView(swarm), me, now, swarm.status === 'running')
  const poolField = poolSlots.length > 0 ? { pool: poolSlots } : {}
  const compute = runsOn(swarm, now)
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
    const reserveUsd = Number(Setup.reserve(swarm.setup)) / Limits.Boundless.microScale
    if (poolSlots.length > 0 && poolSlots.every((slot) => slot.state === 'resting' && slot.until !== null) && Number(Status.spendable(swarm)) < reserveUsd) {
      const earliest = Math.min(...poolSlots.map((slot) => slot.until!))
      const totalLenders = Math.max(lenders.length, poolSlots.length)
      const headline =
        totalLenders > 1
          ? 'All ' + String(totalLenders) + ' lent accounts hit their usage limits — earliest resets at ' + clock(earliest) + '.' + tail
          : 'Connected account hit its usage limit — resets at ' + clock(earliest) + '.' + tail
      const cta: Now['cta'] =
        !lending && canLend
          ? { action: 'lend', label: 'Lend your account to rotate' }
          : hosted
            ? { action: 'back', label: 'Back from $1' }
            : { action: 'connect', label: 'Connect agent' }
      const secondaryCta: Now['secondaryCta'] = lending && canLend ? { action: 'unlend', label: 'Stop lending your account' } : null
      return {
        badge: 'Rate limited',
        cta,
        detail: null,
        headline,
        mood: 'money',
        phase: 'rate-limited',
        ...poolField,
        runsOn: compute,
        secondaryCta,
      }
    }
    const active = (board?.items ?? []).find((item) => item.state === 'flying' || item.state === 'held')
    const activeCount = (board?.items ?? []).filter((item) => item.state === 'flying' || item.state === 'held').length
    const runningBranches = (ctx.agents ?? []).filter((branch) => branch.parent === null && (branch.state === 'running' || branch.state === 'pending')).length
    const queued = board?.counts.open ?? 0
    const leadOn = !!swarm.working
    const headline =
      active && activeCount > 1
        ? String(activeCount) + ' threads running' + (queued > 0 ? ' · ' + String(queued) + ' queued' : '')
        : active
          ? 'Working on #' + String(active.id) + ': ' + clipped(Prose.plain(active.title), Limits.WebNow.titleChars)
          : runningBranches > 0 && leadOn
            ? 'Lead AI + ' + String(runningBranches) + (runningBranches === 1 ? ' subagent' : ' subagents') + ' working'
            : runningBranches > 0
              ? String(runningBranches) + (runningBranches === 1 ? ' subagent' : ' subagents') + ' working'
              : 'Lead AI working'
    return {
      badge: 'Working',
      cta: { action: 'traces', label: 'Live trace' },
      detail: null,
      headline,
      mood: 'live',
      phase: 'working',
      ...poolField,
      runsOn: compute,
    }
  }

  if (stood.word === 'Needs money') {
    if (poolSlots.length > 0 && poolSlots.every((slot) => slot.state === 'resting' && slot.until !== null)) {
      const earliest = Math.min(...poolSlots.map((slot) => slot.until!))
      const totalLenders = Math.max(lenders.length, poolSlots.length)
      const headline =
        totalLenders > 1
          ? 'All ' + String(totalLenders) + ' lent accounts hit their usage limits — earliest resets at ' + clock(earliest) + '.' + tail
          : 'Connected account hit its usage limit — resets at ' + clock(earliest) + '.' + tail
      const cta: Now['cta'] =
        !lending && canLend
          ? { action: 'lend', label: 'Lend your account to rotate' }
          : hosted
            ? { action: 'back', label: 'Back from $1' }
            : { action: 'connect', label: 'Connect agent' }
      const secondaryCta: Now['secondaryCta'] = lending && canLend ? { action: 'unlend', label: 'Stop lending your account' } : null
      return {
        badge: 'Rate limited',
        cta,
        detail: null,
        headline,
        mood: 'money',
        phase: 'rate-limited',
        ...poolField,
        runsOn: compute,
        secondaryCta,
      }
    }
    const spendable = Status.spendable(swarm)
    const left = Math.max(0, Number(spendable))
    const headline = (left <= 0 ? 'No spendable funds in the swarm wallet.' : 'Needs more money for its next step (' + usd(spendable) + ' spendable).') + tail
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
    const avail = Status.spendable(swarm)
    const left = Math.max(0, Number(avail))
    const totalLenders = Math.max(lenders.length, poolSlots.length)
    const headline =
      totalLenders > 1
        ? 'All ' + String(totalLenders) + ' lent accounts hit their usage limits — earliest resets at ' + clock(halt.until) + '.' + tail
        : limitedPlan +
          ' hit its usage limit — resets at ' +
          clock(halt.until) +
          '. Add another ' +
          limitedPlan +
          ' plan to rotate past limits' +
          (left > 0 ? ' or it will fall back to ' + usd(avail) : ', or back from $1') +
          '.' +
          tail
    const cta: Now['cta'] =
      !lending && canLend
        ? { action: 'lend', label: 'Lend your account to rotate' }
        : hosted
          ? { action: 'back', label: 'Back from $1' }
          : { action: 'connect', label: 'Connect agent' }
    const secondaryCta: Now['secondaryCta'] = lending && canLend ? { action: 'unlend', label: 'Stop lending your account' } : null
    return {
      badge: 'Rate limited',
      cta,
      detail: Drive.plain(Drive.reason(halt)),
      headline,
      mood: 'money',
      phase: 'rate-limited',
      ...poolField,
      runsOn: compute,
      secondaryCta,
    }
  }

  if (halt?.why === 'revoked') {
    const revokedPlan = planNames[halt.plan]
    const headline = 'The ' + revokedPlan + ' plan running this swarm is disconnected.' + tail
    const cta: Now['cta'] =
      halt.plan === 'antigravity'
        ? { action: 'own-ai', label: 'Connect Gemini' }
        : canLend
          ? { action: 'lend', label: 'Lend your account' }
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
    const retryAt = halt?.why === 'stuck' ? halt.until : undefined
    const summaryLine = explainStuck(raw, held, waiting, retryAt)
    const headline = summaryLine + tail
    const detail = raw && clean(raw) !== summaryLine ? clean(raw) : null
    const rate = !!raw && /exceed your account's monthly spend limit|rate limit|429/i.test(raw)
    const cta: Now['cta'] =
      rate && canLend
        ? lending
          ? hosted
            ? { action: 'back', label: 'Back from $1' }
            : { action: 'connect', label: 'Connect agent' }
          : { action: 'lend', label: 'Lend your account to rotate' }
        : ctx.canSteer !== false
          ? { action: 'ai', label: 'Tell AI what to try' }
          : canLend && !lenders.length
            ? { action: 'lend', label: 'Lend your account' }
            : hosted
              ? { action: 'back', label: 'Back from $1' }
              : null
    const secondaryCta: Now['secondaryCta'] = rate && canLend && lending ? { action: 'unlend', label: 'Stop lending your account' } : null
    return {
      badge: 'Stuck',
      cta,
      detail,
      headline,
      mood: 'stuck',
      phase: 'stuck',
      ...poolField,
      runsOn: compute,
      ...(secondaryCta ? { secondaryCta } : {}),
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
        ? 'Not started yet. Lend your account or back from $1 to kick it off.'
        : 'Not started yet. Back from $1 to kick it off.'
    const cta: Now['cta'] = connected
      ? { action: 'connect', label: 'Connect agent' }
      : canLend
        ? { action: 'lend', label: 'Lend your account' }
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
    ...poolField,
    runsOn: compute,
  }
}
