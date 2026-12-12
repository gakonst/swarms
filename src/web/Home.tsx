import { type KeyboardEvent, lazy, type ReactNode, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Config, Hall, Listing, Said, Summary, Thought } from '../shared/Api.ts'
import * as Ask from '../shared/Ask.ts'
import * as Limits from '../shared/Limits.ts'
import * as Mention from '../shared/Mention.ts'
import * as Nickname from '../shared/Nickname.ts'
import type { Problem } from '../shared/ResearchBrief.ts'
import * as Setup from '../shared/Setup.ts'
import * as Status from '../shared/Status.ts'
import * as Topic from '../shared/Topic.ts'
import type * as Tree from '../shared/Tree.ts'
import * as Api from './api.ts'
import { here, seeded } from './boot.ts'
import { cash, doing, Faces } from './Branches.tsx'
import { lead } from './Card.tsx'
import { type Cell, Spiral } from './Field.tsx'
import { ago } from './format.ts'
import { message, useNow, usePoll, useVisible, useWallet } from './hooks.ts'
import { Inline, Markdown } from './Markdown.tsx'
import { code } from './pay.ts'
import { open as openProblems, problems } from './research.ts'
import { Avatar, tint } from './Room.tsx'
import { href, Link, navigate, useQuery } from './router.tsx'
import { Account, channels, Mark, swarmStatus } from './Shell.tsx'
import { SignIn } from './SignIn.tsx'
import { Username } from './Username.tsx'
import * as Wallet from './wallet.ts'
import * as Wire from './wire.ts'
import './home.css'

const filters = [
  ['open', 'All'],
  ['running', 'Working now'],
  ['money', 'Needs money'],
  ['waiting', 'No backers yet'],
] as const

type Filter = (typeof filters)[number][0]

const aliases: Record<string, Filter> = { fuel: 'money', live: 'running', new: 'waiting' }

const least = 1

type Doing = { at: number; text: string }

const internalPath = /(`?)\/(?:workspace|w|tmp|var\/tmp|private\/tmp|sandbox|root|home\/[^/\s`]+|Users\/[^/\s`]+)(?:\/[^\s`'"()[\]{}<>,;]+)*\/?(`?)/g

const hashSegment = /^(?:[a-z][a-z0-9_-]*-)?[0-9a-f]{6,}$/i

function humanPath(raw: string) {
  const parts = raw.replace(/\/+$/, '').split('/').filter(Boolean)
  const drop = parts[0] === 'home' || parts[0] === 'Users' || parts[0] === 'var' || parts[0] === 'private' ? 2 : 1
  const rest = parts.slice(drop)
  const kept = rest.filter((part, index) => !(hashSegment.test(part) && index < rest.length - 1))
  if (!kept.length || (kept.length === 1 && hashSegment.test(kept[0]!))) return 'the workspace'
  return kept.slice(-2).join('/')
}

function cleanPaths(text: string) {
  return text
    .replace(internalPath, (match, open: string, close: string) => {
      const inner = match.slice(open.length, close.length ? -close.length : undefined)
      const trailing = /[.:;!?]+$/.exec(inner)?.[0] ?? ''
      const body = trailing ? inner.slice(0, -trailing.length) : inner
      const label = humanPath(body)
      return open && close ? open + label + close + trailing : label + trailing
    })
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function previewOf(swarm: Summary) {
  const source = swarm.answer?.text ? cleanPaths(swarm.answer.text) : swarm.goal ? cleanPaths(swarm.goal) : ''
  if (!source) return null
  const split = Topic.splitTitle(source)
  if (!split.title) return source
  if (!split.detail) return split.title
  const joiner = /[.!?…]$/.test(split.title) ? ' ' : ' — '
  return split.title + joiner + split.detail.replace(/\s+/g, ' ').trim()
}

function asked() {
  const query = here().searchParams
  const raw = query.get('filter') ?? ''
  return filters.some(([key]) => key === raw) ? (raw as Filter) : (aliases[raw] ?? 'open')
}

function keep(filter: Filter) {
  history.replaceState(history.state, '', href(`/ideas${filter === 'open' ? '' : `?filter=${filter}`}`))
}

export function stood(swarm: Summary, head: Tree.Headline | undefined) {
  return Status.standing({ ...swarm, inFlight: head?.inFlight })
}

export function live(swarm: Summary, head: Tree.Headline | undefined) {
  return stood(swarm, head).word === 'Working'
}

export function board(listing: Listing | undefined) {
  return (listing?.swarms ?? [])
    .filter((swarm) => !Status.test(swarm) && Number(swarm.balance) >= least)
    .sort((a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt) || Number(b.balance) - Number(a.balance) || b.updatedAt - a.updatedAt)
}

export function sown(swarm: Summary, head: Tree.Headline | undefined): Record<Cell, number> {
  const balance = Math.max(0, Number(swarm.balance))
  const count = Math.round(Math.min(Limits.WebHome.cellsMost, Limits.WebHome.cellsLeast + Limits.WebHome.cellsPerRoot * Math.sqrt(balance)))
  if (head) {
    const nodes = Math.max(1, head.proven + head.deadEnds + head.inFlight + head.frontier)
    const proven = Math.round((count * head.proven) / nodes)
    const dead = Math.round((count * head.deadEnds) / nodes)
    const flight = Math.min(count - proven - dead, head.inFlight, Limits.WebHome.flightMost)
    return { dead, flight, open: count - proven - dead - flight, proven, spent: 0 }
  }
  const spent = balance > 0 ? Math.round(count * Math.min(1, Math.max(0, Number(swarm.spent)) / balance)) : 0
  const flight = live(swarm, head) ? Math.min(count - spent, Math.max(1, Math.min(Limits.WebHome.flightMost, swarm.machines))) : 0
  return { dead: 0, flight, open: count - spent - flight, proven: 0, spent }
}

function useDoing(swarms: readonly Summary[]) {
  const [found, setFound] = useState<Readonly<Record<string, Doing>>>({})
  const key = swarms.map((swarm) => `${swarm.id}:${swarm.updatedAt}`).join()
  useEffect(() => {
    let alive = true
    for (const swarm of swarms)
      Api.tree(swarm.id, { depth: Limits.WebHome.depth })
        .then((view) => {
          const latest = view.nodes.flatMap((node) => doing(node) ?? []).sort((a, b) => b.at - a.at)[0]
          if (alive && latest) setFound((kept) => ({ ...kept, [swarm.id]: latest }))
        })
        .catch(() => {})
    return () => {
      alive = false
    }
  }, [key])
  return found
}

function told(swarm: Summary, head: Tree.Headline | undefined, said: Doing | undefined): Doing | null {
  if (said) return said
  if (head) return { at: head.lastProvenAt ?? swarm.updatedAt, text: `${head.proven} proven · ${head.inFlight} in flight` }
  return swarm.answer && !swarm.answer.done ? { at: swarm.answer.at, text: cleanPaths(lead(swarm.answer.text, swarm.title)) } : null
}

function Activity(props: { doing: Doing | undefined; head: Tree.Headline | undefined; now: number; swarm: Summary }) {
  const swarm = props.swarm
  const word = stood(swarm, props.head).word
  if (word !== 'Working')
    return (
      <span className="lot-line" data-word={word}>
        {props.head?.proven && word !== 'Stopped' ? `${props.head.proven} proven` : Status.badge(swarm, word) + ' · ' + Status.money(swarm)}
      </span>
    )
  const said = told(swarm, props.head, props.doing)
  return (
    <span className="lot-line" data-live="true">
      <Inline text={said?.text || 'Working now'} />
      <time>{ago(said?.at ?? swarm.updatedAt, props.now)}</time>
    </span>
  )
}

function Lot(props: { doing: Doing | undefined; funders: readonly Tree.Funder[]; head: Tree.Headline | undefined; now: number; swarm: Summary }) {
  const swarm = props.swarm
  const working = live(swarm, props.head)
  return (
    <li className="limb lot" data-old={!!swarm.archivedAt || undefined} data-status={working ? 'in flight' : undefined}>
      <Link className="lot-link" to={Nickname.path(swarm)}>
        <Spiral cells={sown(swarm, props.head)} id={swarm.id} live={working} />
        <Inline className="lot-title" text={swarm.title} />
        <span className="lot-money">{cash(swarm.balance)}</span>
        <span className="lot-faces">
          <Faces funders={props.funders} riders={swarm.contributors} />
        </span>
        <Activity doing={props.doing} head={props.head} now={props.now} swarm={swarm} />
      </Link>
    </li>
  )
}

export function Go() {
  return (
    <ol className="go">
      <li>
        <Link to="/new">
          <b>[1]</b>
          <span>Start a swarm</span>
        </Link>
      </li>
      <li>
        <Link to="/ideas">
          <b>[2]</b>
          <span>Ride a swarm</span>
        </Link>
      </li>
    </ol>
  )
}

function Seed(props: { problem: Problem }) {
  const problem = props.problem
  return (
    <li className="limb lot" data-idea="true">
      <Link className="lot-link" to={Nickname.usable(problem.id) ? `/${problem.id}` : `/new?q=${problem.id}`}>
        <Spiral cells={{ dead: 0, flight: 0, open: Limits.WebHome.openCells, proven: 0, spent: 0 }} id={problem.id} live={false} />
        <Inline className="lot-title" text={problem.label} />
        <span className="lot-line">
          <Inline text={problem.hint} />
        </span>
      </Link>
    </li>
  )
}

export function Join() {
  const list = Wire.useSwarms()
  const now = useNow(Limits.Web.halfMinuteMs)
  const [filter, setFilter] = useState<Filter>(asked)
  const heads = list.data?.heads ?? {}
  const items = board(list.data)
  const free = list.data ? openProblems(list.data.swarms) : list.error ? [...problems] : []
  const fit = (key: Filter, swarm: Summary) =>
    key === 'open' ||
    (key === 'running'
      ? live(swarm, heads[swarm.id])
      : key === 'money' && !swarm.archivedAt && !live(swarm, heads[swarm.id]) && Status.word(swarm) === 'Needs money')
  const swarms = items.filter((swarm) => fit(filter, swarm))
  const ideas = filter === 'open' || filter === 'waiting' ? free : []
  const count = (key: Filter) =>
    (key === 'waiting' ? 0 : items.filter((swarm) => fit(key, swarm)).length) + (key === 'open' || key === 'waiting' ? free.length : 0)
  const said = useDoing(swarms.filter((swarm) => swarm.form === 'tree' && live(swarm, heads[swarm.id])))
  const choose = (next: Filter) => {
    setFilter(next)
    keep(next)
  }

  return (
    <div className="page browse">
      <header className="browse-head">
        <h1>Swarms</h1>
        <div aria-label="Show" className="chips" role="tablist">
          {filters
            .filter(([key]) => key === 'open' || key === filter || !list.data || count(key) > 0)
            .map(([key, label]) => (
              <button aria-selected={filter === key} className="chip" key={key} onClick={() => choose(key)} role="tab" type="button">
                {key === 'running' && list.data && count(key) > 0 && <i className="live-dot" />}
                {label}
                <span className="chip-count">{list.data ? count(key) : ''}</span>
              </button>
            ))}
        </div>
      </header>
      {list.error && !list.data ? (
        <button className="world-empty" onClick={() => location.reload()} type="button">
          <span>Can't reach Swarms.</span>
          <b>Tap to try again ↻</b>
        </button>
      ) : list.data && swarms.length + ideas.length === 0 ? (
        <Link className="world-empty" to="/new">
          <span>{filter === 'running' ? 'Nothing is working right now.' : filter === 'money' ? 'Every swarm has money.' : 'Nothing here yet.'}</span>
          <b>Start a swarm →</b>
        </Link>
      ) : (
        <ol className="limbs lots" data-loading={!list.data}>
          {swarms.map((swarm) => (
            <Lot doing={said[swarm.id]} funders={list.data?.funders?.[swarm.id] ?? []} head={heads[swarm.id]} key={swarm.id} now={now} swarm={swarm} />
          ))}
          {ideas.map((problem) => (
            <Seed key={problem.id} problem={problem} />
          ))}
          <li className="limb limb-propose">
            <Link to="/new">
              <i aria-hidden="true">+</i>Start a swarm<span>$1+</span>
            </Link>
          </li>
        </ol>
      )}
    </div>
  )
}

type Mine =
  | { at: number; client: string; state: 'sending'; text: string }
  | { at: number; client: string; id: number; state: 'sent'; text: string }
  | { at: number; client: string; error: string; naming: boolean; state: 'failed'; text: string }
  | { at: number; client: string; state: 'local'; text: string }

type Thinking = { at: 'thinking' } | { at: 'thought'; thought: Thought } | { at: 'failed'; error: string }

type Turn = { kind: 'mine'; mine: Mine } | { ask: Ask.Ask; at: number; client: string; kind: 'reply'; said: string; signedOut: boolean; thinking: Thinking }

type Heard = { mark: number | undefined; messages: readonly Said[]; names: Readonly<Record<string, string>> }

type Opening = { at: 'closed' } | { ask: string; at: 'start' } | { at: 'sign-in' }

const StartSheet = lazy(() => import('./New.tsx').then((module) => ({ default: module.StartSheet })))

function merged(list: readonly Said[], more: readonly Said[]) {
  if (!more.length) return list
  const byId = new Map(list.map((item) => [item.id, item]))
  for (const item of more) byId.set(item.id, item)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

function useHall() {
  const [heard, setHeard] = useState<Heard>(() => {
    const seed = seeded<Hall>('general')
    return { mark: seed ? (seed.messages.at(-1)?.id ?? 0) : undefined, messages: seed?.messages ?? [], names: seed?.names ?? {} }
  })
  const [wired, setWired] = useState(false)
  const visible = useVisible()
  const last = useRef(heard.messages.at(-1)?.id ?? 0)
  useEffect(() => {
    last.current = heard.messages.at(-1)?.id ?? 0
  }, [heard.messages])
  const load = useCallback(async () => {
    const after = last.current
    const read = await Api.general(after ? { after } : {}).catch(() => undefined)
    if (!read) return
    setHeard((current) => {
      const messages = merged(after ? current.messages : [], read.messages)
      return { mark: current.mark ?? messages.at(-1)?.id ?? 0, messages, names: { ...current.names, ...read.names } }
    })
  }, [])
  useEffect(() => {
    if (!seeded<Hall>('general')) void load()
    return Api.hall((event) => {
      if (event.type === 'open' || event.type === 'closed') setWired(event.type === 'open')
      if (event.type === 'welcome') void load()
      if (event.type === 'said') {
        const author = event.message.author
        setHeard((current) => ({
          ...current,
          messages: merged(current.messages, [event.message]),
          names: author ? { ...current.names, [author]: event.name } : current.names,
        }))
      }
    })
  }, [load])
  useEffect(() => {
    if (wired || !visible) return
    const timer = setInterval(() => void load(), Limits.Client.generalPollMs)
    return () => clearInterval(timer)
  }, [wired, visible, load])
  const heardOwn = useCallback((message: Said, name: string) => {
    setHeard((current) => ({
      ...current,
      messages: merged(current.messages, [message]),
      names: message.author ? { ...current.names, [message.author]: name } : current.names,
    }))
  }, [])
  return [heard, heardOwn] as const
}

function Bot(props: { children: ReactNode }) {
  return (
    <li className="home-msg" data-bot="true">
      <span aria-hidden="true" className="avatar avatar-ai">
        ✦
      </span>
      <div className="home-col">
        <p className="home-who">
          <b>Swarms</b>
        </p>
        {props.children}
      </div>
    </li>
  )
}

function Person(props: { address: string; failed?: string | undefined; name: string; sending?: boolean; text: string }) {
  return (
    <li className="home-msg" data-sending={props.sending || undefined}>
      <Avatar address={props.address} handle={props.name.replace(/^@/, '')} />
      <div className="home-col">
        <p className="home-who">
          <b style={{ color: tint(props.address) }}>{props.name}</b>
        </p>
        <div className="home-text">
          <Markdown compact text={props.text} />
        </div>
        {props.failed && (
          <p className="home-meta home-failed" role="alert">
            {props.failed}
          </p>
        )}
      </div>
    </li>
  )
}

function useCard(swarm: Summary, head: Tree.Headline | undefined) {
  const top = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (swarm.form !== 'agent' || !top.current) return
    if (typeof IntersectionObserver === 'undefined') return setVisible(true)
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting))
    observer.observe(top.current)
    return () => observer.disconnect()
  }, [swarm.form])
  const [detail, reload] = usePoll(() => Api.swarm(swarm.id, false), null, swarm.id, visible)
  const current = detail.data && detail.data.updatedAt >= swarm.updatedAt ? detail.data : undefined
  useEffect(() => {
    if (visible && detail.data && !current) reload()
  }, [visible, swarm.updatedAt, reload])
  return { counts: current?.board?.counts, state: swarmStatus(swarm, current, head), top }
}

function Found(props: { head: Tree.Headline | undefined; swarm: Summary }) {
  const swarm = props.swarm
  const { counts, state, top } = useCard(swarm, props.head)
  const tally = props.head ? Ask.tally(props.head.proven, props.head.deadEnds) : counts ? Ask.tally(counts.done, counts.dead) : undefined
  return (
    <Link className="home-card" to={Nickname.path(swarm)}>
      <span className="home-card-top" ref={top}>
        <Inline className="home-card-name" text={swarm.title} />
        <span className="home-pill" data-tone={state.tone}>
          <i aria-hidden="true" className="home-pill-dot" />
          {state.badge}
        </span>
      </span>
      <span className="home-meta home-card-meta">
        {state.accounts && <span>{state.accounts}</span>}
        {tally && <span>{tally}</span>}
      </span>
    </Link>
  )
}

function LiveCard(props: { head: Tree.Headline | undefined; swarm: Summary }) {
  const swarm = props.swarm
  const { counts, state, top } = useCard(swarm, props.head)
  const doneCount = props.head ? props.head.proven : counts?.done
  const model = Setup.shortModel(swarm.setup?.model)
  const riders = swarm.contributors > 0 ? String(swarm.contributors) + (swarm.contributors === 1 ? ' rider' : ' riders') : null
  const preview = previewOf(swarm)
  const footer = [model, riders, state.accounts, doneCount && doneCount > 0 ? String(doneCount) + ' done' : null].filter(Boolean)
  return (
    <Link className="home-live-card" to={Nickname.path(swarm)}>
      <span className="home-live-top" ref={top}>
        <Inline className="home-live-title" text={swarm.title} />
        <span className="home-pill" data-tone={state.tone}>
          <i aria-hidden="true" className="home-pill-dot" />
          {state.badge}
        </span>
      </span>
      {preview && (
        <span className="home-live-said">
          <Inline text={preview} />
        </span>
      )}
      {footer.length > 0 && (
        <span className="home-live-foot">
          {footer.map((item, index) => (
            <span className="home-live-stat" key={item}>
              {index > 0 && (
                <i aria-hidden="true" className="home-live-sep">
                  ·
                </i>
              )}
              {item}
            </span>
          ))}
        </span>
      )}
    </Link>
  )
}

function Ideas(props: { ideas: readonly Problem[]; onStart: (ask: string) => void }) {
  return (
    <div className="home-chips">
      {props.ideas.map((idea) => (
        <button className="home-chip" key={idea.id} onClick={() => props.onStart(idea.title)} type="button">
          {idea.label}
        </button>
      ))}
    </div>
  )
}

function quoted(text: string) {
  const line = text.trim().replace(/\s+/g, ' ')
  return line.length > Limits.WebHome.quoteChars ? line.slice(0, Limits.WebHome.quoteChars).trimEnd() + '…' : line
}

function Answered(props: { ask: Ask.Ask; listing: Listing | undefined; onStart: (ask: string) => void; said: string; thought: Thought }) {
  const heads = props.listing?.heads ?? {}
  const byId = new Map((props.listing?.swarms ?? []).map((swarm) => [swarm.id, swarm]))
  const found = props.thought.matches.flatMap((id) => byId.get(id) ?? [])
  return (
    <>
      <p className="home-text">{props.thought.reply}</p>
      {found.length > 0 && (
        <div className="home-cards">
          {found.map((swarm) => (
            <Found head={heads[swarm.id]} key={swarm.id} swarm={swarm} />
          ))}
        </div>
      )}
      {props.thought.ideas.length > 0 && (
        <div className="home-ideas">
          {props.thought.ideas.map((idea) => (
            <button className="home-idea" key={idea.title} onClick={() => props.onStart(idea.title)} type="button">
              <b>{idea.title}</b>
              <span>{idea.goal}</span>
            </button>
          ))}
        </div>
      )}
      {props.ask.kind === 'solve' && (
        <div className="home-chips">
          <button className="home-chip" data-start="true" onClick={() => props.onStart(props.said)} type="button">
            Start a swarm for “{quoted(props.said)}”
          </button>
        </div>
      )}
    </>
  )
}

function Reply(props: {
  ask: Ask.Ask
  listing: Listing | undefined
  onSignIn: () => void
  onStart: (ask: string) => void
  said: string
  signedOut: boolean
  thinking: Thinking
}) {
  const heads = props.listing?.heads ?? {}
  const topic = props.ask.kind === 'ideas' ? props.ask.topic : props.said
  const found = Ask.matches(props.listing, topic)
  return (
    <Bot>
      {props.thinking.at === 'thought' ? (
        <Answered ask={props.ask} listing={props.listing} onStart={props.onStart} said={props.said} thought={props.thinking.thought} />
      ) : props.ask.kind === 'ideas' ? (
        <>
          {props.ask.topic && <p className="home-text">{found.length ? 'Related swarms:' : 'No matching swarms found.'}</p>}
          {found.length > 0 && (
            <div className="home-cards">
              {found.map((swarm) => (
                <Found head={heads[swarm.id]} key={swarm.id} swarm={swarm} />
              ))}
            </div>
          )}
          <p className="home-text">{found.length || props.ask.topic ? 'Ideas for a new swarm:' : 'Some ideas for a new swarm:'}</p>
          <Ideas ideas={Ask.ideas(props.listing, props.ask.topic)} onStart={props.onStart} />
        </>
      ) : (
        <>
          <p className="home-text">{found.length ? 'Related swarms:' : 'No matching swarms found.'}</p>
          {found.length > 0 && (
            <div className="home-cards">
              {found.map((swarm) => (
                <Found head={heads[swarm.id]} key={swarm.id} swarm={swarm} />
              ))}
            </div>
          )}
          <div className="home-chips">
            <button className="home-chip" data-start="true" onClick={() => props.onStart(props.said)} type="button">
              Start a swarm for “{quoted(props.said)}”
            </button>
          </div>
        </>
      )}
      {props.thinking.at === 'thinking' && (
        <p className="home-meta home-thinking" role="status">
          Thinking…
        </p>
      )}
      {props.thinking.at === 'failed' && <p className="home-meta">Keyword matches only: {props.thinking.error}</p>}
      {props.signedOut && (
        <p className="home-meta">
          Only you see this.{' '}
          <button className="home-link" onClick={props.onSignIn} type="button">
            Sign in
          </button>{' '}
          to talk to the room.
        </p>
      )}
    </Bot>
  )
}

function Hints(props: { listing: Listing | undefined; onSend: () => void; onStart: (ask: string) => void; text: string }) {
  const ask = Ask.parse(props.text)
  const found = Ask.matches(props.listing, ask.kind === 'ideas' ? ask.topic : props.text)
  const heads = props.listing?.heads ?? {}
  return (
    <div aria-label="Swarms that match" className="home-hints" role="region">
      {found.map((swarm) => (
        <Found head={heads[swarm.id]} key={swarm.id} swarm={swarm} />
      ))}
      {ask.kind === 'ideas' ? (
        <button className="home-card home-card-start" onClick={props.onSend} type="button">
          <span className="home-card-name">Get swarm ideas{ask.topic ? ' for “' + quoted(ask.topic) + '”' : ''}</span>
          <span aria-hidden="true" className="home-meta">
            ↵
          </span>
        </button>
      ) : (
        <button className="home-card home-card-start" onClick={() => props.onStart(props.text.trim())} type="button">
          <span className="home-card-name">Start a swarm for “{quoted(props.text)}”</span>
          <span className="home-meta">Lend your plan · $1+</span>
        </button>
      )}
    </div>
  )
}

export function Home(props: { config: Config | undefined }) {
  const list = Wire.useSwarms()
  const wallet = useWallet()
  const [heard, heardOwn] = useHall()
  const [turns, setTurns] = useState<readonly Turn[]>([])
  const [text, setText] = useState('')
  const [opening, setOpening] = useState<Opening>({ at: 'closed' })
  const opened = useQuery('chat') === null
  const count = useRef(0)
  const area = useRef<HTMLTextAreaElement>(null)
  const scroller = useRef<HTMLOListElement>(null)
  const stick = useRef(true)
  const listing = list.data

  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = String(Math.min(element.scrollHeight, Limits.Web.composeMostPx)) + 'px'
  }, [text, opened])

  useEffect(() => {
    if (!matchMedia('(pointer: coarse)').matches) area.current?.focus({ preventScroll: true })
  }, [opened])

  const mark = heard.mark ?? 0
  const before = heard.messages.filter((message) => message.id <= mark)
  const owned = new Set(turns.flatMap((turn) => (turn.kind === 'mine' && turn.mine.state === 'sent' ? [turn.mine.id] : [])))
  const pending = new Set(turns.flatMap((turn) => (turn.kind === 'mine' && turn.mine.state === 'sending' ? [turn.mine.text] : [])))
  const me = wallet.address ?? ''
  const later = heard.messages.filter(
    (message) => message.id > mark && !owned.has(message.id) && !(message.author?.toLowerCase() === me.toLowerCase() && pending.has(message.text)),
  )
  const timeline = [
    ...later.map((message) => ({ at: message.at, message })),
    ...turns.map((turn) => ({ at: turn.kind === 'mine' ? turn.mine.at : turn.at, turn })),
  ].sort((a, b) => a.at - b.at)
  const bottom = String(heard.messages.at(-1)?.id ?? 0) + ':' + String(turns.length) + ':' + String(!!listing)

  useLayoutEffect(() => {
    const element = scroller.current
    if (element && stick.current) element.scrollTop = element.scrollHeight
  }, [bottom, text.trim().length > 0, opened])

  const myName = wallet.account?.name ? '@' + wallet.account.name : Mention.short(me || '0x0000000000000000000000000000000000000000')
  const nameOf = (address: string) => {
    const name = heard.names[address] ?? heard.names[address.toLowerCase()]
    return name ? '@' + name : Mention.short(address)
  }

  const change = (client: string, next: (mine: Mine) => Mine) =>
    setTurns((current) => current.map((turn) => (turn.kind === 'mine' && turn.mine.client === client ? { kind: 'mine', mine: next(turn.mine) } : turn)))

  const send = () => {
    const body = text.trim()
    if (!body) return
    if (opened) navigate('/?chat')
    const ask = Ask.parse(body)
    const signedIn = !!wallet.session
    const at = Date.now()
    count.current += 1
    const client = String(at) + ':' + String(count.current)
    const answers = ask.kind === 'ideas' || !signedIn || !body.startsWith('@')
    stick.current = true
    setText('')
    setTurns((current) => [
      ...current,
      { kind: 'mine', mine: signedIn ? { at, client, state: 'sending', text: body } : { at, client, state: 'local', text: body } },
      ...(answers
        ? [{ ask, at: at + 1, client: client + ':reply', kind: 'reply' as const, said: body, signedOut: !signedIn, thinking: { at: 'thinking' as const } }]
        : []),
    ])
    if (answers) {
      const think = (thinking: Thinking) =>
        setTurns((current) => current.map((turn) => (turn.kind === 'reply' && turn.client === client + ':reply' ? { ...turn, thinking } : turn)))
      Api.ideas(body).then(
        (thought) => think({ at: 'thought', thought }),
        (error: unknown) => think({ at: 'failed', error: message(error) }),
      )
    }
    if (!signedIn) return
    Api.shout(body).then(
      (posted) => {
        heardOwn(posted.message, posted.name)
        change(client, (mine) => ({ at: mine.at, client, id: posted.message.id, state: 'sent', text: mine.text }))
      },
      (error: unknown) => {
        const naming = code(error) === 'username_required'
        if (naming) void Wallet.identify()
        change(client, (mine) => ({
          at: mine.at,
          client,
          error: naming ? 'Pick a username to talk to the room.' : message(error),
          naming,
          state: 'failed',
          text: mine.text,
        }))
      },
    )
  }

  const keys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !matchMedia('(pointer: coarse)').matches) {
      event.preventDefault()
      send()
    }
  }

  const start = (ask: string) => setOpening({ ask, at: 'start' })
  const signIn = () => setOpening({ at: 'sign-in' })
  const naming = !!wallet.account && !wallet.account.name && turns.some((turn) => turn.kind === 'mine' && turn.mine.state === 'failed' && turn.mine.naming)
  const typed = text.trim()
  const latest = heard.messages.at(-1)
  const heads = listing?.heads ?? {}
  const active = channels(listing)
    .filter((swarm) => !swarm.archivedAt)
    .slice(0, Limits.WebHome.liveMost)
  const fill = (ask: string) => {
    setText(ask)
    requestAnimationFrame(() => area.current?.focus())
  }

  const bar = (
    <div className="home-bar field">
      <textarea
        aria-label="What should we solve together?"
        enterKeyHint="send"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={keys}
        placeholder="What should we solve together?"
        ref={area}
        rows={1}
        value={text}
      />
      <button aria-label="Send" className="home-send" disabled={!typed} onClick={send} type="button">
        ↑
      </button>
    </div>
  )

  if (opened)
    return (
      <div className="home" data-fresh="true">
        <header className="home-top">
          <Link className="home-brand" label="Swarms" to="/">
            <Mark />
            <span aria-hidden="true">Swarms</span>
          </Link>
          <Account config={props.config} />
        </header>
        <div className="home-hero">
          <div className="home-center">
            <div className="home-composer">
              <div className="home-head">
                <h1 className="home-title">Pool your idle AI on a breakthrough</h1>
                <p className="home-lede">SETI@home for unused AI tokens. Lend your plan, your agent or $1+, and a swarm takes on one hard problem in public.</p>
              </div>
              {bar}
              {typed ? <Hints listing={listing} onSend={send} onStart={start} text={text} /> : <Ideas ideas={Ask.ideas(listing, '')} onStart={fill} />}
            </div>
            {!typed && listing && !active.length && (
              <Link className="home-live-all" to="/ideas">
                Browse swarm ideas <span aria-hidden="true">→</span>
              </Link>
            )}
            {!typed && active.length > 0 && (
              <section aria-label="Featured swarms" className="home-live">
                <div className="home-live-head">
                  <h2>Featured swarms</h2>
                  <Link className="home-live-all" to="/ideas">
                    All swarms <span aria-hidden="true">→</span>
                  </Link>
                </div>
                <div className="home-live-grid">
                  {active.map((swarm) => (
                    <LiveCard head={heads[swarm.id]} key={swarm.id} swarm={swarm} />
                  ))}
                </div>
              </section>
            )}
            {(listing || latest) && (
              <footer className="home-foot">
                <div className="home-foot-bar">
                  {listing && <span className="home-foot-stats">{Ask.totals(listing)}</span>}
                  {latest && (
                    <>
                      {listing && <span aria-hidden="true" className="home-foot-sep" />}
                      <Link className="home-foot-link" to="/?chat">
                        <span className="home-foot-chan">#general</span>
                        <span className="home-foot-msg">{quoted(latest.text)}</span>
                      </Link>
                    </>
                  )}
                </div>
              </footer>
            )}
          </div>
        </div>
        {opening.at === 'start' && (
          <Suspense fallback={null}>
            <StartSheet ask={opening.ask} config={props.config} onClose={() => setOpening({ at: 'closed' })} />
          </Suspense>
        )}
        {opening.at === 'sign-in' && <SignIn config={props.config} onClose={() => setOpening({ at: 'closed' })} why="Start swarms, back them and post." />}
      </div>
    )

  return (
    <div className="home">
      <header className="home-top">
        <Link className="home-brand" label="Swarms" to="/">
          <Mark />
          <span aria-hidden="true">Swarms</span>
        </Link>
        <Account config={props.config} />
      </header>
      <ol
        aria-label="Messages"
        aria-live="polite"
        className="home-talk"
        onScroll={(event) => {
          const element = event.currentTarget
          stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < Limits.WebHome.stickPx
        }}
        ref={scroller}
      >
        {before.map((said) => (
          <Person address={said.author ?? ''} key={said.id} name={nameOf(said.author ?? '')} text={said.text} />
        ))}
        {!turns.length && (
          <Bot>
            <p className="home-text">
              SETI@home for unused AI tokens. Say what we should solve together, then lend your Claude, OpenAI or Gemini plan, plug in your agent, or chip in
              $1+. Or ask for ideas.
            </p>
            <Ideas ideas={Ask.ideas(listing, '')} onStart={start} />
            <p className="home-meta" data-ready={!!listing || undefined}>
              {listing ? Ask.totals(listing) : ' '}
            </p>
          </Bot>
        )}
        {timeline.map((item) =>
          'message' in item ? (
            <Person address={item.message.author ?? ''} key={item.message.id} name={nameOf(item.message.author ?? '')} text={item.message.text} />
          ) : item.turn.kind === 'mine' ? (
            <Person
              address={me || 'you'}
              failed={item.turn.mine.state === 'failed' ? item.turn.mine.error : undefined}
              key={item.turn.mine.client}
              name={me ? myName : 'You'}
              sending={item.turn.mine.state === 'sending'}
              text={item.turn.mine.text}
            />
          ) : (
            <Reply
              ask={item.turn.ask}
              key={item.turn.client}
              listing={listing}
              onSignIn={signIn}
              onStart={start}
              said={item.turn.said}
              signedOut={item.turn.signedOut && !wallet.session}
              thinking={item.turn.thinking}
            />
          ),
        )}
      </ol>
      <footer className="home-dock">
        {typed && <Hints listing={listing} onSend={send} onStart={start} text={text} />}
        {naming && <Username why="Pick a username to talk to the room." />}
        {bar}
      </footer>
      {opening.at === 'start' && (
        <Suspense fallback={null}>
          <StartSheet ask={opening.ask} config={props.config} onClose={() => setOpening({ at: 'closed' })} />
        </Suspense>
      )}
      {opening.at === 'sign-in' && <SignIn config={props.config} onClose={() => setOpening({ at: 'closed' })} why="Start swarms, back them and post." />}
    </div>
  )
}
