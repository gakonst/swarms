import * as Answer from './Answer.ts'
import type { Entry, Kind } from './Api.ts'
import * as Limits from './Limits.ts'

export type Row = { at: number; count: number; detail: string | null; entries: Entry[]; kind: Kind; seq: number; text: string; who: string | null }

export type Display = { badge: string | null; text: string }

export const guards = {
  filterLaneByWho: true,
}

export function matchesLane(who: string | undefined, entryWho: string | null, leadKey = 'agent'): boolean {
  if (!guards.filterLaneByWho || who === undefined) return true
  return who === leadKey ? entryWho === null : entryWho === who
}

const folded: ReadonlySet<Kind> = new Set(['error', 'output', 'status'])

const plumbing =
  /^(The agent has made no model call or tool call|The agent stopped with an error after spending|The agent's turn failed \d+ tries in a row|The agent's session was reset|The agent's session failed \d+ turns in a row|The swarm hit an error and will retry|The gateway did not|A model call failed|The run failed\.)/

const targetKeys = [
  'path',
  'file_path',
  'filepath',
  'file',
  'key',
  'cmd',
  'command',
  'query',
  'q',
  'url',
  'repo',
  'repository',
  'branch',
  'ref',
  'name',
  'title',
  'role',
  'target',
  'slug',
  'item',
  'id',
  'pattern',
  'message',
] as const

export function operator(entry: Pick<Entry, 'kind' | 'text'>) {
  return entry.kind === 'error' && plumbing.test(entry.text)
}

function clipLine(text: string, limit: number) {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > limit ? flat.slice(0, limit - 1) + '…' : flat
}

function unescapeJsonString(raw: string) {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (ch === '"') break
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]!
      if (next === 'n') out += '\n'
      else if (next === 'r') out += '\r'
      else if (next === 't') out += '\t'
      else if (next === '"' || next === '\\' || next === '/') out += next
      else out += next
      i += 1
      continue
    }
    out += ch
  }
  return out.replace(/…$/, '')
}

function extractCode(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const code = (parsed as Record<string, unknown>)['code']
      if (typeof code === 'string') return code
    }
    return null
  } catch {
    const partial = /^\{\s*"code"\s*:\s*"([\s\S]*)$/.exec(trimmed)
    return partial ? unescapeJsonString(partial[1] ?? '') : null
  }
}

function firstCodeLine(code: string) {
  const line = code
    .split('\n')
    .map((part) => part.trim())
    .find(
      (part) => part.length > 0 && part !== '{' && part !== '}' && part !== '});' && !part.startsWith('//') && !part.startsWith('/*') && !part.startsWith('*'),
    )
  return line ? clipLine(line, Limits.SharedTrail.headline) : 'JavaScript script'
}

function formatTarget(key: string, value: string) {
  const first =
    value
      .split('\n')
      .map((part) => part.trim())
      .find(Boolean) ?? ''
  if (!first) return null
  if (key === 'url') {
    try {
      const parsed = new URL(first)
      const tail = parsed.pathname === '/' ? '' : parsed.pathname
      return clipLine(parsed.host + tail, Limits.SharedTrail.headline)
    } catch {
      return clipLine(first, Limits.SharedTrail.headline)
    }
  }
  return clipLine(first, Limits.SharedTrail.headline)
}

function extractToolTarget(detail: string | null): string | null {
  if (!detail) return null
  const trimmed = detail.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    const fields = parsed as Record<string, unknown>
    for (const key of targetKeys) {
      const value = fields[key]
      if (typeof value === 'string' && value.trim()) return formatTarget(key, value)
      if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    }
    return null
  } catch {
    for (const key of targetKeys) {
      const found = new RegExp(`"${key}"\\s*:\\s*"([^"\\n\\r]+)`).exec(trimmed)
      if (found?.[1]) return formatTarget(key, unescapeJsonString(found[1]))
    }
    return null
  }
}

function why(detail: string | null) {
  if (!detail) return null
  try {
    const error = (JSON.parse(detail) as { error?: unknown } | null)?.error
    return typeof error === 'string' && error.trim() ? error.trim() : null
  } catch {
    return null
  }
}

function toolSaid(entry: Entry) {
  const text = entry.text
  const detailCode = extractCode(entry.detail)
  if (detailCode !== null) return `Exec · ${firstCodeLine(detailCode)}`
  if (text.startsWith('Ran a script:') || text === 'Ran a script') {
    const rest = text.startsWith('Ran a script:') ? text.slice('Ran a script:'.length).trim() : ''
    const code = extractCode(rest) ?? rest
    return code ? `Exec · ${firstCodeLine(code)}` : 'Exec · JavaScript script'
  }
  const textCode = extractCode(text)
  if (textCode !== null) return `Exec · ${firstCodeLine(textCode)}`
  const called = /^Called (\S+)(.*)$/.exec(text)
  if (called) {
    const target = extractToolTarget(entry.detail)
    if (target) {
      const name = called[1]!
      const suffix = called[2]?.trim() ?? ''
      return `${name} · ${target}${suffix ? ' ' + suffix : ''}`
    }
  }
  return text
}

function said(entry: Entry) {
  if (entry.kind === 'status') return Answer.spoken(entry.text)
  if (entry.kind === 'thinking') return entry.text.replace(/\*\*|__|`/g, '')
  if (entry.kind === 'tool') return toolSaid(entry)
  if (entry.kind !== 'error') return entry.text
  const reason = why(entry.detail)
  return reason ? `${entry.text.replace(/\.$/, '')}: ${reason}` : entry.text
}

export function display(row: Pick<Row, 'detail' | 'kind' | 'text'>): Display {
  if (row.kind !== 'tool') return { badge: null, text: row.text }
  if (row.text.startsWith('Exec · ')) return { badge: 'Exec', text: row.text.slice('Exec · '.length) }
  if (row.text.startsWith('$ ')) return { badge: '$', text: row.text.slice(2) }
  if (row.text.startsWith('Spawned a subagent: ')) return { badge: 'spawn', text: row.text.slice('Spawned a subagent: '.length) }
  if (row.text === 'Waiting on subagents') return { badge: 'wait', text: row.text }
  const dot = row.text.indexOf(' · ')
  if (dot > 0) return { badge: row.text.slice(0, dot), text: row.text.slice(dot + ' · '.length) }
  const called = /^Called (\S+)(.*)$/.exec(row.text)
  if (called) return { badge: called[1]!, text: called[2]?.trim() ?? '' }
  return { badge: 'tool', text: row.text }
}

export function rows(entries: readonly Entry[]) {
  const listed: Row[] = []
  const run = new Map<string, Row>()
  let kind: Kind | undefined
  for (const entry of entries) {
    if (operator(entry)) continue
    const text = said(entry)
    if (text === null) continue
    if (entry.kind !== kind) run.clear()
    kind = entry.kind
    const key = folded.has(kind) ? JSON.stringify([entry.who, text]) : undefined
    const same = key === undefined ? undefined : run.get(key)
    if (same) {
      same.at = entry.at
      same.entries.push(entry)
      same.count = same.entries.length
      same.detail = entry.detail
      continue
    }
    const row = { at: entry.at, count: 1, detail: entry.detail, entries: [entry], kind, seq: entry.seq, text, who: entry.who }
    if (key !== undefined) run.set(key, row)
    listed.push(row)
  }
  return listed
}

export function shown(row: Pick<Row, 'detail' | 'text'>) {
  if (!row.detail) return row.text
  try {
    const parsed = JSON.parse(row.detail) as unknown
    if (typeof parsed === 'string') return parsed || row.detail
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const fields = parsed as Record<string, unknown>
      const keys = Object.keys(fields)
      const code = fields['code']
      if (keys.length === 1 && typeof code === 'string' && code.trim()) return code
      const stdout = fields['stdout']
      if (
        typeof stdout === 'string' &&
        stdout.trim() &&
        keys.every((key) => key === 'stdout' || (key === 'stderr' && fields[key] === '') || (key === 'exitCode' && fields[key] === 0))
      )
        return stdout
    }
    const pretty = JSON.stringify(parsed, null, 2)
    return pretty.length > Limits.SharedTrace.detailChars ? row.detail : pretty
  } catch {
    return row.detail
  }
}
