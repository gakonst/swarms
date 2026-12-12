import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Branch, Entry, Lanes } from '../shared/Api.ts'
import * as Crew from '../shared/Crew.ts'
import * as Setup from '../shared/Setup.ts'
import * as Status from '../shared/Status.ts'
import * as Trace from '../shared/Trace.ts'
import * as Api from './api.ts'
import { seeded } from './boot.ts'
import * as Local from './local.ts'
import { Capped } from './capped.ts'
import { clock, day, spent } from './format.ts'
import { agent, speaker, useLive, useNow, useVisible, type Live } from './hooks.ts'
import * as Limits from '../shared/Limits.ts'

const first = Limits.WebTraces.first

const far = Limits.WebTraces.far

const keptLanes = new Capped<string, Kept>(Limits.WebCache.tracesMost)
const keptTips = new Capped<string, number>(Limits.WebCache.roomsMost)

function laneCacheKey(id: string, who: string) {
  return `${id}:${who}::`
}

export function prefetch(id: string, branches: readonly Branch[]) {
  const whos = [...new Set([agent, ...branches.filter((branch) => branch.parent === null && moving(branch.state)).map((branch) => branch.who)])]
  const missing = whos.filter((who) => !keptLanes.has(laneCacheKey(id, who)))
  if (!missing.length) return
  void Api.traces(id, missing, first)
    .then((batch) => {
      if (batch.last > (keptTips.get(id) ?? 0)) keptTips.set(id, batch.last)
      const now = Date.now()
      Local.put(`traces:${id}`, batch)
      for (const who of missing) {
        const entries = batch.lanes[who] ?? []
        keptLanes.set(laneCacheKey(id, who), { earlier: entries.length >= first, entries, freshAt: now, tip: batch.last })
      }
    })
    .catch(() => undefined)
}

const marks = {
  error: '!',
  funds: '$',
  machine: '▣',
  message: '❯',
  output: '↳',
  status: '·',
  steer: '➤',
  thinking: '∴',
  tool: '›',
} as const

function named(who: string | null) {
  return who ?? 'lead'
}

type Kept = { earlier: boolean; entries: readonly Entry[]; freshAt?: number | undefined; tip: number }

type Hub = { bump: (seq: number) => void; live: Live; on: (listen: (entry: Entry) => void) => () => void }

function Trail(props: {
  defer?: boolean | undefined
  following: boolean
  hub?: Hub | undefined
  id: string
  item?: number | undefined
  kept: Capped<string, Kept> | Map<string, Kept>
  lane?: boolean
  onCount?: ((count: number) => void) | undefined
  rev?: number | undefined
  stir: number
  turn?: number | undefined
  who: string | undefined
}) {
  const { id, item, onCount, turn, who } = props
  const cacheKey = `${id}:${who ?? ''}:${turn ?? ''}:${item ?? ''}`
  const scope = { ...(who === undefined ? {} : { who }), ...(turn === undefined ? {} : { turn }), ...(item === undefined ? {} : { item }) }
  const stepped = turn !== undefined || item !== undefined
  const localLane = !props.kept.has(cacheKey) && who !== undefined && !stepped ? Local.value<Lanes>(`traces:${id}`)?.lanes[who] : undefined
  const localTip = localLane ? (Local.value<Lanes>(`traces:${id}`)?.last ?? 0) : 0
  const held = props.kept.get(cacheKey) ?? (localLane ? { earlier: localLane.length >= first, entries: localLane, tip: localTip } : undefined)
  const [entries, setEntries] = useState<readonly Entry[] | undefined>(held?.entries)
  const [earlier, setEarlier] = useState(held?.earlier ?? false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<number>()
  const [tries, setTries] = useState(0)
  const [away, setAway] = useState(false)
  const now = useNow(Limits.Clock.minuteMs)
  const tip = useRef(held?.tip ?? 0)
  const box = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const anchor = useRef<number | undefined>(undefined)
  const filled = useRef(0)

  const merge = useCallback(
    (list: readonly Entry[]) => {
      for (const entry of list) tip.current = Math.max(tip.current, entry.seq)
      setEntries((held = []) => {
        const seen = new Set(held.map((entry) => entry.seq))
        const fresh = list.filter((entry) => entry.seq > 0 && !seen.has(entry.seq) && (who === undefined || speaker(entry.who) === who))
        return fresh.length ? [...held, ...fresh].sort((a, b) => a.seq - b.seq) : held
      })
    },
    [who],
  )

  useEffect(() => {
    let alive = true
    setFailed(false)
    const known = props.kept.get(cacheKey)
    if (known) {
      tip.current = Math.max(tip.current, known.tip)
      props.hub?.bump(known.tip)
      setEntries((current) => current ?? known.entries)
      setEarlier((current) => current || known.earlier)
      if ((props.rev !== undefined && props.rev > 0) || (known.freshAt && Date.now() - known.freshAt < Limits.WebTraces.freshMs)) return
      Api.feed(id, known.tip, scope)
        .then((page) => {
          if (!alive) return
          const nextTip = Math.max(page.last ?? 0, page.next)
          tip.current = Math.max(tip.current, nextTip)
          props.hub?.bump(nextTip)
          if (page.entries.length) merge(page.entries)
        })
        .catch(() => undefined)
      return () => {
        alive = false
      }
    }
    if (props.defer) return
    Api.feed(id, 0, { before: far, limit: first, ...scope })
      .then((page) => {
        if (!alive) return
        const nextTip = Math.max(page.last ?? 0, page.next)
        tip.current = Math.max(tip.current, nextTip)
        props.hub?.bump(nextTip)
        setEarlier(page.entries.length >= first)
        merge(page.entries)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [cacheKey, id, who, turn, item, tries, props.defer, props.rev])

  useEffect(() => {
    if (entries) props.kept.set(cacheKey, { earlier, entries, tip: tip.current })
  }, [cacheKey, entries, earlier])

  const loaded = entries !== undefined
  useEffect(() => {
    if (!props.stir || !loaded) return
    let alive = true
    Api.feed(id, tip.current, scope).then(
      (page) => alive && merge(page.entries),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [props.stir, loaded])

  const own = useLive(
    id,
    props.following && loaded && !props.hub,
    (entry) => {
      if (Trace.matchesLane(who, entry.who, agent)) merge([entry])
    },
    () => tip.current,
  )
  const hub = props.hub
  useEffect(
    () =>
      hub && loaded
        ? hub.on((entry) => {
            if (Trace.matchesLane(who, entry.who, agent)) merge([entry])
          })
        : undefined,
    [hub, loaded, merge, who],
  )
  const live = hub ? hub.live : own

  const back = useCallback(() => {
    const oldest = entries?.[0]?.seq
    if (busy || oldest === undefined) return
    setBusy(true)
    Api.feed(id, 0, { before: oldest, ...scope })
      .then(
        (page) => {
          const element = box.current
          anchor.current = element ? element.scrollHeight - element.scrollTop : undefined
          setEarlier(page.entries.length >= Limits.WebTraces.page)
          merge(page.entries)
        },
        () => undefined,
      )
      .finally(() => setBusy(false))
  }, [busy, entries, id, merge, turn, item, who])

  const rows = useMemo(() => Trace.rows(entries ?? []), [entries])

  useEffect(() => {
    if (loaded) onCount?.(rows.length)
  }, [loaded, onCount, rows.length])

  useEffect(() => {
    if (!loaded || busy || !earlier || rows.length >= Limits.WebTraces.filledRows || filled.current >= Limits.WebTraces.fills) return
    filled.current += 1
    back()
  }, [loaded, busy, earlier, rows.length])

  const streams =
    live.at === 'live'
      ? Object.entries(live.streams).filter(([name, stream]) => (who === undefined || name === who) && (stream.thinking || stream.text || stream.input))
      : []
  const writing = streams.map(([, stream]) => stream.thinking.length + stream.text.length + stream.input.length).join()

  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    if (anchor.current !== undefined) {
      element.scrollTop = element.scrollHeight - anchor.current
      anchor.current = undefined
    } else if (pinned.current) element.scrollTop = element.scrollHeight
  }, [rows, writing, open])

  const jump = () => {
    const element = box.current
    if (!element) return
    pinned.current = true
    setAway(false)
    element.scrollTop = element.scrollHeight
  }

  const hideWho = Boolean(props.lane || who !== undefined)
  return (
    <div className="traces-wrap" data-lane={hideWho || undefined}>
      <div
        aria-busy={!loaded && !failed}
        className="traces-box"
        onScroll={(event) => {
          const element = event.currentTarget
          const bottom = element.scrollHeight - element.scrollTop - element.clientHeight < Limits.WebTraces.pinnedPx
          pinned.current = bottom
          setAway(!bottom && element.scrollHeight > element.clientHeight + Limits.WebTraces.pinnedPx)
          if (earlier && !busy && element.scrollTop <= Limits.WebTraces.loadMorePx) back()
        }}
        ref={box}
      >
        {failed ? (
          <button className="traces-note" onClick={() => setTries((count) => count + 1)} type="button">
            Can't load the traces. Try again ↻
          </button>
        ) : !loaded ? (
          <p className="traces-note traces-loading" role="status">
            {stepped ? 'Loading steps…' : 'Loading traces…'}
          </p>
        ) : !rows.length && !streams.length ? (
          <p className="traces-note">
            {stepped
              ? props.following
                ? 'Nothing yet. Steps show up here as the AI takes them.'
                : 'No steps were kept.'
              : who === undefined
                ? 'Nothing yet. Every step the agents take shows up here.'
                : 'Nothing from this agent yet.'}
          </p>
        ) : null}
        {earlier && rows.length > 0 && (
          <button className="traces-earlier" disabled={busy} onClick={back} type="button">
            {busy ? 'Loading…' : 'Earlier'}
          </button>
        )}
        {rows.length > 0 && (
          <ol className="trace-rows">
            {rows.map((row, index) => {
              const shownRow = Trace.display(row)
              const prev = index > 0 ? rows[index - 1] : undefined
              const paired = row.kind === 'output' && prev?.kind === 'tool' && prev.who === row.who
              const expandable = Boolean(row.detail)
              const opened = open === row.seq
              return (
                <li data-detail={expandable || undefined} data-kind={row.kind} data-open={opened || undefined} data-paired={paired || undefined} key={row.seq}>
                  <button
                    aria-expanded={opened}
                    onClick={() => setOpen(opened ? undefined : row.seq)}
                    title={`${day(row.at, now)} ${clock(row.at)}`}
                    type="button"
                  >
                    <time>{clock(row.at).slice(0, Limits.WebTraces.clockChars)}</time>
                    {!hideWho && <b>{named(row.who)}</b>}
                    <i aria-hidden="true">{marks[row.kind]}</i>
                    <span className="trace-body">
                      {shownRow.badge && <code className="trace-badge">{shownRow.badge}</code>}
                      {shownRow.text && <span className="trace-text">{shownRow.text}</span>}
                    </span>
                    <span className="trace-tail">
                      {row.count > 1 && <em>×{row.count.toLocaleString('en-US')}</em>}
                      {expandable && (
                        <small aria-hidden="true" className="trace-chevron">
                          {opened ? '▾' : '▸'}
                        </small>
                      )}
                    </span>
                  </button>
                  {opened && <pre>{Trace.shown(row)}</pre>}
                </li>
              )
            })}
          </ol>
        )}
        {streams.map(([name, stream]) => (
          <p className="trace-live" data-channel={stream.thinking ? 'thinking' : stream.text ? 'text' : 'input'} key={name}>
            {!hideWho && <b>{name === agent ? 'lead' : name}</b>}
            <span>
              {stream.thinking || stream.text || stream.input}
              <i aria-hidden="true" className="trace-caret" />
            </span>
          </p>
        ))}
      </div>
      {away && rows.length > 0 && (
        <button className="traces-jump" onClick={jump} type="button">
          ↓ Latest
        </button>
      )}
    </div>
  )
}

export function state(word: Status.Word) {
  return word === 'Working' ? 'live' : word === 'Stuck' ? 'stalled' : 'idle'
}

type Lane = { key: string; spec: string | null; spent: string | null; state: Branch['state']; title: string; who: string }

function moving(state: Branch['state']) {
  return state === 'pending' || state === 'running'
}

function useHub(id: string, active: boolean, initialTip: number): Hub {
  const listeners = useRef(new Set<(entry: Entry) => void>()).current
  const tip = useRef(Math.max(initialTip, keptTips.get(id) ?? 0))
  const [ready, setReady] = useState(() => tip.current > 0)
  useEffect(() => {
    const known = Math.max(initialTip, keptTips.get(id) ?? 0)
    if (known > tip.current) tip.current = known
    if (tip.current > 0) setReady(true)
  }, [id, initialTip])
  const bump = useCallback(
    (seq: number) => {
      if (seq > tip.current) {
        tip.current = seq
        keptTips.set(id, seq)
      }
      setReady(true)
    },
    [id],
  )
  const live = useLive(
    id,
    active && ready,
    (entry) => {
      tip.current = Math.max(tip.current, entry.seq)
      keptTips.set(id, tip.current)
      for (const listen of listeners) listen(entry)
    },
    () => tip.current,
  )
  const on = useCallback(
    (listen: (entry: Entry) => void) => {
      listeners.add(listen)
      return () => {
        listeners.delete(listen)
      }
    },
    [listeners],
  )
  return useMemo(() => ({ bump, live, on }), [bump, live, on])
}

export function Traces(props: {
  branches: readonly Branch[] | undefined
  focus?: string
  id: string
  label?: string
  running: boolean
  setup?: Setup.Setup | null | undefined
  stir: number
  visible: boolean
  word: Status.Word
}) {
  const titleId = useId()
  const [selected, setSelected] = useState<string>(props.focus ?? agent)
  const [second, setSecond] = useState<string | undefined>(undefined)
  const [split, setSplit] = useState(false)
  const [finished, setFinished] = useState(false)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const bootLanes = useMemo(() => seeded<Lanes>(`traces:${props.id}`) ?? Local.value<Lanes>(`traces:${props.id}`), [props.id])
  const [batchRev, setBatchRev] = useState(0)
  const [batching, setBatching] = useState(false)
  const initialTip = useMemo(() => {
    if (bootLanes) {
      if (bootLanes.last > (keptTips.get(props.id) ?? 0)) keptTips.set(props.id, bootLanes.last)
      const freshAt = seeded<Lanes>(`traces:${props.id}`) ? Date.now() : undefined
      if (freshAt) Local.put(`traces:${props.id}`, bootLanes)
      for (const [who, entries] of Object.entries(bootLanes.lanes)) {
        const key = laneCacheKey(props.id, who)
        if (!keptLanes.has(key)) keptLanes.set(key, { earlier: entries.length >= first, entries, ...(freshAt ? { freshAt } : {}), tip: bootLanes.last })
      }
      return bootLanes.last
    }
    return keptTips.get(props.id) ?? 0
  }, [bootLanes, props.id])
  const shown = useVisible()
  const following = props.running && props.visible && shown
  const hub = useHub(props.id, following, initialTip)
  useEffect(() => {
    setSelected(props.focus ?? agent)
    setSecond(undefined)
    setSplit(false)
    setFinished(false)
    setCounts({})
  }, [props.id, props.focus])
  const crew = (props.branches ?? []).filter((branch) => branch.parent === null)
  const fallbackModel = props.setup?.model ?? Setup.fable
  const lane = (branch: Branch): Lane => ({
    key: 'branch:' + String(branch.id),
    spec: Setup.agentSpec(branch.model ?? fallbackModel, branch.thinking),
    spent: branch.spent,
    state: branch.state,
    title: Crew.title(branch),
    who: branch.who,
  })
  const lead: Lane = {
    key: 'lead',
    spec: Setup.agentSpec(fallbackModel),
    spent: null,
    state: props.running ? 'running' : 'completed',
    title: 'Lead',
    who: agent,
  }
  const active = crew.filter((branch) => moving(branch.state)).map(lane)
  const done = crew.filter((branch) => !moving(branch.state)).map(lane)
  const all = [lead, ...active, ...done]
  const tabs = [lead, ...active, ...(finished ? done : [])]
  const primary = all.find((item) => item.who === selected) ?? lead
  const pair = split
    ? (all.find((item) => item.who === second && item.who !== primary.who) ??
      active.find((item) => item.who !== primary.who) ??
      done.find((item) => item.who !== primary.who))
    : undefined
  const lanes = pair ? [primary, pair] : [primary]
  const layout = lanes.length > 1 ? 'split' : 'single'
  const canSplit = !props.focus && all.length > 1
  const wantedWhos = useMemo(() => [...new Set(lanes.map((item) => item.who))], [lanes.map((item) => item.who).join(',')])
  const wantedKey = wantedWhos.join(',')
  const missingBatch = wantedWhos.some((who) => !keptLanes.has(laneCacheKey(props.id, who)))
  useEffect(() => {
    const missing = wantedWhos.filter((who) => !keptLanes.has(laneCacheKey(props.id, who)))
    if (!missing.length) {
      setBatching(false)
      return
    }
    let alive = true
    setBatching(true)
    Api.traces(props.id, missing, first)
      .then((batch) => {
        if (!alive) return
        hub.bump(batch.last)
        const now = Date.now()
        Local.put(`traces:${props.id}`, batch)
        for (const who of missing) {
          const entries = batch.lanes[who] ?? []
          keptLanes.set(laneCacheKey(props.id, who), { earlier: entries.length >= first, entries, freshAt: now, tip: batch.last })
        }
        setBatching(false)
        setBatchRev((n) => n + 1)
      })
      .catch(() => {
        if (alive) setBatching(false)
      })
    return () => {
      alive = false
    }
  }, [props.id, wantedKey])
  const recordCount = useCallback((who: string, count: number) => {
    setCounts((current) => (current[who] === count ? current : { ...current, [who]: count }))
  }, [])
  const loadedCount = (who: string) => {
    if (counts[who] !== undefined) return counts[who]
    const cached = keptLanes.get(laneCacheKey(props.id, who))?.entries
    if (cached) return Trace.rows(cached).length
    const seededEntries = bootLanes?.lanes[who]
    return seededEntries ? Trace.rows(seededEntries).length : undefined
  }
  const pickTab = (who: string) => {
    if (!split) {
      setSelected(who)
      return
    }
    if (who === primary.who) return
    if (pair && who === pair.who) {
      setSelected(pair.who)
      setSecond(primary.who)
      return
    }
    setSecond(primary.who)
    setSelected(who)
  }
  return (
    <section aria-labelledby={titleId} className="traces" data-lanes={lanes.length} data-layout={layout}>
      <header className="traces-head">
        <div className="traces-title">
          <h2 id={titleId}>{pair ? `${primary.title} · ${pair.title}` : primary.title}</h2>
          <span className="traces-state" data-mood={props.label && /rate|rest|limit|wait|pause/i.test(props.label) ? 'stalled' : state(props.word)}>
            {props.label ?? Status.pill(props.word)}
          </span>
        </div>
        <div className="traces-controls">
          {!props.focus && done.length > 0 && (
            <button aria-pressed={finished} className="traces-toggle" data-quiet onClick={() => setFinished(!finished)} type="button">
              {finished ? 'Hide finished' : `Show ${done.length} finished`}
            </button>
          )}
          {canSplit && (
            <button
              aria-pressed={split}
              className="traces-toggle"
              onClick={() => {
                if (!split && !second) {
                  const other = active.find((item) => item.who !== primary.who) ?? done.find((item) => item.who !== primary.who)
                  if (other) setSecond(other.who)
                }
                setSplit(!split)
              }}
              type="button"
            >
              Split (2-up)
            </button>
          )}
        </div>
      </header>
      {!props.focus && tabs.length > 1 && (
        <nav aria-label="Threads" className="traces-who">
          {tabs.map((item) => {
            const isPrimary = item.who === primary.who
            const isSecondary = pair !== undefined && item.who === pair.who
            const count = loadedCount(item.who)
            return (
              <button
                aria-pressed={isPrimary || isSecondary}
                className="traces-tab"
                data-secondary={isSecondary || undefined}
                data-state={item.state}
                key={item.key}
                onClick={() => pickTab(item.who)}
                type="button"
              >
                <i aria-hidden="true" />
                <b>{item.title}</b>
                {item.spec && <span className="traces-tab-spec">{item.spec}</span>}
                {item.spent && Number(item.spent) > 0 && <em className="traces-tab-spent">{spent(item.spent)}</em>}
                {count !== undefined && count > 0 && <small className="traces-tab-count">{count}</small>}
              </button>
            )
          })}
        </nav>
      )}
      <div className="trace-lanes">
        {lanes.map((item) => {
          const count = loadedCount(item.who)
          return (
            <article className="trace-lane" data-state={item.state} key={item.key}>
              <header className="trace-lane-head">
                <i aria-hidden="true" />
                <b>{item.title}</b>
                {item.spec && <span className="trace-lane-spec">{item.spec}</span>}
                <span className="trace-lane-meta">
                  {item.spent && Number(item.spent) > 0 && <em>{spent(item.spent)}</em>}
                  {count !== undefined && count > 0 && <small>{count} steps</small>}
                  {pair && (
                    <button
                      className="trace-lane-focus"
                      onClick={() => {
                        setSelected(item.who)
                        setSplit(false)
                      }}
                      type="button"
                    >
                      Focus
                    </button>
                  )}
                </span>
              </header>
              <Trail
                defer={batching || missingBatch}
                following={following && moving(item.state)}
                hub={hub}
                id={props.id}
                kept={keptLanes}
                key={`${props.id}:${item.who}`}
                lane
                onCount={(next) => recordCount(item.who, next)}
                rev={batchRev}
                stir={props.stir}
                who={item.who}
              />
            </article>
          )
        })}
      </div>
    </section>
  )
}

export function Steps(props: { id: string; item: number; live: boolean }) {
  const shown = useVisible()
  return (
    <Trail following={props.live && shown} id={props.id} item={props.item} kept={keptLanes} key={`${props.id}:item:${props.item}`} stir={0} who={undefined} />
  )
}

export function AgentSteps(props: { id: string; live: boolean; who: string }) {
  const shown = useVisible()
  return <Trail following={props.live && shown} id={props.id} kept={keptLanes} key={`${props.id}:who:${props.who}`} stir={0} who={props.who} />
}

export function LiveSteps(props: { id: string; live: boolean }) {
  const shown = useVisible()
  return <Trail following={props.live && shown} id={props.id} kept={keptLanes} key={`${props.id}:live`} stir={0} who={undefined} />
}

export function Lead(props: {
  branches: readonly Branch[] | undefined
  id: string
  label?: string
  onClose: () => void
  running: boolean
  setup?: Setup.Setup | null | undefined
  stir: number
  word: Status.Word
}) {
  return (
    <aside aria-label="The AI's steps" className="chat-thread lead-thread">
      <header className="thread-head">
        <button aria-label="Close the AI's steps" className="thread-close" onClick={props.onClose} type="button">
          <span aria-hidden="true" className="thread-x">
            ×
          </span>
          <span aria-hidden="true" className="thread-back">
            ‹
          </span>
        </button>
        <p>
          <b>AI · lead</b>
          <span>Every step it takes, as it takes it</span>
        </p>
      </header>
      <div className="thread-body lead-thread-body">
        <Traces
          branches={props.branches}
          focus={agent}
          id={props.id}
          {...(props.label === undefined ? {} : { label: props.label })}
          running={props.running}
          setup={props.setup}
          stir={props.stir}
          visible
          word={props.word}
        />
      </div>
    </aside>
  )
}
