import * as Turns from './Turns.ts'
import * as Repo from './Repo.ts'
import type { Failure, Hand, Live } from '../shared/Api.ts'
import {
  type Buffers,
  type Crew,
  type Thinking,
  appended,
  clip,
  crew,
  narrate,
  output,
  placed,
  redact,
  spoken,
  subagent,
  thought,
  tool,
} from '../shared/Trail.ts'
import * as Runtime from './Runtime.ts'
import * as Store from './Store.ts'
import * as Relay from './Relay.ts'
import * as Clock from './Clock.ts'
import * as Money from './Money.ts'
import * as Cursor from './machines/Cursor.ts'
import * as Leader from './machines/Lead.ts'
import * as Provider from './Provider.ts'
import type { Lead, Swarm, Turning } from './Swarm.ts'
import * as Limits from '../shared/Limits.ts'

export function frame(block: string) {
  const lines = block.split('\n')
  const data = lines
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trimStart())
    .join('\n')
  if (!data) return undefined
  return { data, live: lines.some((line) => /^event:\s*live$/.test(line)) }
}

function streamed(who: string | null, type: string | undefined, payload: Record<string, unknown>): Live[] {
  const text = typeof payload['text'] === 'string' ? redact(payload['text']) : ''
  const offset = typeof payload['offset'] === 'number' ? payload['offset'] : null
  if (type === 'assistant.delta') return [{ channel: 'text', delta: text, item: String(payload['item_id'] ?? ''), offset, type: 'delta', who }]
  if (type === 'reasoning.summary.delta')
    return [
      { channel: 'thinking', delta: text, item: `reasoning:${String(payload['item_id'] ?? payload['model_call_index'] ?? '')}`, offset, type: 'delta', who },
    ]
  if (type === 'tool.input.delta') return [{ channel: 'input', delta: text, item: String(payload['call_id'] ?? ''), offset, type: 'delta', who }]
  return []
}

function cues(payload: Record<string, unknown>): Cue[] {
  const said = `${tool(payload)} ${typeof payload['arguments'] === 'string' ? payload['arguments'] : JSON.stringify(payload['arguments'] ?? {})}`
  return [
    ...(/git_create|git_commit|git_remote|git push|nanoversion|\/api\/r\/|\/v1\/write|\/v1\/land|\bnv\s+(?:write|land|push|commit)/.test(said)
      ? (['git'] as const)
      : []),
    ...(/kv_set|bucket_put/.test(said) && said.includes('artifacts/') ? (['artifacts'] as const) : []),
    ...(/compute_create|compute_hand|compute_terminate/.test(said) ? (['hands'] as const) : []),
  ]
}

export type Cue = 'artifacts' | 'credit' | 'git' | 'hands' | 'turn'

export type Stream = { fails: number; state: 'streaming' } | { retry: number; state: 'polling' }

export const streaming: Stream = { fails: 0, state: 'streaming' }

export const guards = { activeSignals: true, again: true, stall: true, twice: true }

const streamFails = Limits.Follow.streamFails

const fallbackMs = Limits.Follow.fallbackMs

export const cueMs = Limits.Follow.cueMs

const spacingMs = Limits.Follow.spacingMs

const lendingMs = Limits.Follow.lendingMs

export async function follow(self: Swarm, row: Store.Row, run: Turning) {
  const agent = self.agent()
  if (!agent) return Turns.finish(self, row, run, { error: 'The agent is gone.', request_id: run.turn, status: 'failed' })

  let ended = false
  let down = false
  const stream = self.stream
  const tried = stream.state === 'streaming' || (guards.again && Date.now() >= stream.retry)
  const window = tried ? await listen(self, row, agent, run) : undefined
  if (window) {
    self.stream = streaming
    ended = window.ended
  } else {
    if (tried)
      self.stream =
        stream.state === 'streaming' && guards.twice && stream.fails + 1 < streamFails
          ? { fails: stream.fails + 1, state: 'streaming' }
          : { retry: Date.now() + Clock.minuteMs, state: 'polling' }
    let cursor = agent.cursor
    for (let page = 0; page < Limits.Follow.eventPages; page++) {
      const read = await Runtime.events(self.env, row.id, agent.id, cursor)
      if (!read.ok) {
        down = read.status >= Limits.Http.failed
        break
      }
      const page = Cursor.fresh(read.value.events, cursor)
      for (const event of page.events) ended = digest(self, event, run.turn) || ended
      const next = Math.max(page.cursor, read.value.next_cursor)
      if (next !== cursor && !Leader.patch(self.kv, agent.id, { cursor: next })) break
      cursor = next
      await Turns.progressed(self)
      if (!read.value.has_more) break
    }
  }

  const short = ended ? undefined : starved(self)
  if (short) {
    await Runtime.cancel(self.env, row.id, agent.id, run.turn).catch(() => undefined)
    return Turns.finish(self, row, run, { error: short, request_id: run.turn, status: 'failed' })
  }

  const now = Date.now()
  if (!ended) stalled(self, now)
  if (!window && !ended && now - self.checked < Clock.refreshMs) return now + Clock.followMs

  self.checked = now
  const plan = window
    ? planned(self, now)
    : { ...Money.everything, artifacts: now - (self.kv.get<number>('shelvedAt') ?? 0) >= Clock.shelfMs, git: true, turn: true }
  const refreshing = plan.credit || plan.hands
  const reported = ended ? self.reported : undefined
  self.reported = undefined
  const [report] = await Promise.all([
    reported ? ({ ok: true, value: reported } as const) : ended || plan.turn ? Runtime.turn(self.env, row.id, agent.id, run.turn) : undefined,
    refreshing ? Money.refresh(self, row, plan) : undefined,
    plan.git ? Repo.watch(self, row) : undefined,
    plan.artifacts ? self.publish(row.id) : undefined,
  ])
  if (report?.ok && !['queued', 'running'].includes(report.value.status)) return Turns.finish(self, row, run, report.value)
  if (report && !report.ok && report.status !== Limits.Http.unauthorized && report.status < Limits.Http.failed)
    return Turns.finish(self, row, run, { error: report.detail, request_id: run.turn, status: 'failed' })
  const until = await Turns.lease(self, run)
  if ((self.flights?.size ?? 0) > 0 && guards.activeSignals) {
    const beat = Date.now()
    if (beat > (self.kv.get<number>('advanced') ?? 0)) self.kv.put('advanced', beat)
    await Turns.progressed(self)
  } else if (guards.stall && until !== undefined && Date.now() >= until) {
    const failing = down || (!!report && !report.ok && report.status >= Limits.Http.failed)
    const idle = Math.round((Date.now() - Turns.progress(self, run).progressed) / Limits.Clock.minuteMs)
    const detail = !failing ? '' : !report || report.ok ? ': its events did not load' : `: ${report.detail}`
    await Runtime.cancel(self.env, row.id, agent.id, run.turn).catch(() => undefined)
    return Turns.finish(self, row, run, {
      error: `The agent made no model call or tool call for ${idle} minutes${detail}, so the swarm stopped the turn to start another.`,
      request_id: run.turn,
      status: 'failed',
    })
  }
  return window ? Date.now() : now + Clock.followMs
}

export async function listen(self: Swarm, row: Store.Row, agent: Lead, run: Turning): Promise<{ ended: boolean } | undefined> {
  const stop = new AbortController()
  const opened = Date.now()
  let closing = Math.max(until(self, opened), opened + Clock.refreshMs)
  const timer = setTimeout(() => stop.abort(), Math.min(closing - opened, Limits.Timer.ceilMs))
  self.window = { close: (at) => (closing = Math.min(closing, Math.max(at, opened + Clock.refreshMs))), stop }
  let ended = false
  let cursor = agent.cursor
  try {
    const response = await Runtime.stream(self.env, row.id, agent.id, cursor, stop.signal).catch(() => undefined)
    if (!response?.ok || !response.body) {
      await response?.body?.cancel().catch(() => undefined)
      return undefined
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    for (let _chunk = 0; _chunk < Limits.Loop.pagesMost; _chunk++) {
      const read = await reader.read().catch(() => undefined)
      if (!read || read.done) {
        await reader.cancel().catch(() => undefined)
        if (stop.signal.aborted || ended) return { ended }
        return Date.now() - opened < Clock.refreshMs / 2 ? undefined : { ended }
      }
      buffer += read.value
      const blocks = buffer.split('\n\n')
      buffer = blocks.pop() ?? ''
      for (const block of blocks) {
        const found = frame(block)
        if (!found) continue
        const event = parsed(found.data)
        if (!event) continue
        if (!found.live && Cursor.fresh([event], cursor).events.length === 0) continue
        if (found.live) {
          const liveDeltas = deltas(self, event, agent.id)
          if (liveDeltas.length > 0 && guards.activeSignals) {
            const beat = Date.now()
            if (beat > (self.kv.get<number>('advanced') ?? 0)) self.kv.put('advanced', beat)
          }
          for (const delta of liveDeltas) {
            if (delta.type === 'delta' && delta.channel === 'thinking') pondered(self, delta.who, delta.item, delta.offset, delta.delta)
            Relay.relay(self, delta)
          }
          continue
        }
        ended = digest(self, event, run.turn) || ended
        cursor = Math.max(cursor, event.seq)
      }
      const kept = Leader.read(self.kv)
      if (kept?.id !== agent.id) {
        stop.abort()
        return { ended }
      }
      if (cursor !== kept.cursor) Leader.patch(self.kv, agent.id, { cursor })
      await Turns.progressed(self)
      if (ended || Date.now() >= closing) stop.abort()
    }
  } finally {
    clearTimeout(timer)
    if (self.window?.stop === stop) self.window = undefined
  }
}

function json(data: string): unknown {
  try {
    return JSON.parse(data)
  } catch {
    return undefined
  }
}

export function parsed(data: string): Runtime.Event | undefined {
  const event = json(data)
  if (typeof event === 'object' && event !== null && !Array.isArray(event)) return event as Runtime.Event
  console.warn(JSON.stringify({ skipped: clip(data, Limits.Follow.messageChars) }))
  return undefined
}

export function deltas(self: Swarm, event: Runtime.Event, agent: string): Live[] {
  const outer = event.event
  if (!outer || outer.source === undefined) return []
  if (outer.source === 'subagent') {
    const update = outer.update as { event?: { payload?: Record<string, unknown>; type?: string }; id?: unknown; type?: string } | undefined
    if (update?.type !== 'event') return []
    const who = crewed(self).names[`${outer.root_session_id ?? agent}:${String(update.id)}`] ?? `subagent ${String(update.id)}`
    return streamed(who, update.event?.type, update.event?.payload ?? {})
  }
  return streamed(null, outer.event?.type, outer.event?.payload ?? {})
}

export function due(self: Swarm, cue: Cue, every: number, now: number) {
  const last = self.polled.get(cue) ?? 0
  const cued = self.cues.get(cue)
  const hit = (cued !== undefined && cued > last && now - cued >= cueMs && now - last >= spacingMs) || now - last >= every
  if (hit) self.polled.set(cue, now)
  return hit
}

export function cued(self: Swarm, cue: Cue, since: number) {
  return (self.cues.get(cue) ?? 0) > since || self.born > since
}

function every(self: Swarm, now: number): Record<Cue, number> {
  const lent = (self.kv.get<Hand[]>('hands') ?? []).length > 0 || now - (self.kv.get<number>('issued') ?? 0) < lendingMs
  return {
    artifacts: fallbackMs,
    credit: self.listened() ? Clock.minuteMs : fallbackMs,
    git: fallbackMs,
    hands: lent ? Clock.minuteMs : fallbackMs,
    turn: fallbackMs,
  }
}

export function handsDue(self: Swarm, now: number) {
  return due(self, 'hands', every(self, now).hands, now)
}

export function planned(self: Swarm, now: number) {
  const intervals = every(self, now)
  return {
    artifacts: due(self, 'artifacts', intervals.artifacts, now),
    credit: due(self, 'credit', intervals.credit, now),
    git: due(self, 'git', intervals.git, now),
    hands: due(self, 'hands', intervals.hands, now),
    turn: due(self, 'turn', intervals.turn, now),
  }
}

export function until(self: Swarm, now: number) {
  let next = now + fallbackMs
  for (const [cue, interval] of Object.entries(every(self, now)) as [Cue, number][]) {
    const last = self.polled.get(cue) ?? 0
    const at = self.cues.get(cue)
    next = Math.min(next, last + interval, at !== undefined && at > last ? Math.max(at + cueMs, last + spacingMs) : Infinity)
  }
  return next
}

export function digest(self: Swarm, event: Runtime.Event, turn: string) {
  const outer = event.event
  if (!outer) return false
  if (outer.source === undefined) {
    if (outer.type !== 'result' || event.request_id !== turn) return false
    const result = outer as Record<string, unknown>
    if (typeof result['status'] === 'string') self.reported = { ...result, request_id: turn, status: result['status'] } as Runtime.Report
    Relay.ended(self)
    return true
  }

  const at = event.created_at ?? Date.now()
  if (outer.source === 'subagent' && outer.update) {
    const known = crewed(self)
    const found = subagent(buffers(self), known, outer.root_session_id ?? self.agent()?.id ?? 'session', outer.update)
    if (!found) return false
    const update = outer.update as { event?: { payload?: Record<string, unknown>; type?: string }; type?: string }
    if (update.type !== 'event') self.kv.put('crew', known)
    if (update.type === 'added' || update.type === 'status' || update.type === 'completion') {
      self.branched = Date.now()
      self.changed('branches')
    }
    if (update.type === 'event') {
      advanced(self, update.event?.type, at)
      provided(self, found.who, update.event?.type, update.event?.payload ?? {})
      if (update.event?.type === 'tool.call') for (const found of cues(update.event.payload ?? {})) self.cue(found)
      for (const delta of streamed(found.who, update.event?.type, update.event?.payload ?? {})) Relay.relay(self, delta)
    }
    for (const step of found.steps) self.log(step.kind, step.text, step.detail, { at, event: event.seq, ms: step.ms, who: found.who })
    return false
  }

  const inner = outer.event
  advanced(self, inner?.type, at)
  refused(self, inner?.type, inner?.payload ?? {}, at)
  provided(self, null, inner?.type, inner?.payload ?? {})
  if (inner?.type === 'tool.call') for (const found of cues(inner.payload ?? {})) self.cue(found)
  for (const delta of streamed(null, inner?.type, inner?.payload ?? {})) Relay.relay(self, delta)
  record(self, null, inner?.type, inner?.payload ?? {}, event.seq, at)
  return false
}

const progress = new Set(['assistant.message', 'model.call.completed', 'run.completed', 'tool.result'])

const activeProgress = new Set(['model.call.started', 'reasoning.summary', 'tool.call'])

export function advanced(self: Swarm, type: string | undefined, at: number) {
  if (type === undefined || (!progress.has(type) && !(guards.activeSignals && activeProgress.has(type)))) return
  if (at > (self.kv.get<number>('advanced') ?? 0)) self.kv.put('advanced', at)
}

const unpaidMost = Limits.Follow.unpaidMost

export function failure(error: string, at: number): Failure {
  const [, route, status, stream, detail] = /^(\w+) (?:HTTPS? request was rejected with )?(?:HTTP (\d{3})|stream error (\w+)):?\s*([\s\S]*)$/.exec(error) ?? []
  const body = detail ?? error
  const parsed = (() => {
    try {
      return JSON.parse(body) as { code?: unknown; detail?: unknown; error?: { message?: unknown; type?: unknown }; message?: unknown }
    } catch {
      return undefined
    }
  })()
  const message = [parsed?.error?.message, parsed?.detail, parsed?.message].find((value): value is string => typeof value === 'string') ?? body
  const code = [parsed?.error?.type, parsed?.code, stream].find((value): value is string => typeof value === 'string') ?? null
  return { at, code, message: clip(redact(message), Limits.Follow.messageChars), route: route ?? 'model', status: status ? Number(status) : null }
}

export function recalled(self: Swarm): Failure | null {
  const kept = self.kv.get<Failure | null>('failure')
  if (kept !== undefined) return kept
  const rows = self.ctx.storage.sql
    .exec<{ at: number; detail: string }>(
      "SELECT at, detail FROM feed WHERE kind = 'error' AND text LIKE 'A model call failed%' AND detail IS NOT NULL ORDER BY seq DESC LIMIT 20",
    )
    .toArray()
  const found = rows
    .map((row) => ({
      at: Number(row.at),
      error: (() => {
        try {
          return (JSON.parse(row.detail) as { error?: unknown }).error
        } catch {
          return undefined
        }
      })(),
    }))
    .find((row) => typeof row.error === 'string' && row.error !== 'the turn was cancelled')
  const value = found ? failure(found.error as string, found.at) : null
  self.kv.put('failure', value)
  return value
}

export function refused(self: Swarm, type: string | undefined, payload: Record<string, unknown>, at = Date.now()) {
  const error = payload['error']
  if (type === 'model.call.failed' && typeof error === 'string' && error !== 'the turn was cancelled') self.kv.put('failure', failure(error, at))
  if (type === 'model.call.failed' && typeof error === 'string' && Turns.broke(error))
    self.kv.put('unpaid', { count: (self.kv.get<{ count: number }>('unpaid')?.count ?? 0) + 1, error: error.slice(0, Limits.Follow.unpaidChars) })
  else if (type !== undefined && progress.has(type)) {
    if (self.kv.get('unpaid') !== undefined) self.kv.delete('unpaid')
    if (self.kv.get('failure') !== null) self.kv.put('failure', null)
  }
}

export function provided(self: Swarm, _who: string | null, type: string | undefined, payload: Record<string, unknown>) {
  if (type !== 'tool.result') return
  const name = tool(payload)
  if (!Provider.machine(name)) return
  const failed = payload['status'] !== 'completed'
  const seen = Provider.found(name, output(payload['result']), failed)
  const held = self.kv.get<Provider.Seen>('provider')
  if (seen) self.kv.put('provider', Provider.next(held, name, seen))
  else if (!failed && held !== undefined) self.kv.delete('provider')
}

export function starved(self: Swarm) {
  const held = self.kv.get<{ count: number; error: string }>('unpaid')
  if (held && (held.count >= unpaidMost || Turns.sponsorless(held.error))) return held.error
  const down = self.kv.get<Provider.Seen>('provider')
  return Provider.decisive(down) ? down.message : undefined
}

export function stalled(self: Swarm, now: number) {
  const working = self.working()
  if (!working?.stalled || working.progressed === undefined) return
  if (self.kv.get<number>('stallNoted') === working.progressed) return
  self.kv.put('stallNoted', working.progressed)
  const minutes = Math.round((now - working.progressed) / Limits.Clock.minuteMs)
  console.warn(JSON.stringify({ stalled: self.kv.get<string>('id'), minutes, restartsAfter: Math.round(Turns.leaseMs / Limits.Clock.minuteMs) }))
}

export function record(self: Swarm, who: string | null, type: string | undefined, payload: Record<string, unknown>, event: number, at: number) {
  for (const found of narrate(buffers(self), who, type, payload)) self.log(found.kind, found.text, found.detail, { at, event, ms: found.ms, who })
}

function pondering(who: string | null) {
  return who === null ? 'thinking' : `thinking:${who}`
}

export function buffers(self: Swarm): Buffers {
  return {
    add: (who, text) => {
      const held = spoken(self.kv.get<Thinking | string>(pondering(who)))
      const next = appended(held, text)
      if (next !== held) self.kv.put(pondering(who), next)
    },
    take: (who) => {
      const text = spoken(self.kv.get<Thinking | string>(pondering(who)))
      self.kv.delete(pondering(who))
      return text
    },
  }
}

export function pondered(self: Swarm, who: string | null, item: string, offset: number | null, text: string) {
  const held = self.kv.get<Thinking | string>(pondering(who))
  const next = placed(held, item, offset, text)
  if (next !== held) self.kv.put(pondering(who), next)
}

export function flush(self: Swarm) {
  const speakers = [null, ...[...self.kv.list({ prefix: 'thinking:' })].map(([name]) => name.slice('thinking:'.length))]
  for (const who of speakers) {
    const thinking = buffers(self).take(who).trim()
    if (thinking) self.log('thinking', clip(thinking, thought), null, { who })
  }
}

export function crewed(self: Swarm): Crew {
  const kept = self.kv.get<unknown>('crew')
  const current = kept && typeof kept === 'object' && 'ended' in kept && 'names' in kept ? (kept as Crew) : crew()
  const listed = self.ctx.storage.kv.get<{ agent?: string; list?: readonly Runtime.Subagent[] }>('subagents')
  if (listed?.agent && listed.list?.length) {
    const counts = new Map<string, number>()
    for (const branch of listed.list) {
      const base = branch.role.trim() || `subagent ${branch.agent_id}`
      counts.set(base, (counts.get(base) ?? 0) + 1)
    }
    for (const branch of listed.list) {
      const key = `${listed.agent}:${branch.agent_id}`
      if (current.names[key]) continue
      const base = branch.role.trim() || `subagent ${branch.agent_id}`
      current.names[key] = (counts.get(base) ?? 0) > 1 ? `${base} #${branch.agent_id}` : base
    }
  }
  return current
}
