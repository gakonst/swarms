import { type KeyboardEvent, memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Branch, Config, Detail, Me, Member, Reaction, Replies, Room as RoomState, Said } from '../shared/Api.ts'
import * as Answer from '../shared/Answer.ts'
import * as Chatter from '../shared/Chatter.ts'
import * as Drive from '../shared/Drive.ts'
import * as Mention from '../shared/Mention.ts'
import type * as Tree from '../shared/Tree.ts'
import * as Limits from '../shared/Limits.ts'
import * as Api from './api.ts'
import { SignIn } from './SignIn.tsx'
import { seeded } from './boot.ts'
import * as Local from './local.ts'
import * as Feed from './feed.ts'
import * as Now from './now.ts'
import * as Outbox from './outbox.ts'
import * as Setup from '../shared/Setup.ts'
import * as Topic from '../shared/Topic.ts'
import * as Stream from './stream.ts'
import * as Scroll from './scroll.ts'
import { PromptRail, type RailItem } from './PromptRail.tsx'
import { NavigatorPill } from './NavigatorPill.tsx'
import './rail.css'
import { code } from './pay.ts'
import * as Activity from './activity.ts'
import { ago, day, duration, minute, spent } from './format.ts'
import { message as reason, useNow, useVisible, useWallet } from './hooks.ts'
import { Inline, Markdown } from './Markdown.tsx'
import { Acts, Chips, flip, held, Picker, send } from './Reactions.tsx'
import { Link, useBase } from './router.tsx'
import * as Door from './door.ts'
import { Mark, word } from './Tree.tsx'
import { Username } from './Username.tsx'
import * as Wallet from './wallet.ts'
import * as Wire from './wire.ts'
import { Capped } from './capped.ts'

const kept = new Capped<string, { members: readonly Member[]; messages: readonly Said[] }>(Limits.WebCache.roomsMost)

const draftKey = (id: string) => `swarms_draft:${id}`
const targetKey = (id: string) => `swarms_target:${id}`

export function draft(id: string) {
  try {
    const text = localStorage.getItem(draftKey(id))
    return text ? { ai: localStorage.getItem(targetKey(id)) === 'ai', text } : undefined
  } catch {
    return undefined
  }
}

export function keepDraft(id: string, text: string, ai: boolean) {
  try {
    if (text.trim()) {
      localStorage.setItem(targetKey(id), ai ? 'ai' : 'chat')
      localStorage.setItem(draftKey(id), text)
    } else {
      localStorage.removeItem(draftKey(id))
      localStorage.removeItem(targetKey(id))
    }
  } catch {}
}

export function typist() {
  return typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches
}

function idle(element: Element | null) {
  return !element || element === document.body || !!element.closest('.servers, .tabs')
}

function say(draft: Outbox.Draft) {
  const swarm = draft.place.split(':')[1] ?? ''
  return Api.say(swarm, {
    text: draft.text.trim(),
    ...(draft.topic !== undefined ? { topic: draft.topic } : draft.parent !== undefined ? { parent: draft.parent } : {}),
    ...(draft.steer ? { steer: draft.steer.amount } : {}),
  }).then(
    (posted) => posted.message,
    (error: unknown) => {
      if (code(error) === 'username_required') void Wallet.identify()
      throw error
    },
  )
}

Outbox.define('room', say)

Outbox.define('thread', say)

export function steered(amount: string, note: string): Said['steer'] {
  return { amount, backers: 1, live: true, note, noteId: '', share: 0, weight: '0' }
}

export function Unsent(props: { client: string; error: string | undefined }) {
  return (
    <p className="msg-unsent" role="alert">
      <span>Not sent{props.error ? `: ${props.error}` : '.'}</span>
      <button onClick={() => Outbox.retry(props.client)} type="button">
        Retry
      </button>
      <button onClick={() => Outbox.forget(props.client)} type="button">
        Discard
      </button>
    </p>
  )
}

export function tint(address: string) {
  let value = 0
  for (const char of address.toLowerCase()) value = (value * Limits.WebRoom.tintPrime + char.charCodeAt(0)) >>> 0
  return `hsl(${value % Limits.WebRoom.hues} 38% 36%)`
}

export function Avatar(props: { address: string; handle: string; size?: 'small' }) {
  return (
    <span aria-hidden className="avatar" data-size={props.size} style={{ background: tint(props.address) }}>
      {props.handle.startsWith('0x') ? '·' : props.handle.charAt(0).toUpperCase()}
    </span>
  )
}

function backing(text: string) {
  return /^(@[\w-]+|0x[0-9a-f]{4}…[0-9a-f]{4}) (backed|pledged|sent|funded|put)\b/.test(text)
}

function friendly(text: string) {
  const line = dollars(text).replace(/\.$/, '')
  const behind = /^(\S+) (?:pledged|sent|put|put the) (\$[\d.,]+)(?: [A-Za-z.]+)?(?: they sent)? behind "(.+)"$/.exec(line)
  if (behind) {
    const [, who, amount, idea] = behind
    return `${who} put ${amount} behind "${idea}"`
  }
  const backed = /^(\S+) backed "(.+)" with (\$[\d.,]+)$/.exec(line)
  if (backed) {
    const [, who, idea, amount] = backed
    return `${who} put ${amount} behind "${idea}"`
  }
  const sent = /^(\S+) (?:pledged|sent|funded it with|backed it with) (\$[\d.,]+)(:.*)?$/.exec(line)
  if (sent) {
    const [, who, amount, note] = sent
    return `${who} backed it with ${amount}${note ?? ''}`
  }
  return line
}

function dollars(text: string) {
  return Answer.amounts(text.replace(/(\d[\d,]*(?:\.\d+)?) (?:MACH|OUSD|USDC\.e|pathUSD|USDT0)\b/g, (_, amount: string) => `$${amount}`))
}

function noted(text: string) {
  return /"([^"]{3,})"/.exec(text)?.[1]
}

function merged(list: readonly Drive.Item[], more: readonly Drive.Item[]): readonly Drive.Item[] {
  if (!more.length) return list
  const byId = new Map(more.map((item) => [item.id, item]))
  for (const item of list) byId.set(item.id, item)
  return [...byId.values()]
}

function merge(list: readonly Said[], more: readonly Said[]) {
  if (!more.length) return list
  const byId = new Map(list.map((item) => [item.id, item]))
  for (const item of more) byId.set(item.id, item)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

type Row =
  | { at: number; key: string; kind: 'day'; label: string }
  | { at: number; count: number; item: Outbox.Shown; key: string; kind: 'ai'; artifact: Said['artifact']; text: string }
  | { at: number; count: number; key: string; kind: 'idle'; text: string }
  | { at: number; key: string; kind: 'backed'; note: string | undefined; text: string }
  | { at: number; first: boolean; item: Outbox.Shown; key: string; kind: 'said'; last: boolean }
  | { at: number; first: boolean; item: Drive.Item; key: string; kind: 'todo' }

type Entry = { at: number; said: Outbox.Shown } | { at: number; todo: Drive.Item }

const todoWords: Record<Drive.ItemState, string> = { dead: 'Dead end', done: 'Done', flying: 'Working', held: 'Taken', open: 'Next' }

function rows(messages: readonly Outbox.Shown[], now: number, todos: readonly Drive.Item[] = [], hidden: (item: Said) => boolean = () => false): Row[] {
  const shown = messages.filter((item) => !hidden(item) && (item.author || item.artifact || item.text.startsWith('Update: ') || backing(item.text)))
  const entries: Entry[] = [...shown.map((said) => ({ at: said.at, said })), ...todos.map((todo) => ({ at: todo.at, todo }))].sort(
    (a, b) => a.at - b.at || ('todo' in a && 'todo' in b ? a.todo.id - b.todo.id : 0),
  )
  const out: Row[] = []
  let label = ''
  entries.forEach((entry, index) => {
    const today = day(entry.at, now)
    if (today !== label) {
      label = today
      out.push({ at: entry.at, key: `d${entry.at}`, kind: 'day', label })
    }
    if ('todo' in entry) {
      const before = out.at(-1)
      const first = !before || before.kind !== 'todo' || before.item.source !== entry.todo.source || entry.at - before.at >= Limits.WebRoom.joinMs
      out.push({ at: entry.at, first, item: entry.todo, key: `t${entry.todo.id}`, kind: 'todo' })
      return
    }
    const item = entry.said
    if (item.artifact || !item.author) {
      if (item.artifact)
        out.push({ artifact: item.artifact, at: item.at, count: 1, item, key: Outbox.key(item), kind: 'ai', text: item.text.replace(/^New artifact: /, '') })
      else if (item.text.startsWith('Update: ')) {
        const text = item.text.slice(Limits.WebRoom.updatePrefixChars)
        const before = out.at(-1)
        if (before && before.kind === 'idle' && Chatter.gist(before.text) === Chatter.gist(text))
          out[out.length - 1] = { ...before, at: item.at, count: before.count + 1, text }
        else if (
          before &&
          before.kind === 'ai' &&
          !before.artifact &&
          !before.item.reactions &&
          !before.item.replies &&
          !item.reactions &&
          !item.replies &&
          Chatter.gist(before.text) === Chatter.gist(text)
        )
          out[out.length - 1] = { ...before, at: item.at, count: before.count + 1, item, text }
        else
          out.push(
            Chatter.idle(text)
              ? { at: item.at, count: 1, key: `m${item.id}`, kind: 'idle', text }
              : { artifact: null, at: item.at, count: 1, item, key: `m${item.id}`, kind: 'ai', text },
          )
      } else out.push({ at: item.at, key: `m${item.id}`, kind: 'backed', note: noted(item.text), text: friendly(item.text) })
      return
    }
    const around = (other: Entry | undefined) => (other && 'said' in other ? other.said : undefined)
    const previous = around(entries[index - 1])
    const next = around(entries[index + 1])
    const joined = (a: Said | undefined, b: Said | undefined) =>
      !!a && !!b && a.author === b.author && b.at - a.at < Limits.WebRoom.joinMs && day(a.at, now) === day(b.at, now) && !directed(a) && !directed(b)
    out.push({ at: item.at, first: !joined(previous, item), item, key: Outbox.key(item), kind: 'said', last: !joined(item, next) })
  })
  return out
}

export function directed(item: Said) {
  return !!item.node || !!item.steer || Mention.steers(item.text)
}

function Words(props: { handles: ReadonlySet<string>; me: ReadonlySet<string>; text: string }) {
  return (
    <>
      {Mention.pieces(props.text).map((piece, index) => {
        const name = piece.slice(1).toLowerCase()
        if (!piece.startsWith('@') || (name !== 'swarm' && !props.handles.has(name))) return piece
        return (
          <span className="mention" data-me={props.me.has(name)} data-swarm={name === 'swarm'} key={index}>
            {name === 'swarm' ? '@AI' : piece}
          </span>
        )
      })}
    </>
  )
}

function Fold(props: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = body.current
    if (!element || open || typeof ResizeObserver === 'undefined') return
    const measure = () => setLong(element.scrollHeight > element.clientHeight)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(element)
    return () => watch.disconnect()
  }, [open])
  return (
    <div className="fold" data-open={open || undefined}>
      <div className="fold-body" ref={body}>
        {props.children}
      </div>
      {(long || open) && (
        <button aria-expanded={open} className="fold-more" onClick={() => setOpen(!open)} type="button">
          {open ? 'less' : 'more'}
        </button>
      )}
    </div>
  )
}

export function marked(text: string, handles: ReadonlySet<string>, me: ReadonlySet<string>) {
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, index) =>
      index % 2
        ? part
        : Mention.pieces(part)
            .map((piece) => {
              const name = piece.slice(1).toLowerCase()
              if (!piece.startsWith('@') || (name !== 'swarm' && !handles.has(name))) return piece
              return `<mark class="mention" data-me="${me.has(name)}" data-swarm="${name === 'swarm'}">${name === 'swarm' ? '@AI' : piece}</mark>`
            })
            .join(''),
    )
    .join('')
}

export type Items = { nodes: Readonly<Record<string, Tree.Node>>; path: (nid: string) => string }

export function Item(props: { items: Items; node: string }) {
  const node = props.items.nodes[props.node]
  return (
    <Link className="msg-item" keep to={props.items.path(props.node)}>
      {node ? <Mark checking={node.run?.checking} status={node.status} /> : <Mark status="proposed" />}
      <span className="msg-item-title">{node ? <Inline text={node.title} /> : 'Board item'}</span>
      <span className="msg-item-open">{node ? word(node.status) : 'Open'} ›</span>
    </Link>
  )
}

export function ThreadLink(props: {
  lit: boolean
  name: (address: string) => string
  now: number
  onOpen: () => void
  onWarm?: () => void
  replies: Replies
  to?: string | undefined
}) {
  const replies = props.replies
  const body = (
    <>
      <span className="msg-thread-faces">
        {replies.who.map((address, index) =>
          address === null ? (
            <span aria-hidden="true" className="avatar avatar-ai" data-size="small" key={`ai${index}`}>
              ✦
            </span>
          ) : (
            <Avatar address={address} handle={props.name(address).replace(/^@/, '')} key={address} size="small" />
          ),
        )}
      </span>
      <b>
        {replies.count} {replies.count === 1 ? 'reply' : 'replies'}
      </b>
      <time dateTime={new Date(replies.at).toISOString()}>{ago(replies.at, props.now)}</time>
    </>
  )
  if (props.to)
    return (
      <Link className="msg-thread" keep lit={props.lit} onHover={(on) => on && props.onWarm?.()} to={props.to}>
        {body}
      </Link>
    )
  return (
    <button
      aria-pressed={props.lit}
      className="msg-thread"
      onClick={props.onOpen}
      onFocus={props.onWarm}
      onPointerEnter={props.onWarm}
      onTouchStart={props.onWarm}
      type="button"
    >
      {body}
    </button>
  )
}

export function crewStatus(now: Now.Now) {
  if (now.mood === 'live') return { label: 'Working', state: 'live' } as const
  if (now.phase === 'rate-limited') return { label: 'Waiting for reset', state: 'waiting' } as const
  if (now.phase === 'archived') return { label: 'Stopped', state: 'stopped' } as const
  return { label: 'Paused', state: 'paused' } as const
}

export type CrewStatus = ReturnType<typeof crewStatus>

export const Room = memo(function Room(props: {
  agent?: number | undefined
  agents?: readonly Branch[] | undefined
  focus?: number | undefined
  item?: number | undefined
  config: Config | undefined
  items?: Items | undefined
  now?: Now.Now | undefined
  onAction?: ((action: Now.Action, anchor: HTMLElement) => void) | undefined
  onArtifact: (slug: string) => void
  onAgent?: ((id: number) => void) | undefined
  onItem?: ((item: Drive.Item) => void) | undefined
  onLead?: (() => void) | undefined
  onPeer?: ((id: number) => void) | undefined
  onReload?: (() => void) | undefined
  tray?: ((acts: { ai?: (() => void) | undefined; note: string; stuck: string | undefined }) => ReactNode) | undefined
  peer?: number | undefined
  board?: ReactNode
  onBack: (note: string) => void
  onSwarm?: ((text: string, anchor: HTMLElement | null, sent: () => void) => void) | undefined
  onThread?: ((id: number) => void) | undefined
  onMessages?: (messages: readonly Said[], me: Me | null, members: readonly Member[], online: readonly string[], watching: number) => void
  onResults?: () => void
  out?: ReactNode
  steer?: false
  swarm: Detail
  thread?: number | undefined
  visible: boolean
}) {
  const id = props.swarm.id
  const base = useBase(id)
  const board = props.board === undefined ? props.swarm.board : undefined
  const wallet = useWallet()
  const token = wallet.session?.token
  const [seed] = useState(() => kept.get(id) ?? Local.value<RoomState>(`room:${id}`) ?? seeded<RoomState>(`room:${id}`))
  const [messages, setMessages] = useState<readonly Said[]>(() => seed?.messages ?? [])
  const [older, setOlder] = useState<readonly Drive.Item[]>([])
  const [members, setMembers] = useState<readonly Member[]>(() => seed?.members ?? [])
  const [me, setMe] = useState<Me | null>(null)
  const [feed, setFeed] = useState<Feed.Feed>(() => (seed ? { at: 'ready', paging: false } : Feed.loading))
  const loaded = Feed.loaded(feed)
  const failed = Feed.why(feed)
  const wait = Feed.retryMs(feed)
  const [earlier, setEarlier] = useState(() => (seed?.messages.length ?? 0) >= Limits.Operations.messagesPage)
  const [online, setOnline] = useState<readonly string[]>([])
  const [watching, setWatching] = useState(0)
  const [typing, setTyping] = useState<Readonly<Record<string, number>>>({})
  const ticking = Object.values(typing).some((until) => until > Date.now())
  const now = useNow(ticking ? 1000 : Limits.WebRoom.tickMs)
  const [text, setText] = useState('')
  const [ai, setAi] = useState(() => !!board && props.steer !== false)
  const [caret, setCaret] = useState(0)
  const [pick, setPick] = useState(0)
  const [closed, setClosed] = useState(false)
  const [all, setAll] = useState(false)
  const [detailOpen, setDetailOpen] = useState(false)
  const [allThreads, setAllThreads] = useState(true)
  useLayoutEffect(() => {
    if (matchMedia('(max-width: 899px)').matches) setAllThreads(false)
  }, [])
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set())
  const [problem, setProblem] = useState<{ text: string }>()
  const [unread, setUnread] = useState<{ count: number; first: string }>()
  const [scrolledUp, setScrolledUp] = useState(false)
  const [visibleIndex, setVisibleIndex] = useState(-1)
  const [selectedKey, setSelectedKey] = useState<string>()
  const [flashed, setFlashed] = useState<string | null>(null)
  const [picking, setPicking] = useState<{ anchor: HTMLElement; id: number }>()
  const list = useRef<HTMLDivElement>(null)
  const sender = useRef<HTMLButtonElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const intent = useRef<Scroll.IntentKind>(props.board === undefined ? 'following' : 'reading')
  const metrics = useRef<Scroll.Metrics>({ client: 0, height: 0, top: 0 })
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const glideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const previousEnd = useRef<string | undefined>(undefined)
  const last = useRef(0)
  const typed = useRef(0)
  const fetched = useRef(0)

  const setReactions = (message: number, reactions: Reaction[]) =>
    setMessages((previous) =>
      previous.some((item) => item.id === message)
        ? previous.map((item) => (item.id === message ? { ...item, reactions: held(id, message, reactions) } : item))
        : previous,
    )

  const load = useCallback(
    async (after: number) => {
      try {
        const room = await Api.room(id, after ? { after } : {})
        setMessages((previous) => merge(after ? previous : [], room.messages))
        if (!after) setEarlier(room.messages.length >= Limits.Operations.messagesPage)
        setMembers(room.members)
        setMe(room.me)
        setFeed((current) => Feed.step(current, { type: 'loaded' }) ?? current)
        fetched.current = Date.now()
        if (token && !room.me) Wallet.signOut()
      } catch (error) {
        const why = reason(error)
        setFeed((current) => Feed.step(current, { type: 'failed', why }) ?? current)
      }
    },
    [id, token],
  )

  useEffect(() => {
    if (wait === null) return
    const timer = setTimeout(() => void load(last.current), Math.min(wait, Limits.Client.roomBackoffMostMs))
    return () => clearTimeout(timer)
  }, [feed, load])

  useEffect(() => {
    last.current = messages.at(-1)?.id ?? 0
    kept.set(id, { members, messages })
    Local.change<RoomState>(`room:${id}`, (room) =>
      room && room.messages === messages && room.members === members ? room : { me: null, next: 0, ...room, members: [...members], messages: [...messages] },
    )
  }, [id, members, messages])

  const [connected, setConnected] = useState(() => Wire.connected(id))
  const wired = Wire.useWire(id, 'room', (signal) => {
    if (signal.type === 'open' || signal.type === 'closed') setConnected(signal.type === 'open')
    if (signal.type === 'open') Outbox.resume()
    if (signal.type === 'said' && signal.message.parent === undefined) setMessages((previous) => merge(previous, [signal.message]))
    if (signal.type === 'reacted') setReactions(signal.id, signal.reactions)
    if (signal.type === 'replies')
      setMessages((previous) =>
        previous.some((item) => item.id === signal.id)
          ? previous.map((item) => (item.id === signal.id ? { ...item, replies: signal.replies } : item))
          : previous,
      )
    if (signal.type === 'presence') {
      setOnline(signal.online)
      setWatching(signal.watching)
    }
    if (signal.type === 'typing') setTyping((previous) => ({ ...previous, [signal.address]: Date.now() + Limits.WebRoom.typingMs }))
    if (Wire.stirred(signal, 'members')) void load(last.current)
  })

  useEffect(() => {
    if (!seed || token || fetched.current) void load(seed || fetched.current ? last.current : 0)
  }, [load])

  const shown = useVisible()
  const away = useRef(false)
  useEffect(() => {
    if (!shown) {
      away.current = true
      return
    }
    if (wired !== 'down') return
    const every = connected ? Limits.Client.roomOpenMs : Limits.Client.roomClosedMs
    if (away.current || Date.now() - fetched.current > every) void load(last.current)
    away.current = false
    const timer = setInterval(() => void load(last.current), every)
    return () => clearInterval(timer)
  }, [connected, load, shown, wired])

  const backers = useRef(props.swarm.contributors)
  useEffect(() => {
    if (backers.current === props.swarm.contributors) return
    backers.current = props.swarm.contributors
    if (loaded && wired !== 'live') void load(last.current)
  }, [props.swarm.contributors, loaded, load, wired])

  useEffect(() => {
    if (token) Wire.line(id)?.hello()
  }, [id, token])

  const onMessages = props.onMessages
  useEffect(() => {
    onMessages?.(messages, me, members, online, watching)
  }, [messages, me, members, online, watching, onMessages])

  const drafts = Outbox.useDrafts(`room:${id}`)
  const outbox = Outbox.shown(`room:${id}`, messages, drafts)
  const landed = outbox.confirmed.join()
  useEffect(() => {
    for (const client of outbox.confirmed) Outbox.forget(client)
  }, [landed])

  const shownItems = props.board === undefined ? merged(props.swarm.board?.items ?? [], older) : []
  const aiPlace = board ? `thread:${id}:${board.root}` : ''
  const aiDrafts = Outbox.useDrafts(aiPlace)
  const landedAi = aiDrafts
    .filter((entry) => {
      if (entry.state !== 'sent') return false
      const sentId = entry.message.id
      const body = entry.text.trim()
      return shownItems.some(
        (item) => item.message === sentId || (item.source === 'human' && item.at >= entry.at - Limits.Clock.minuteMs && item.title.trim() === body),
      )
    })
    .map((entry) => entry.client)
  const landedAiKey = landedAi.join()
  useEffect(() => {
    for (const client of landedAi) Outbox.forget(client)
  }, [landedAiKey])
  const sentAiCount = aiDrafts.filter((entry) => entry.state === 'sent').length
  const onReload = props.onReload
  useEffect(() => {
    if (sentAiCount) onReload?.()
  }, [sentAiCount, onReload])
  const landedAiSet = new Set(landedAi)
  const pendingAi = aiDrafts.filter((entry) => !landedAiSet.has(entry.client))
  const newestAi = pendingAi.at(-1)?.client

  const measure = (element: HTMLElement): Scroll.Metrics => ({ client: element.clientHeight, height: element.scrollHeight, top: element.scrollTop })

  const followBottom = () => {
    const element = list.current
    if (!element) return
    element.scrollTop = element.scrollHeight
    metrics.current = measure(element)
  }

  useEffect(() => {
    return () => {
      if (flashTimer.current) clearTimeout(flashTimer.current)
      if (glideTimer.current) clearTimeout(glideTimer.current)
    }
  }, [])

  useLayoutEffect(() => {
    const element = list.current
    if (element && props.visible && intent.current === 'following') followBottom()
  }, [props.visible, props.agents?.length, props.swarm.board?.items.length])

  useEffect(() => {
    const element = list.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      if (intent.current === 'following') followBottom()
      else metrics.current = measure(element)
    })
    observer.observe(element)
    void document.fonts?.ready.then(() => {
      if (intent.current === 'following') followBottom()
    })
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, Limits.Web.composeMostPx)}px`
  }, [text])

  const restored = useRef(false)
  useLayoutEffect(() => {
    if (!restored.current) {
      restored.current = true
      const kept = draft(id)
      if (kept) {
        setAi(kept.ai)
        setText(kept.text)
        setCaret(kept.text.length)
        return
      }
    }
    keepDraft(id, text, ai)
  }, [id, text, ai])

  const [ready, setReady] = useState(false)
  const placed = useCallback((element: HTMLTextAreaElement | null) => {
    area.current = element
    setReady(!!element)
  }, [])
  useEffect(() => {
    const element = area.current
    if (!element || !props.visible || !typist() || !idle(document.activeElement)) return
    element.focus({ preventScroll: true })
    element.setSelectionRange(element.value.length, element.value.length)
  }, [id, props.visible, ready])

  const called = Activity.handleMap(props.swarm, members)
  const handleOf = (address: string) => called.get(address.toLowerCase()) ?? Mention.short(address)
  const handles = new Set(members.flatMap((member) => [member.handle, Mention.handle(member.address)]))
  const myNames = new Set(me ? [me.handle, Mention.handle(me.address)] : [])
  const gate = Door.gate(wallet, { me })
  const seen = Door.fact(gate, { failed: !!failed, signed: !!wallet.session })
  const [door, setDoor] = useState(() => Door.start(seen))
  useLayoutEffect(() => setDoor((now) => Door.next(now, { fact: seen, type: 'saw' }) ?? now), [seen, feed])
  const go = (event: Door.Event) => {
    const moved = Door.next(door, event)
    if (moved) setDoor(moved)
    return moved
  }
  const spoken = Door.said(door)
  const mine = typeof gate === 'object' && gate.at === 'open' ? (me ?? undefined) : undefined
  const helm = props.steer !== false && typeof gate === 'object' && gate.at === 'open' && gate.from !== null
  const asks = !!props.onSwarm && !!mine
  const query = mine && !closed ? /(^|\s)@([a-z0-9_-]*)$/i.exec(text.slice(0, caret)) : null
  const options = query
    ? [
        ...(helm || asks ? [{ handle: 'swarm', hint: asks ? 'make it a board item' : 'tell the AI what to try' }] : []),
        ...members.filter((member) => !member.handle.startsWith('0x') && member.address !== me?.address).map((member) => ({ handle: member.handle, hint: '' })),
      ]
        .filter((option) => option.handle.startsWith((query[2] ?? '').toLowerCase()))
        .slice(0, Limits.WebRoom.options)
    : []
  const steering = (props.steer !== false || asks) && (ai || Mention.steers(text))
  const idea = Mention.idea(text)
  const typers = Object.entries(typing)
    .filter(([address, until]) => until > now && address !== me?.address)
    .map(([address]) => handleOf(address))

  const focus = (at: number) =>
    requestAnimationFrame(() => {
      area.current?.focus()
      area.current?.setSelectionRange(at, at)
    })

  const complete = (handle: string) => {
    if (!query) return
    const start = caret - (query[2]?.length ?? 0) - 1
    if (handle === 'swarm') {
      const next = `${text.slice(0, start)}${text.slice(caret)}`.trimStart()
      setText(next)
      setAi(true)
      setCaret(start)
      setPick(0)
      return focus(Math.min(start, next.length))
    }
    const next = `${text.slice(0, start)}@${handle} ${text.slice(caret)}`
    const at = start + handle.length + 2
    setText(next)
    setCaret(at)
    setPick(0)
    focus(at)
  }

  const archived = !!props.swarm.archivedAt
  const starter = props.swarm.creator?.toLowerCase()
  const role = (address: string) => (starter && address.toLowerCase() === starter ? 'starter' : null)

  const submitted = () => {
    setProblem(undefined)
    intent.current = 'following'
    setSelectedKey(undefined)
    setUnread(undefined)
    setText('')
    setCaret(0)
  }

  const post = (body: string, steer?: Said['steer']) => {
    if (!mine) return false
    submitted()
    setAll(true)
    Outbox.send(`room:${id}`, { after: last.current, author: mine.address, steer: steer ?? undefined, text: body })
    return true
  }

  const told = drafts.filter((draft) => draft.steer && draft.state === 'sent').length
  useEffect(() => {
    if (told) void load(last.current)
  }, [told])

  const submit = () => {
    const body = text.trim()
    if (!body || !mine) return
    if (steering && asks) {
      if (idea.length < Limits.Operations.suggestionLeastChars) return setProblem({ text: 'Say what the swarm should do.' })
      setProblem(undefined)
      return props.onSwarm?.(idea, sender.current, () => {
        setText('')
        setCaret(0)
      })
    }
    if (steering && board && props.board === undefined) {
      if (idea.length < Limits.Operations.steerLeastChars) return setProblem({ text: 'Say what the AI should do.' })
      submitted()
      Outbox.send(`thread:${id}:${board.root}`, { after: board.root, author: mine.address, parent: board.root, text: idea })
      return true
    }
    if (steering) {
      if (!helm) return setProblem({ text: 'Back it to steer it.' })
      if (idea.length < Limits.Operations.steerLeastChars) return setProblem({ text: 'Say what the AI should try.' })
      setProblem(undefined)
      setText('')
      setCaret(0)
      return props.onBack(idea)
    }
    return post(body)
  }

  const keys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.shiftKey) return
    if (options.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setPick((index) => (index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        complete(options[Math.min(pick, options.length - 1)]?.handle ?? 'swarm')
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setClosed(true)
        return
      }
    }
    if (event.key === 'Enter' && !matchMedia('(pointer: coarse)').matches) {
      event.preventDefault()
      press()
    }
  }

  const press = () => {
    if (Door.posts(door)) return submit()
    if (!text.trim()) return
    if (go({ type: 'send' })?.at === 'joining') props.onBack('')
  }

  const act = () => {
    if (spoken.act === 'retry' && go({ type: 'retry' })) void load(last.current)
    if (spoken.act === 'sign-in') go({ type: 'sign-in' })
    if (spoken.act === 'back' && go({ type: 'back' })) props.onBack('')
  }

  useEffect(() => {
    if (door.at !== 'ready' || !door.want) return
    const posted = door.want === 'send' && !!text.trim() && submit() === true
    if (!posted) focus(text.length)
    go({ posted, type: 'resumed' })
  }, [door])

  const ended = shownItems.filter((item) => item.state === 'done' || item.state === 'dead')
  const counted = props.swarm.board?.counts
  const moreItems = props.board === undefined && !!counted && counted.done + counted.dead > ended.length
  const oldest = ended.reduce((low, item) => Math.min(low, item.id), Number.MAX_SAFE_INTEGER)

  const earliest = async () => {
    const first = messages[0]
    const element = list.current
    if ((!first && !moreItems) || !element || Feed.paging(feed)) return
    const height = element.scrollHeight
    setFeed((current) => Feed.step(current, { type: 'paging' }) ?? current)
    const room = await Api.room(id, {
      ...(first ? { before: first.id } : {}),
      ...(moreItems && oldest < Number.MAX_SAFE_INTEGER ? { items: oldest } : {}),
    }).then(
      (room) => room,
      (error: unknown) => void setProblem({ text: reason(error) }),
    )
    setFeed((current) => Feed.step(current, { type: 'paged' }) ?? current)
    if (!room) return
    if (first) setEarlier(room.messages.length >= Limits.Operations.messagesPage)
    if (first) setMessages((previous) => merge(previous, room.messages))
    const more = room.items
    if (more?.length) setOlder((previous) => merged(previous, more))
    requestAnimationFrame(() => {
      element.scrollTop += element.scrollHeight - height
    })
  }

  const halt = board?.halt
  const hidden = (item: Said) => !!board && (item.id === board.root || (halt?.why === 'stuck' && item.text.trim() === halt.question.trim()))
  const listed = rows(outbox.shown, now, board ? shownItems : undefined, hidden)
  const newest = listed.at(-1)?.key
  useLayoutEffect(() => {
    const previous = previousEnd.current
    previousEnd.current = newest
    if (intent.current === 'following') return followBottom()
    if (previous === undefined || previous === newest) return
    const at = listed.findIndex((row) => row.key === previous)
    if (at < 0) return
    const arrived = listed.slice(at + 1).filter((row) => row.kind !== 'day')
    const first = arrived[0]
    if (first) setUnread((current) => ({ count: (current?.count ?? 0) + arrived.length, first: current?.first ?? first.key }))
  }, [newest, newestAi])
  const peers = board?.peers ?? []
  const cutAt = listed.map((row) => row.kind !== 'day').lastIndexOf(true)
  const folded = props.board !== undefined && !all && props.thread === undefined && cutAt > 0
  const latest = folded ? listed.slice(cutAt) : listed
  const collapsed = Stream.collapse<Row, { first: boolean }>(latest)
  const railElementId = useCallback((key: string) => 'room-row-' + key.replace(/[^a-zA-Z0-9_-]/g, '_'), [])
  const railItems: RailItem[] = []
  for (const row of collapsed) {
    if (row.kind === 'todo') {
      const lead = row.item.source === 'lead'
      const by = row.item.by
      const who = lead ? 'AI' : by ? (handleOf(by).startsWith('0x') ? Mention.short(by) : handleOf(by)) : 'Agent'
      railItems.push({
        id: row.key,
        kind: row.item.source === 'human' ? 'prompt' : 'ai',
        queued: row.item.source === 'human' && row.item.state === 'open',
        text: row.item.title,
        when: minute(row.at),
        who,
      })
    } else if (row.kind === 'ai') {
      railItems.push({ id: row.key, kind: 'ai', text: row.item.text, when: minute(row.at), who: 'AI' })
    } else if (row.kind === 'said' && row.first) {
      const author = row.item.author ?? ''
      const handle = author ? handleOf(author) : 'AI'
      railItems.push({
        id: row.key,
        kind: directed(row.item) ? 'prompt' : 'chat',
        text: row.item.text,
        when: minute(row.item.at),
        who: author && handle.startsWith('0x') ? Mention.short(author) : handle,
      })
    }
  }
  for (let i = 0; i < railItems.length - 1; i++) {
    const current = railItems[i]!
    const next = railItems[i + 1]!
    if (current.kind === 'prompt' && next.kind === 'ai') current.reply = next.text
  }
  const selectedIndex = selectedKey === undefined ? -1 : railItems.findIndex((item) => item.id === selectedKey)
  const railIndex = selectedIndex >= 0 ? selectedIndex : visibleIndex
  const release = () => {
    setSelectedKey(undefined)
    if (intent.current === 'gliding') intent.current = 'reading'
  }
  const jumpToKey = useCallback(
    (key: string) => {
      const element = list.current
      const node = document.getElementById(railElementId(key))
      if (!element || !node) return false
      setSelectedKey(key)
      intent.current = 'gliding'
      const row = node.getBoundingClientRect()
      const frame = element.getBoundingClientRect()
      if (row.top < frame.top || row.bottom > frame.bottom - Limits.WebScroll.railPeekPx) {
        const top = row.top - frame.top + element.scrollTop - Limits.WebScroll.scrollTopPadPx
        const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
        element.scrollTo({ behavior: reduce ? 'auto' : 'smooth', top })
      }
      setFlashed(key)
      if (flashTimer.current) clearTimeout(flashTimer.current)
      flashTimer.current = setTimeout(() => setFlashed((current) => (current === key ? null : current)), Limits.WebScroll.flashMs)
      if (glideTimer.current) clearTimeout(glideTimer.current)
      glideTimer.current = setTimeout(() => {
        if (intent.current === 'gliding') intent.current = 'reading'
      }, Limits.WebScroll.flashMs)
      return true
    },
    [railElementId],
  )
  const jumpToRail = useCallback(
    (item: RailItem) => {
      jumpToKey(item.id)
    },
    [jumpToKey],
  )
  const jumpToIndex = useCallback(
    (index: number) => {
      const target = railItems[index]
      if (target) jumpToRail(target)
    },
    [railItems, jumpToRail],
  )
  const jumpLatest = useCallback(() => {
    const element = list.current
    if (!element) return
    intent.current = 'following'
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    element.scrollTo({ behavior: reduce ? 'auto' : 'smooth', top: element.scrollHeight })
    setScrolledUp(false)
    setUnread(undefined)
    setSelectedKey(undefined)
    if (railItems.length) setVisibleIndex(railItems.length - 1)
  }, [railItems.length])
  const jumpFirstNew = useCallback(() => {
    if (unread && jumpToKey(unread.first)) setUnread(undefined)
    else jumpLatest()
  }, [unread, jumpToKey, jumpLatest])
  const toggleGroup = (key: string) =>
    setOpenGroups((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const named = (address: string) => {
    const handle = handleOf(address)
    return handle.startsWith('0x') ? Mention.short(address) : `@${handle}`
  }
  const react = mine ? (item: Outbox.Shown) => (item.sending ? undefined : (anchor: HTMLElement) => setPicking({ anchor, id: item.id })) : undefined
  const reply = props.onThread ? (item: Outbox.Shown) => (item.sending ? undefined : () => props.onThread?.(item.id)) : undefined
  const toggle = (item: Said, emoji: string, on: boolean) => {
    if (!mine) return
    const before = item.reactions ?? []
    const request = send(id, item.id, emoji, on, mine.address)
    setReactions(item.id, flip(before, emoji, mine.address, on))
    request.then(
      (reactions) => setReactions(item.id, reactions),
      (error: unknown) => {
        setReactions(item.id, before)
        setProblem({ text: reason(error) })
      },
    )
  }
  const under = (item: Outbox.Shown) => (
    <>
      {item.sending === 'failed' && item.client && <Unsent client={item.client} error={item.error} />}
      {item.node && props.items && <Item items={props.items} node={item.node} />}
      <Chips
        me={mine?.address}
        name={named}
        onAdd={react?.(item)}
        onToggle={mine ? (emoji, on) => toggle(item, emoji, on) : undefined}
        reactions={item.reactions}
      />
      {item.replies && props.onThread && (
        <ThreadLink
          lit={props.thread === item.id}
          name={named}
          now={now}
          onOpen={() => props.onThread?.(item.id)}
          onWarm={() => Local.warm(`replies:${id}:${item.id}`, () => Api.replies(id, item.id))}
          replies={item.replies}
          to={`${base}/t/${item.id}`}
        />
      )}
    </>
  )
  const picked = picking ? messages.find((item) => item.id === picking.id) : undefined

  const steerable = !!mine && !archived && (props.steer !== false || asks)
  const statusNow =
    props.now ??
    Now.describe(props.swarm, {
      archived,
      canSteer: steerable,
      me: wallet.session?.address ?? wallet.address,
      ownAi: props.config?.ownAi,
    })
  useEffect(() => setDetailOpen(false), [statusNow.detail])
  const focused = props.focus === undefined ? undefined : listed.find((row) => (row.kind === 'said' || row.kind === 'ai') && row.item.id === props.focus)?.key
  useLayoutEffect(() => {
    if (!focused) return
    if (folded) setAll(true)
    else jumpToKey(focused)
  }, [focused, folded, jumpToKey])
  const stuck = halt?.why === 'stuck' && !archived ? Drive.plain(Drive.reason(halt)).replace(/^Stuck, here's why:\s*/, '') : undefined
  const active = Activity.activeThreads(props.swarm, props.agents)
  const { label: threadStatusWord, state: threadStatus } = crewStatus(statusNow)
  const crewPaused = threadStatus !== 'live'
  const showCrewBar = !archived && props.board === undefined && (active.threads.length > 0 || active.done > 0 || active.queued > 0)
  const workerByItem = new Map((props.swarm.board?.workers ?? []).map((worker) => [worker.item, worker]))
  const peerById = new Map(peers.map((peer) => [peer.id, peer]))
  const todoLabel = (item: Drive.Item) => {
    const worker = workerByItem.get(item.id)
    if (worker) return crewPaused ? threadStatusWord : 'Worker thread · ' + duration(Math.max(0, now - worker.startedAt))
    if (item.state === 'flying') return crewPaused ? threadStatusWord : item.turn === null ? 'Worker thread' : 'Lead AI · working'
    if (item.state === 'held' && item.holder) {
      const peer = peerById.get(item.holder.agent)
      const owner = peer ? ' (' + named(peer.owner) + ')' : ''
      return 'Peer · ' + item.holder.name + owner
    }
    if (item.source === 'human' && item.state === 'open') {
      return statusNow.phase === 'working' || statusNow.phase === 'starting' ? 'Starting thread' : 'Waiting (' + statusNow.badge.toLowerCase() + ')'
    }
    if (item.state === 'open') return 'Queued'
    return todoWords[item.state]
  }
  const renderTodo = (row: Extract<Row, { kind: 'todo' }>) => {
    const lead = row.item.source === 'lead'
    const agented = row.item.source === 'agent'
    const by = row.item.by
    const count = row.item.replies ?? 0
    return (
      <div
        className="msg msg-todo-row"
        data-first={row.first}
        data-flash={flashed === row.key || undefined}
        data-item-id={row.item.id}
        data-last="true"
        data-lit={props.item === row.item.id || undefined}
        id={railElementId(row.key)}
        key={row.key}
      >
        {!row.first ? (
          <span className="avatar-gap" />
        ) : lead ? (
          props.onLead ? (
            <button aria-label="See every step the AI takes" className="avatar avatar-ai avatar-open" onClick={props.onLead} type="button">
              ✦
            </button>
          ) : (
            <span aria-hidden="true" className="avatar avatar-ai">
              ✦
            </span>
          )
        ) : by ? (
          <Avatar address={by} handle={handleOf(by)} />
        ) : (
          <Avatar address={agented ? 'agent' : 'backer'} handle={agented ? 'Agent' : 'Backer'} />
        )}
        <div className="msg-col">
          {row.first && (
            <p className="msg-who">
              {lead && props.onLead ? (
                <button className="msg-who-open" onClick={props.onLead} type="button">
                  <b>AI</b>
                </button>
              ) : by ? (
                <b style={{ color: tint(by) }}>{handleOf(by).startsWith('0x') ? Mention.short(by) : handleOf(by)}</b>
              ) : (
                <b>{lead ? 'AI' : agented ? 'Agent' : 'Backer'}</b>
              )}
              {lead && <span>lead · {Setup.agentSpec(props.swarm.setup?.model ?? Setup.fable) ?? 'ai'}</span>}
              {by && <span className="msg-aimed">to the AI</span>}
              <Link className="msg-time" keep title="Link to item" to={`${base}/i/${row.item.id}`}>
                <time dateTime={new Date(row.at).toISOString()}>{minute(row.at)}</time>
              </Link>
            </p>
          )}
          {(() => {
            const topic = Topic.splitTitle(row.item.title)
            return (
              <button
                className="msg-todo"
                data-state={crewPaused && (row.item.state === 'flying' || row.item.state === 'held') ? threadStatus : row.item.state}
                disabled={!props.onItem}
                onClick={() => props.onItem?.(row.item)}
                type="button"
              >
                <strong className="msg-todo-title">
                  <Inline text={topic.title} />
                </strong>
                <small className="msg-todo-tag">
                  <b>{todoLabel(row.item)}</b>
                  {topic.detail && ' · ' + topic.detail}
                  {row.item.why && ' · ' + row.item.why}
                </small>
              </button>
            )
          })()}
          {count > 0 && (
            <button aria-pressed={props.item === row.item.id} className="msg-thread" onClick={() => props.onItem?.(row.item)} type="button">
              <b>
                {count} {count === 1 ? 'reply' : 'replies'}
              </b>
            </button>
          )}
        </div>
      </div>
    )
  }
  const placeholder = ai ? (stuck ? 'Tell the AI what to try next to wake it…' : 'Tell the AI what to try next…') : 'Chat with riders in this room…'
  let foot: ReactNode
  if (archived) foot = null
  else if (door.at === 'loading' || door.at === 'offline')
    foot = (
      <div aria-busy={spoken.busy || undefined} className="chat-bar chat-bar-wait field">
        <textarea aria-label={placeholder} disabled placeholder={spoken.busy ? spoken.line : placeholder} rows={1} />
      </div>
    )
  else if (door.at === 'naming') foot = <Username />
  else
    foot = (
      <div className="chat-bar field">
        {options.length > 0 && (
          <ol className="chat-mentions" role="listbox">
            {options.map((option, index) => (
              <li key={option.handle}>
                <button
                  aria-selected={index === pick}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => complete(option.handle)}
                  role="option"
                  type="button"
                >
                  <b data-swarm={option.handle === 'swarm'}>{option.handle === 'swarm' ? '✦ AI' : `@${option.handle}`}</b>
                  {option.hint && <span>{option.hint}</span>}
                </button>
              </li>
            ))}
          </ol>
        )}
        <textarea
          aria-label={ai ? (asks ? 'What should the swarm do?' : 'Tell the AI what to try next') : 'Chat with riders in this room'}
          onChange={(event) => {
            setText(event.target.value)
            if (door.at === 'sent') go({ type: 'typed' })
            setCaret(event.target.selectionStart)
            setPick(0)
            setClosed(false)
            if (mine && Date.now() - typed.current > Limits.WebRoom.typedMs) {
              typed.current = Date.now()
              Wire.line(id)?.typing()
            }
          }}
          onKeyDown={keys}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          placeholder={placeholder}
          ref={placed}
          rows={1}
          value={text}
        />
        <button
          aria-busy={spoken.busy || undefined}
          aria-label={
            door.at === 'reading' || door.at === 'signing-in'
              ? 'Sign in and send'
              : door.at === 'joining'
                ? 'Back it and send'
                : steering
                  ? asks
                    ? 'Add it to the board'
                    : 'Steer it'
                  : 'Send'
          }
          className="chat-send"
          disabled={!text.trim() || spoken.busy}
          onClick={press}
          ref={sender}
          type="button"
        >
          ↑
        </button>
      </div>
    )

  return (
    <section aria-label="Chat" className="chat">
      {props.now && props.now.phase !== 'archived' && (
        <div className="room-notice" data-mood={props.now.mood} data-phase={props.now.phase} role="status">
          <div className="room-notice-inner">
            <div className="room-notice-row">
              <div className="room-notice-main">
                <i aria-hidden="true" className="room-notice-dot" />
                <p className="room-notice-text" title={props.now.headline}>
                  {props.now.headline}
                </p>
                {props.now.pool && props.now.pool.length > 0 && (
                  <div aria-label="Subscription pool" className="room-notice-pool">
                    {props.now.pool.map((slot) => (
                      <span
                        className="room-notice-chip"
                        data-state={slot.state}
                        key={slot.rider}
                        title={slot.state === 'resting' && slot.until ? 'Limit resets at ' + minute(slot.until) : undefined}
                      >
                        <i aria-hidden="true" />
                        {slot.label === 'You' ? 'You' : named(slot.rider)}
                        {' · '}
                        {slot.state === 'resting' && slot.until ? minute(slot.until) : slot.state === 'active' ? 'running' : 'ready'}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="room-notice-acts">
                {(props.now.detail || props.now.secondaryCta) && (
                  <button aria-expanded={detailOpen} className="room-notice-more" onClick={() => setDetailOpen((open) => !open)} type="button">
                    {detailOpen ? 'Hide' : 'Details'}
                  </button>
                )}
                {props.now.cta && (
                  <button
                    className="room-notice-cta"
                    onClick={(event) => {
                      const action = props.now?.cta?.action
                      if (!action) return
                      if (action === 'ai') {
                        setAi(true)
                        focus(text.length)
                      } else props.onAction?.(action, event.currentTarget)
                    }}
                    type="button"
                  >
                    {props.now.cta.label}
                  </button>
                )}
              </div>
            </div>
            {detailOpen && (props.now.detail || props.now.secondaryCta) && (
              <div className="room-notice-extra">
                {props.now.detail && <pre className="room-notice-detail">{props.now.detail}</pre>}
                {props.now.secondaryCta && (
                  <button
                    className="room-notice-secondary"
                    onClick={(event) => {
                      const action = props.now?.secondaryCta?.action
                      if (action) props.onAction?.(action, event.currentTarget)
                    }}
                    type="button"
                  >
                    {props.now.secondaryCta.label}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {showCrewBar && (
        <div aria-label="Active crew" className="crew-bar" data-status={threadStatus}>
          <div className="crew-card">
            <div className="crew-head">
              {active.threads.length > 0 ? (
                <button aria-expanded={allThreads} className="crew-toggle" onClick={() => setAllThreads((open) => !open)} type="button">
                  <i aria-hidden="true" className="crew-dot" data-status={threadStatus} />
                  <b>
                    {active.threads.length === 1 ? '1 thread ' : String(active.threads.length) + ' threads '}
                    {crewPaused ? threadStatusWord.toLowerCase() : 'running'}
                  </b>
                  {active.queued > 0 && <span>· {active.queued} queued</span>}
                  {active.done > 0 && <span>· {active.done} done</span>}
                </button>
              ) : (
                <span className="crew-summary">
                  <i aria-hidden="true" className="crew-dot" data-status="paused" />
                  <b>No agents running</b>
                  {active.queued > 0 && <span>· {active.queued} queued</span>}
                  {active.done > 0 && <span>· {active.done} done</span>}
                </span>
              )}
              <span className="crew-acts">
                {active.threads.length > 0 && (
                  <button aria-expanded={allThreads} className="crew-link" onClick={() => setAllThreads((open) => !open)} type="button">
                    {allThreads ? 'Hide' : 'Show'}
                  </button>
                )}
                {props.onAction && (
                  <button className="crew-link" onClick={(event) => props.onAction?.('traces', event.currentTarget)} type="button">
                    {active.threads.length === 0 ? 'Past traces →' : crewPaused ? 'Traces →' : 'Watch them →'}
                  </button>
                )}
              </span>
            </div>
            {active.threads.length > 0 && allThreads && (
              <ul className="crew-list">
                {active.threads.map((entry) => {
                  const isLit =
                    (entry.kind === 'branch' && props.agent === entry.branch.id) ||
                    (entry.kind === 'worker' && props.item === entry.item.id) ||
                    (entry.kind === 'peer' && (entry.item ? props.item === entry.item.id : props.peer === entry.peer.id))
                  const rowTitle = entry.kind === 'branch' ? entry.branch.summary || (crewPaused ? '' : 'Open live trace') : entry.title
                  return (
                    <li key={entry.kind + ':' + String(entry.id)}>
                      <button
                        className="crew-item"
                        data-kind={entry.kind}
                        data-lit={isLit || undefined}
                        data-status={threadStatus}
                        onClick={() => {
                          if (entry.kind === 'worker') props.onItem?.(entry.item)
                          else if (entry.kind === 'lead') entry.item ? props.onItem?.(entry.item) : props.onLead?.()
                          else if (entry.kind === 'peer') entry.item ? props.onItem?.(entry.item) : props.onPeer?.(entry.peer.id)
                          else props.onAgent?.(entry.branch.id)
                        }}
                        type="button"
                      >
                        <i aria-hidden="true" className="crew-item-dot" data-status={threadStatus} />
                        <span className="crew-item-kind">
                          {entry.kind === 'peer' ? 'Peer · ' + entry.runner : entry.kind === 'branch' ? 'Subagent · ' + entry.runner : entry.runner}
                        </span>
                        {entry.kind === 'peer' && <span className="crew-item-who">{named(entry.owner)}</span>}
                        <span className="crew-item-title">
                          {entry.kind === 'worker' || (entry.kind === 'lead' && entry.id > 0) ? (
                            <small>#{entry.id}</small>
                          ) : entry.kind === 'peer' && entry.itemId !== null ? (
                            <small>#{entry.itemId}</small>
                          ) : null}
                          {rowTitle && <Inline text={rowTitle} />}
                        </span>
                        <span className="crew-item-state" data-status={threadStatus}>
                          {threadStatusWord}
                        </span>
                        <span className="crew-item-spec">{Setup.agentSpec(entry.model, entry.thinking) ?? entry.model}</span>
                        <span className="crew-item-meta">
                          {entry.kind === 'branch' ? spent(String(entry.spent)) : entry.startedAt ? duration(Math.max(0, now - entry.startedAt)) : ''}
                        </span>
                        <span aria-hidden="true" className="crew-item-open">
                          →
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      )}
      <div className="chat-frame">
        <PromptRail current={railIndex} elementId={railElementId} items={railItems} onCurrent={setVisibleIndex} onJump={jumpToRail} scroller={list} />
        <div
          aria-live="polite"
          className="chat-list"
          data-folded={folded || undefined}
          onScroll={(event) => {
            const element = event.currentTarget
            const nextMetrics = measure(element)
            const next = Scroll.nextIntent(intent.current, metrics.current, nextMetrics, 'scroll')
            metrics.current = nextMetrics
            if (next) intent.current = next
            setScrolledUp(intent.current !== 'following' && Scroll.distanceToEnd(nextMetrics) > 0)
            if (intent.current === 'following') {
              setUnread(undefined)
              setSelectedKey(undefined)
            }
          }}
          onPointerDown={release}
          onKeyDown={release}
          onWheel={(event) => {
            release()
            const element = event.currentTarget
            if (element.scrollHeight > element.clientHeight && Scroll.wheelsUp(event.deltaX, event.deltaY, event.ctrlKey)) intent.current = 'reading'
          }}
          ref={list}
        >
          {props.board}
          {feed.at === 'stale' && (
            <p className="chat-empty" role="status">
              Can't reach the chat. Trying again…
            </p>
          )}
          {folded && (
            <button aria-label="Earlier messages" className="chat-earlier chat-fold" onClick={() => setAll(true)} type="button">
              ↑ Earlier
            </button>
          )}
          {!folded && (earlier || moreItems) && (
            <button
              aria-busy={Feed.paging(feed) || undefined}
              className="chat-earlier"
              disabled={Feed.paging(feed)}
              onClick={() => void earliest()}
              type="button"
            >
              {Feed.paging(feed) ? 'Loading earlier…' : 'Earlier messages'}
            </button>
          )}
          {!loaded && <p className="chat-empty">{failed ? `Couldn't load the chat. ${failed}` : 'Loading…'}</p>}
          {loaded && !listed.length && !pendingAi.length && !archived && <p className="chat-empty">No messages yet.</p>}
          {collapsed.map((row, index) => {
            if (row.kind === 'done-group') {
              const open = openGroups.has(row.key)
              return (
                <div className="done-group" data-open={open || undefined} key={row.key}>
                  <button aria-expanded={open} className="done-group-toggle" onClick={() => toggleGroup(row.key)} type="button">
                    <span aria-hidden="true" className="done-group-mark">
                      {row.done > 0 ? '✓' : '·'}
                    </span>
                    <span className="done-group-label">{Stream.label(row)}</span>
                    <span className="done-group-act">{open ? 'Hide tasks' : 'Show tasks'}</span>
                  </button>
                  {open && (
                    <div className="done-group-list">
                      {row.items.map((itemRow, itemIndex) => renderTodo(itemIndex === 0 ? { ...itemRow, first: true } : itemRow))}
                    </div>
                  )}
                </div>
              )
            }
            if (row.kind === 'day')
              return (
                <p className="chat-day" key={row.key}>
                  <span>{row.label}</span>
                </p>
              )
            if (row.kind === 'backed')
              return (
                <div className="chat-event" id={railElementId(row.key)} key={row.key}>
                  <p>
                    <span aria-hidden="true">♥</span> <Words handles={handles} me={myNames} text={row.text} />
                  </p>
                </div>
              )
            if (row.kind === 'idle')
              return (
                <div className="chat-event chat-idle" id={railElementId(row.key)} key={row.key}>
                  <p>
                    <span aria-hidden="true">✦</span> {Chatter.clause(row.text)}
                    {row.count > 1 && <b>×{row.count}</b>}
                    <time dateTime={new Date(row.at).toISOString()}>{minute(row.at)}</time>
                  </p>
                </div>
              )
            if (row.kind === 'todo') {
              const afterGroup = collapsed[index - 1]?.kind === 'done-group'
              return renderTodo(afterGroup ? { ...row, first: true } : row)
            }
            if (row.kind === 'ai')
              return (
                <div
                  className="msg msg-ai"
                  data-first="true"
                  data-flash={flashed === row.key || undefined}
                  data-last="true"
                  data-lit={props.thread === row.item.id || props.focus === row.item.id || undefined}
                  data-msg-id={row.item.id}
                  id={railElementId(row.key)}
                  key={row.key}
                  tabIndex={-1}
                >
                  {props.onLead ? (
                    <button aria-label="See every step the AI takes" className="avatar avatar-ai avatar-open" onClick={props.onLead} type="button">
                      ✦
                    </button>
                  ) : (
                    <span aria-hidden="true" className="avatar avatar-ai">
                      ✦
                    </span>
                  )}
                  <div className="msg-col">
                    <p className="msg-who">
                      {props.onLead ? (
                        <button className="msg-who-open" onClick={props.onLead} type="button">
                          <b>AI</b>
                        </button>
                      ) : (
                        <b>AI</b>
                      )}
                      <span>lead · {Setup.agentSpec(props.swarm.setup?.model ?? Setup.fable) ?? 'ai'}</span>
                      <Link className="msg-time" keep title="Link to message" to={`${base}/m/${row.item.id}`}>
                        <time dateTime={new Date(row.at).toISOString()}>{minute(row.at)}</time>
                      </Link>
                      {row.count > 1 && <small className="msg-count">×{row.count}</small>}
                    </p>
                    {row.artifact ? (
                      <button className="msg-card" onClick={() => row.artifact && props.onArtifact(row.artifact.slug)} type="button">
                        <small>New result</small>
                        <b>
                          <Inline text={row.artifact.title} />
                        </b>
                        <span>Open →</span>
                      </button>
                    ) : (
                      (() => {
                        const topic = Topic.splitTitle(row.text)
                        return (
                          <div className="msg-bubble msg-topic">
                            {reply ? (
                              <button className="msg-topic-head" onClick={reply(row.item)} type="button">
                                <strong className="msg-topic-title">
                                  <Inline text={topic.title} />
                                </strong>
                              </button>
                            ) : (
                              <strong className="msg-topic-title">
                                <Inline text={topic.title} />
                              </strong>
                            )}
                            {topic.detail && (
                              <Fold>
                                <Inline text={topic.detail} />
                              </Fold>
                            )}
                          </div>
                        )
                      })()
                    )}
                    {under(row.item)}
                  </div>
                  <Acts onReact={react?.(row.item)} onReply={reply?.(row.item)} />
                </div>
              )
            const item = row.item
            const author = item.author ?? ''
            const handle = handleOf(author)
            const self = !!author && author.toLowerCase() === (me?.address ?? mine?.address ?? '').toLowerCase()
            const aimed = directed(item)
            return (
              <div
                className="msg"
                data-directed={aimed || undefined}
                data-first={row.first}
                data-last={row.last}
                data-lit={props.thread === item.id || props.focus === item.id || undefined}
                data-me={self}
                data-mentioned={!!me && item.mentions.includes(me.address)}
                data-flash={flashed === row.key || undefined}
                data-msg-id={item.id}
                data-sending={item.sending}
                id={railElementId(row.key)}
                key={row.key}
                tabIndex={-1}
              >
                {row.first ? <Avatar address={author} handle={handle} /> : <span className="avatar-gap" />}
                <div className="msg-col">
                  {row.first && (
                    <p className="msg-who">
                      <b style={{ color: tint(author) }}>{handle.startsWith('0x') ? Mention.short(author) : handle}</b>
                      {role(author) && <span>{role(author)}</span>}
                      <Link className="msg-time" keep title="Link to message" to={`${base}/m/${item.id}`}>
                        <time dateTime={new Date(item.at).toISOString()}>{minute(item.at)}</time>
                      </Link>
                      {aimed && <span className="msg-aimed">{item.node ? 'on the board' : 'to the AI'}</span>}
                    </p>
                  )}
                  <div className="msg-bubble">
                    <Fold>
                      <Markdown compact marks text={marked(item.text, handles, myNames)} />
                    </Fold>
                  </div>
                  {under(item)}
                </div>
                <Acts onReact={react?.(item)} onReply={reply?.(item)} />
              </div>
            )
          })}
          {pendingAi.map((entry) => {
            const author = entry.author
            const handle = handleOf(author)
            const sending = entry.state === 'queued' ? 'sending' : entry.state === 'sent' ? undefined : entry.state
            return (
              <div className="msg msg-todo-row" data-first="true" data-last="true" data-sending={sending} key={`ai:${entry.client}`}>
                <Avatar address={author} handle={handle} />
                <div className="msg-col">
                  <p className="msg-who">
                    <b style={{ color: tint(author) }}>{handle.startsWith('0x') ? Mention.short(author) : handle}</b>
                    <span className="msg-aimed">to the AI</span>
                    <time dateTime={new Date(entry.at).toISOString()}>{minute(entry.at)}</time>
                  </p>
                  <div className="msg-todo" data-sending={sending} data-state="open">
                    <span className="msg-todo-title">
                      <Inline text={entry.text.trim()} />
                    </span>
                    {entry.state !== 'failed' && (
                      <small className="msg-todo-tag">
                        <b>{entry.state === 'queued' ? 'Waiting for connection…' : entry.state === 'sent' ? 'Sent to AI' : 'Sending to AI…'}</b>
                      </small>
                    )}
                  </div>
                  {entry.state === 'failed' && <Unsent client={entry.client} error={entry.error} />}
                </div>
              </div>
            )
          })}
        </div>
        <NavigatorPill
          current={railIndex}
          currentWho={railItems[railIndex]?.who}
          newCount={unread?.count ?? 0}
          onFirstNew={jumpFirstNew}
          onJumpIndex={jumpToIndex}
          onLatest={jumpLatest}
          scrolledUp={scrolledUp}
          total={railItems.length}
        />
      </div>
      <footer className="chat-foot">
        <p className="chat-typing" data-on={typers.length > 0}>
          {typers.length ? (
            <>
              <i />
              <i />
              <i /> {typers.slice(0, 2).join(', ')} {typers.length === 1 ? 'is' : 'are'} typing
            </>
          ) : null}
        </p>
        {problem && (
          <p className="chat-error" role="alert">
            {problem.text}
          </p>
        )}
        {props.out}
        <div className="chat-compose">
          {((!archived && spoken.line && door.at !== 'loading') || steerable) && (
            <div className="compose-meta">
              {steerable && (
                <div className="compose-target">
                  <div aria-label="Message target" className="compose-switch" role="group">
                    <button
                      aria-pressed={ai}
                      className="compose-seg"
                      onClick={() => {
                        setAi(true)
                        focus(text.length)
                      }}
                      type="button"
                    >
                      <span aria-hidden="true">✦</span> To AI
                    </button>
                    <button
                      aria-pressed={!ai}
                      className="compose-seg"
                      onClick={() => {
                        setAi(false)
                        focus(text.length)
                      }}
                      type="button"
                    >
                      Chat
                    </button>
                  </div>
                  <span className="compose-hint">
                    {ai
                      ? stuck
                        ? 'Wakes the AI with your direction'
                        : asks
                          ? 'Adds a board item'
                          : 'Queues a task for the AI'
                      : Mention.steers(text)
                        ? 'Mentions @AI — steers the AI'
                        : 'Chat with riders only'}
                  </span>
                </div>
              )}
              {!archived && spoken.line && door.at !== 'loading' && (
                <p className="door-say" data-door={door.at} role="status">
                  <span>{spoken.line}</span>
                  {spoken.act && spoken.act !== 'name' && (
                    <button className="door-act" data-quiet={door.at === 'reading' || undefined} onClick={act} type="button">
                      {spoken.label}
                    </button>
                  )}
                </p>
              )}
            </div>
          )}
          {props.tray?.({
            ai: steerable
              ? () => {
                  setAi(true)
                  focus(text.length)
                }
              : undefined,
            note: text.trim(),
            stuck: ai ? undefined : stuck,
          })}
          {foot}
        </div>
      </footer>
      {door.at === 'signing-in' && (
        <SignIn
          config={props.config}
          onClose={() => go({ type: 'dismiss' })}
          onDone={() => undefined}
          why={Door.wanted(door) === 'send' ? "Your message goes out as soon as you're in." : 'Sign in to post in this room.'}
        />
      )}
      {picking && picked && mine && (
        <Picker
          anchor={picking.anchor}
          onClose={() => setPicking(undefined)}
          onPick={(emoji) =>
            toggle(
              picked,
              emoji,
              !(picked.reactions ?? []).some(
                (each) => each.emoji === emoji && each.who.some((address) => address.toLowerCase() === mine.address.toLowerCase()),
              ),
            )
          }
        />
      )}
    </section>
  )
})
