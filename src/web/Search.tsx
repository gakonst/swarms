import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Listing, Summary, TreeView } from '../shared/Api.ts'
import * as Fuzzy from '../shared/Fuzzy.ts'
import * as Nickname from '../shared/Nickname.ts'
import * as Prose from '../shared/Prose.ts'
import { cash } from './Branches.tsx'
import { MoneyChip } from './Chip.tsx'
import * as Api from './api.ts'
import { type Shape, shareTree, useShapes } from './channels.ts'
import * as Local from './local.ts'
import { useDialog } from './Overlay.tsx'
import { Link, navigate, prefetch, usePath } from './router.tsx'
import { channels } from './Shell.tsx'
import * as Wire from './wire.ts'
import * as Limits from '../shared/Limits.ts'

export type Found =
  | {
      at: 'problem'
      exact: boolean
      key: string
      marks: readonly number[]
      score: number
      swarm: Summary
      title: string
      to: string
      under: string
      underMarks: readonly number[]
    }
  | {
      at: 'thread'
      exact: boolean
      key: string
      marks: readonly number[]
      money: string
      score: number
      swarm: Summary
      title: string
      to: string
      under: string
      underMarks: readonly number[]
    }

const most = { problems: Limits.WebSearch.problems, rest: Limits.WebSearch.rest }

const reach = Limits.WebSearch.reach

function excerpt(text: string, marks: readonly number[]) {
  const first = marks[0] ?? 0
  const start = first > Limits.WebSearch.leadLeast ? text.lastIndexOf(' ', first - Limits.WebSearch.leadChars) + 1 : 0
  const end = Math.min(text.length, start + Limits.WebSearch.excerptChars)
  return {
    marks: marks.filter((at) => at >= start && at < end).map((at) => at - start),
    text: (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''),
    shift: start > 0 ? 1 : 0,
  }
}

function goalOf(swarm: Summary) {
  const goal = Prose.plain(Prose.line(swarm.goal)).slice(0, reach)
  return Fuzzy.same(goal, Prose.plain(swarm.title)) ? '' : goal
}

export function find(query: string, listing: Listing | undefined, shapes: readonly (readonly [string, Shape])[], seen: readonly string[] = []): Found[] {
  const swarms = channels(listing)
  const ask = query.trim()
  if (!ask) {
    const rank = (swarm: Summary) => (seen.includes(swarm.id) ? seen.indexOf(swarm.id) : swarm.archivedAt ? Infinity : seen.length)
    return swarms
      .filter((swarm) => !swarm.archivedAt || seen.includes(swarm.id))
      .map((swarm, index) => ({ index, swarm }))
      .sort((a, b) => rank(a.swarm) - rank(b.swarm) || a.index - b.index)
      .map(({ swarm }) => swarm)
      .slice(0, most.problems)
      .map((swarm) => ({
        at: 'problem',
        exact: true,
        key: swarm.id,
        marks: [],
        score: 0,
        swarm,
        title: Prose.plain(swarm.title),
        to: Nickname.path(swarm),
        under: goalOf(swarm),
        underMarks: [],
      }))
  }
  const problems: Found[] = []
  for (const swarm of swarms) {
    const title = Prose.plain(swarm.title)
    const goal = goalOf(swarm)
    const named = Fuzzy.match(ask, title)
    const path = Nickname.path(swarm)
    const offset = ask.startsWith('/') ? 0 : path.lastIndexOf('/') + 1
    const address = named?.exact ? undefined : Fuzzy.match(ask, path.slice(offset))
    const said = named?.exact || address?.exact ? undefined : Fuzzy.match(ask, goal)
    const hit = named?.exact ? named : address?.exact ? address : said?.exact ? said : (named ?? said)
    if (!hit) continue
    const shown =
      hit === address ? { marks: hit.marks, shift: offset, text: path } : hit === said ? excerpt(goal, hit.marks) : { marks: [], shift: 0, text: goal }
    problems.push({
      at: 'problem',
      exact: hit.exact,
      key: swarm.id,
      marks: hit === named ? hit.marks : [],
      score: (hit === said ? hit.score * Limits.WebSearch.saidWeight : hit.score) - (swarm.archivedAt ? Limits.WebSearch.archivedPenalty : 0),
      swarm,
      title,
      to: path,
      under: shown.text,
      underMarks: shown.marks.map((at) => at + shown.shift),
    })
  }
  const bySwarm = new Map(swarms.map((swarm) => [swarm.id, swarm]))
  const rest: Found[] = []
  for (const [id, shape] of shapes) {
    const swarm = bySwarm.get(id)
    if (!swarm) continue
    const base = Nickname.path(swarm)
    const under = Prose.plain(swarm.title)
    for (const thread of shape.threads) {
      const named = Prose.plain(thread.title)
      const found = Fuzzy.match(ask, named)
      if (found)
        rest.push({
          at: 'thread',
          exact: found.exact,
          key: `${id}/t/${thread.id}`,
          marks: found.marks,
          money: thread.money,
          score: found.score * Limits.WebSearch.threadWeight,
          swarm,
          title: named,
          to: `${base}/t/${thread.id}`,
          under,
          underMarks: [],
        })
    }
  }
  const strict = problems.some((each) => each.exact) || rest.some((each) => each.exact)
  const ranked = (list: Found[], cap: number) =>
    list
      .filter((each) => each.exact || !strict)
      .sort((a, b) => b.score - a.score)
      .slice(0, cap)
  return [...ranked(problems, most.problems), ...ranked(rest, most.rest)]
}

const gathered = new Set<string>([])

function gather(swarms: readonly Summary[], known: readonly (readonly [string, Shape])[]) {
  const held = new Set(known.map(([id]) => id))
  for (const swarm of swarms.filter((each) => !each.archivedAt).slice(0, most.problems)) {
    if (swarm.form !== 'tree' || held.has(swarm.id) || gathered.has(swarm.id)) continue
    gathered.add(swarm.id)
    const id = swarm.id
    const key = `tree:${id}`
    const kept = Local.fresh(key) ? Local.value<TreeView>(key) : undefined
    void (kept ? Promise.resolve(kept) : Local.load(key, () => Api.tree(id, { depth: 2 }))).then(
      (view) => shareTree(id, Object.fromEntries(view.nodes.map((node) => [node.id, node]))),
      () => gathered.delete(id),
    )
  }
}

function useFound(query: string, recent = false) {
  const list = Wire.useSwarms()
  const shapes = useShapes()
  const asking = query.trim().length > 0
  useEffect(() => {
    if (asking && list.data) gather(channels(list.data), shapes)
  }, [asking, list.data])
  return {
    error: list.error,
    found: useMemo(() => find(query, list.data, shapes, recent ? recentIds() : []), [query, list.data, shapes, recent]),
    listing: list.data,
  }
}

function Lit(props: { className: string; marks: readonly number[]; text: string }) {
  if (!props.marks.length) return <span className={props.className}>{props.text}</span>
  return (
    <span className={props.className}>
      {Fuzzy.spans(props.text, props.marks).map((part, index) => (part.lit ? <mark key={index}>{part.text}</mark> : part.text))}
    </span>
  )
}

function Row(props: { active: boolean; found: Found; id: string; onPoint: () => void }) {
  const found = props.found
  return (
    <li aria-selected={props.active} className="find-row" data-active={props.active || undefined} id={props.id} onPointerMove={props.onPoint} role="option">
      <Link className="find-link" data={{ 'data-at': found.at }} replace to={found.to}>
        <span className="find-text">
          <Lit className="find-title" marks={found.marks} text={found.title} />
          {(found.at === 'thread' || found.underMarks.length > 0) && <Lit className="find-under" marks={found.underMarks} text={found.under} />}
        </span>
        {found.swarm.archivedAt ? (
          <span className="find-under">Archived</span>
        ) : found.at === 'problem' ? (
          <MoneyChip swarm={found.swarm} />
        ) : (
          <span className="find-under">{cash(found.money)}</span>
        )}
      </Link>
    </li>
  )
}

function useCursor(found: readonly Found[], query: string) {
  const [active, setActive] = useState(0)
  useEffect(() => setActive(0), [query])
  const clamped = found.length ? Math.min(active, found.length - 1) : -1
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!found.length) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((clamped + step + found.length) % found.length)
    } else if (event.key === 'Enter') {
      const picked = found[clamped]
      if (!picked) return
      event.preventDefault()
      navigate(picked.to, { replace: true })
    }
  }
  useEffect(() => {
    const picked = found[clamped]
    if (picked) prefetch(picked.to)
  }, [found[clamped]?.to])
  return { active: clamped, keys, setActive }
}

function Results(props: { active: number; empty?: ReactNode; found: readonly Found[]; id: string; label: string; onPoint: (index: number) => void }) {
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
  }, [props.active])
  if (!props.found.length) return <>{props.empty}</>
  const split = props.found.findIndex((each) => each.at !== 'problem')
  return (
    <ol aria-label={props.label} className="find-list" id={props.id} ref={list} role="listbox">
      {props.found.map((found, index) => (
        <Fragmented first={index === split} key={found.key}>
          <Row active={index === props.active} found={found} id={`${props.id}-${index}`} onPoint={() => props.onPoint(index)} />
        </Fragmented>
      ))}
    </ol>
  )
}

function Fragmented(props: { children: ReactNode; first: boolean }) {
  return (
    <>
      {props.first && (
        <li aria-hidden="true" className="find-label" role="presentation">
          Threads
        </li>
      )}
      {props.children}
    </>
  )
}

const recentKey = 'swarms_recent'

function recentIds(): readonly string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(recentKey) ?? '[]')
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function remember(id: string) {
  const known = recentIds()
  if (known[0] === id) return
  try {
    localStorage.setItem(recentKey, JSON.stringify([id, ...known.filter((each) => each !== id)]))
  } catch {}
}

let opened = false

const openWatchers = new Set<() => void>([])

function watchOpen(listener: () => void) {
  openWatchers.add(listener)
  return () => {
    openWatchers.delete(listener)
  }
}

export function show(next: boolean) {
  if (opened === next) return
  opened = next
  for (const watcher of openWatchers) watcher()
}

export function useShortcut() {
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        if (event.defaultPrevented || event.isComposing || (!opened && document.querySelector('[aria-modal="true"]'))) return
        event.preventDefault()
        show(!opened)
      }
    }
    addEventListener('keydown', listener)
    return () => removeEventListener('keydown', listener)
  }, [])
  return useSyncExternalStore(
    watchOpen,
    () => opened,
    () => false,
  )
}

export function Palette() {
  const [query, setQuery] = useState('')
  const path = usePath()
  const { error, found: all, listing } = useFound(query, true)
  const found = useMemo(() => {
    const elsewhere = all.filter((each) => each.to !== path)
    return query.trim() || !elsewhere.length ? all : elsewhere
  }, [all, path, query])
  const cursor = useCursor(found, query)
  const id = useId()
  const card = useDialog(() => show(false))
  return (
    <div className="find-scrim" onPointerDown={(event) => event.target === event.currentTarget && show(false)}>
      <div aria-label="Search swarms" aria-modal="true" className="find" ref={card} role="dialog">
        <label className="find-field field">
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3 3" />
          </svg>
          <input
            aria-activedescendant={cursor.active >= 0 ? `${id}-${cursor.active}` : undefined}
            aria-autocomplete="list"
            aria-controls={found.length ? id : undefined}
            aria-expanded={found.length > 0}
            aria-label="Search swarms"
            autoComplete="off"
            enterKeyHint="go"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={cursor.keys}
            placeholder="Search swarms"
            role="combobox"
            spellCheck={false}
            type="search"
            value={query}
          />
          <button aria-label="Close search" className="find-close" onClick={() => show(false)} type="button">
            <kbd>esc</kbd>
            <span>Cancel</span>
          </button>
        </label>
        <Results
          active={cursor.active}
          empty={
            listing ? (
              <NoMatch query={query} />
            ) : (
              <p className="find-none" role="status">
                {error ? "Can't reach Swarms." : 'Loading swarms…'}
              </p>
            )
          }
          found={found}
          id={id}
          label={query.trim() ? 'Matches' : 'Swarms'}
          onPoint={cursor.setActive}
        />
      </div>
    </div>
  )
}

function NoMatch(props: { query: string }) {
  const asked = props.query.trim()
  return (
    <div className="find-none">
      <p>{asked ? 'Nothing matches.' : 'No swarms yet.'}</p>
      <Link className="btn btn-medium" replace to={asked ? `/new?q=${encodeURIComponent(asked)}` : '/new'}>
        Start a swarm
      </Link>
    </div>
  )
}

export function Opener(props: { className: string; children: ReactNode; label?: string }) {
  return (
    <button
      aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K Control+K"
      aria-label={props.label}
      className={props.className}
      onClick={() => show(true)}
      type="button"
    >
      {props.children}
    </button>
  )
}
