import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Branch, Config, Member, Reaction, Replied, Said, Update } from '../shared/Api.ts'
import * as Setup from '../shared/Setup.ts'
import * as Crew from '../shared/Crew.ts'
import * as Drive from '../shared/Drive.ts'
import * as Mention from '../shared/Mention.ts'
import * as Api from './api.ts'
import * as Local from './local.ts'
import * as Outbox from './outbox.ts'
import { Composer } from './Channel.tsx'
import { day, minute, spent } from './format.ts'
import { message as reason, useNow, useWallet } from './hooks.ts'
import { href, Link, useBase } from './router.tsx'
import { Inline, Markdown } from './Markdown.tsx'
import { Acts, Chips, flip, held, Picker, send } from './Reactions.tsx'
import { Avatar, type CrewStatus, type Items, Item, marked, tint, Unsent } from './Room.tsx'
import * as Topic from '../shared/Topic.ts'
import { AgentSteps, Steps } from './Traces.tsx'
import * as Work from './work.ts'
import * as Wire from './wire.ts'
import * as Limits from '../shared/Limits.ts'

type Loaded = { at: 'loading' } | { at: 'failed'; error: string } | { at: 'ready'; thread: Replied }

type ThreadBadge = { label: string; state: Crew.State | 'paused' | 'waiting' }

function effectiveBadge(crew: CrewStatus, state: ThreadBadge['state'], label: string): ThreadBadge {
  return state === 'working' && crew.state !== 'live' ? crew : { label, state }
}

function merge(list: readonly Said[], more: readonly Said[]): Said[] {
  if (!more.length) return [...list]
  const byId = new Map(list.map((item) => [item.id, item]))
  for (const item of more) byId.set(item.id, item)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

function stamped(at: number, now: number) {
  return day(at, now) === day(now, now) ? minute(at) : `${day(at, now)} ${minute(at)}`
}

function cached(swarm: string, id: number, topic: string | undefined) {
  return `replies:${swarm}:${id}${topic ? `:${topic}` : ''}`
}

function stored(swarm: string, id: number, topic: string | undefined): Loaded {
  const thread = Local.value<Replied>(cached(swarm, id, topic))
  return thread ? { at: 'ready', thread } : { at: 'loading' }
}

const preamblePattern =
  /^(?:context\s*[:.—–-]|you\s+work\s+in\s+a\s+public\s+swarm\s+repo|you\s+are\s+(?:one\s+branch|a\s+subagent|working\s+in\s+a\s+public\s+swarm)|(?:repo(?:sitory)?|branch|workspace|environment|instructions|rules|tools|deliverables?\s+path|output\s+format)\s*:)|\b(?:nanoversion(?:_read|_write)?|tools\.nanoversion_|\/api\/r\/|swarm\s+bucket|all\s+prior\s+artifacts\s+are\s+in|public\s+swarm\s+repo)\b/i

const goalLeadPattern = /^(?:your\s+)?(?:task|goal|assignment|objective|mission|job)\s*[:.]\s*/i

const inlineGoalMarker = /(?:^|\n\s*|\.\s+)(?:your\s+)?(?:task|goal|assignment|objective|mission|job)\s*[:.]\s*/i

function splitSentences(text: string): string[] {
  const parts: string[] = []
  let parens = 0
  let braces = 0
  let brackets = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '(') parens += 1
    else if (ch === ')' && parens > 0) parens -= 1
    else if (ch === '{') braces += 1
    else if (ch === '}' && braces > 0) braces -= 1
    else if (ch === '[') brackets += 1
    else if (ch === ']' && brackets > 0) brackets -= 1
    else if (ch === '.' && parens === 0 && braces === 0 && brackets === 0) {
      const next = text[i + 1]
      if (next === ' ' || next === '\n' || next === '\t') {
        const piece = text.slice(start, i + 1).trim()
        if (piece) parts.push(piece)
        start = i + 1
      }
    }
  }
  const tail = text.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

function splitPrompt(raw: string): { goal: string; preamble: string | null } {
  const trimmed = raw.trim()
  if (!trimmed) return { goal: '', preamble: null }

  const marker = inlineGoalMarker.exec(trimmed)
  if (marker && marker.index > 0) {
    const before = trimmed.slice(0, marker.index + (marker[0].startsWith('.') ? 1 : 0)).trim()
    const after = trimmed.slice(marker.index + marker[0].length).trim()
    if (before && preamblePattern.test(before)) {
      return { goal: after, preamble: before }
    }
  }

  const paragraphs = trimmed
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (paragraphs.length > 1) {
    let taken = 0
    while (taken < paragraphs.length && preamblePattern.test(paragraphs[taken]!)) taken += 1
    if (taken > 0) {
      const preamble = paragraphs.slice(0, taken).join('\n\n')
      const rest = paragraphs.slice(taken).join('\n\n').replace(goalLeadPattern, '').trim()
      return { goal: rest, preamble }
    }
  }

  const lines = trimmed
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length > 1) {
    let taken = 0
    while (taken < lines.length && preamblePattern.test(lines[taken]!)) taken += 1
    if (taken > 0) {
      const preamble = lines.slice(0, taken).join('\n')
      const rest = lines.slice(taken).join('\n').replace(goalLeadPattern, '').trim()
      return { goal: rest, preamble }
    }
  }

  if (preamblePattern.test(trimmed)) {
    const sentences = splitSentences(trimmed)
    let taken = 0
    while (taken < sentences.length && preamblePattern.test(sentences[taken]!)) taken += 1
    if (taken > 0) {
      const preamble = sentences.slice(0, taken).join(' ')
      const rest = sentences.slice(taken).join(' ').replace(goalLeadPattern, '').trim()
      return { goal: rest, preamble }
    }
    return { goal: '', preamble: trimmed }
  }

  const cleaned = Topic.subagentTask(trimmed)
  if (cleaned !== trimmed) {
    const idx = cleaned ? trimmed.indexOf(cleaned) : trimmed.length
    const before = idx > 0 ? trimmed.slice(0, idx).trim() : null
    return { goal: cleaned, preamble: before || (cleaned ? null : trimmed) }
  }

  return { goal: trimmed.replace(goalLeadPattern, '').trim(), preamble: null }
}

function ThreadHeader(props: {
  badge?: ThreadBadge | undefined
  closeLabel: string
  copied?: boolean | undefined
  meta?: readonly string[] | undefined
  onClose: () => void
  onCopy?: (() => void) | undefined
  title: ReactNode
}) {
  const meta = (props.meta ?? []).filter(Boolean)
  return (
    <header className="thread-head">
      <button aria-label={props.closeLabel} className="thread-close" onClick={props.onClose} type="button">
        <span aria-hidden="true" className="thread-x">
          ×
        </span>
        <span aria-hidden="true" className="thread-back">
          ‹
        </span>
      </button>
      <div className="thread-head-main">
        <div className="thread-head-top">
          <b className="thread-head-title">{props.title}</b>
          {props.badge && (
            <span className="thread-status" data-state={props.badge.state}>
              <i aria-hidden="true" />
              {props.badge.label}
            </span>
          )}
        </div>
        {meta.length > 0 && (
          <div className="thread-head-meta">
            {meta.map((item, index) => (
              <span key={index}>
                {index > 0 && <i aria-hidden="true">·</i>}
                {item}
              </span>
            ))}
          </div>
        )}
      </div>
      {props.onCopy && (
        <button aria-label="Copy link to thread" className="thread-copy" onClick={props.onCopy} title="Copy link" type="button">
          {props.copied ? 'Copied' : 'Link'}
        </button>
      )}
    </header>
  )
}

export type Voice = { address: string; name: string }

export function ChatThread(props: {
  badge?: ThreadBadge | undefined
  config: Config | undefined
  focus?: number | undefined
  head?: ReactNode | ((ctx: { handleOf: (address: string) => string }) => ReactNode)
  updates?: readonly Update[] | undefined
  hideEmptyRule?: boolean | undefined
  id: number
  items?: Items | undefined
  link?: string | undefined
  members?: readonly Member[] | undefined
  meta?: readonly string[] | undefined
  onClose: () => void
  placeholder?: string | undefined
  sub?: string | undefined
  swarm: string
  title?: ReactNode
  topic?: string | undefined
  voice?: Voice | undefined
}) {
  const id = props.id
  const swarm = props.swarm
  const base = useBase(swarm)
  const threadPath = props.link ?? `${base}/t/${id}`
  const [copied, setCopied] = useState(false)
  const [flashed, setFlashed] = useState<number>()
  const topic = props.topic
  const wallet = useWallet()
  const now = useNow(Limits.Clock.minuteMs)
  const place = `thread:${swarm}:${id}${topic ? `:${topic}` : ''}`
  const [state, setState] = useState<Loaded>(() => stored(swarm, id, topic))
  const [picking, setPicking] = useState<{ anchor: HTMLElement; id: number }>()
  const [problem, setProblem] = useState<string>()
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const last = useRef(0)

  const load = useCallback(
    async (after: number) => {
      try {
        const got = after ? await Api.replies(swarm, id, after, topic) : await Local.load(cached(swarm, id, topic), () => Api.replies(swarm, id, 0, topic))
        setState((current) =>
          current.at === 'ready' && after
            ? { at: 'ready', thread: { ...got, replies: merge(current.thread.replies, got.replies) } }
            : { at: 'ready', thread: got },
        )
      } catch (error) {
        if (!after) setState({ at: 'failed', error: reason(error) })
      }
    },
    [id, swarm, topic],
  )

  useEffect(() => {
    const kept = stored(swarm, id, topic)
    setState(kept)
    stick.current = true
    void load(kept.at === 'ready' ? (kept.thread.replies.at(-1)?.id ?? 0) : 0)
  }, [load])

  const update = (change: (thread: Replied) => Replied) =>
    setState((current) => (current.at === 'ready' ? { at: 'ready', thread: change(current.thread) } : current))

  useEffect(() => {
    if (state.at === 'ready') Local.change<Replied>(cached(swarm, id, topic), (current) => (current === state.thread ? current : state.thread))
  }, [state])

  const reacted = (message: number, reactions: Reaction[]) =>
    update((thread) =>
      thread.parent.id === message
        ? { ...thread, parent: { ...thread.parent, reactions: held(swarm, message, reactions) } }
        : { ...thread, replies: thread.replies.map((item) => (item.id === message ? { ...item, reactions: held(swarm, message, reactions) } : item)) },
    )

  const top = state.at === 'ready' ? state.thread.parent.id : id
  const aimed = top === id ? undefined : id

  Wire.useWire(swarm, 'room', (signal) => {
    if (signal.type === 'said' && signal.message.parent === top && signal.message.node === topic)
      update((thread) => ({ ...thread, next: Math.max(thread.next, signal.message.id), replies: merge(thread.replies, [signal.message]) }))
    if (signal.type === 'reacted') reacted(signal.id, signal.reactions)
    if (signal.type === 'replies' && signal.id === top) update((thread) => ({ ...thread, parent: { ...thread.parent, replies: signal.replies } }))
    if (signal.type === 'stir' && signal.cause === 'welcome') void load(last.current)
  })

  const thread = state.at === 'ready' ? state.thread : undefined
  const drafts = Outbox.useDrafts(place)
  const outbox = Outbox.shown(place, thread?.replies ?? [], drafts)
  const landed = outbox.confirmed.join()
  useEffect(() => {
    for (const client of outbox.confirmed) Outbox.forget(client)
  }, [landed])
  const count = outbox.shown.length
  last.current = thread?.replies.at(-1)?.id ?? 0

  const found = useRef(false)
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const lit = aimed !== undefined && !found.current ? element.querySelector<HTMLElement>('.msg[data-lit]') : null
    if (lit) {
      found.current = true
      stick.current = false
      element.scrollTop = lit.offsetTop - element.clientHeight / Limits.WebRoom.litShare
    } else if (stick.current) element.scrollTop = element.scrollHeight
  }, [count, state.at, outbox.shown.at(-1)?.client])

  const me = wallet.session?.address
  const member = !!thread?.me?.member
  const called = new Map([
    ...(props.members ?? []).map((each) => [each.address.toLowerCase(), each.handle] as const),
    ...(thread?.members ?? []).map((each) => [each.address.toLowerCase(), each.handle] as const),
  ])
  const handleOf = (address: string) => called.get(address.toLowerCase()) ?? Mention.short(address)
  const named = (address: string) => {
    const handle = handleOf(address)
    return handle.startsWith('0x') ? Mention.short(address) : `@${handle}`
  }
  const handles = new Set((thread?.members ?? []).flatMap((each) => [each.handle, Mention.handle(each.address)]))
  const mine = new Set(thread?.me ? [thread.me.handle, Mention.handle(thread.me.address)] : [])

  const toggle = (message: Said, emoji: string, on: boolean) => {
    if (!me) return
    const before = message.reactions ?? []
    const request = send(swarm, message.id, emoji, on, me)
    reacted(message.id, flip(before, emoji, me, on))
    setProblem(undefined)
    request.then(
      (reactions) => reacted(message.id, reactions),
      (error: unknown) => {
        reacted(message.id, before)
        setProblem(reason(error))
      },
    )
  }

  const line = (item: Outbox.Shown, lead: boolean) => {
    const author = item.author
    const react = member && !item.sending ? (anchor: HTMLElement) => setPicking({ anchor, id: item.id }) : undefined
    return (
      <li
        className="msg"
        data-first="true"
        data-flash={flashed === item.id || undefined}
        data-lead={lead || undefined}
        data-lit={(!lead && (item.id === aimed || item.id === props.focus)) || undefined}
        data-msg-id={item.id}
        data-sending={item.sending}
        key={lead ? 'lead' : Outbox.key(item)}
        tabIndex={-1}
      >
        {item.peer ? (
          <Avatar address={`peer:${item.peer.id}`} handle={item.peer.name} />
        ) : author ? (
          <Avatar address={author} handle={handleOf(author)} />
        ) : props.voice && !lead ? (
          <Avatar address={props.voice.address} handle={props.voice.name} />
        ) : (
          <span aria-hidden="true" className="avatar avatar-ai">
            ✦
          </span>
        )}
        <div className="msg-col">
          <p className="msg-who">
            <b style={item.peer ? { color: tint(`peer:${item.peer.id}`) } : author ? { color: tint(author) } : undefined}>
              {item.peer ? item.peer.name : author ? named(author).replace(/^@/, '') : props.voice && !lead ? props.voice.name : 'AI'}
            </b>
            {item.peer && <span>agent</span>}
            <Link className="msg-time" keep title="Link to message" to={lead ? `${base}/m/${item.id}` : `${threadPath}/m/${item.id}`}>
              <time dateTime={new Date(item.at).toISOString()}>{stamped(item.at, now)}</time>
            </Link>
          </p>
          <div className="msg-bubble">
            {author ? (
              <Markdown compact marks text={marked(item.text, handles, mine)} />
            ) : (
              <Inline links text={item.text.replace(/^(Update|New artifact): /, '')} />
            )}
          </div>
          {lead && item.node && props.items && <Item items={props.items} node={item.node} />}
          {item.sending === 'failed' && item.client && <Unsent client={item.client} error={item.error} />}
          <Chips me={me} name={named} onAdd={react} onToggle={member ? (emoji, on) => toggle(item, emoji, on) : undefined} reactions={item.reactions} />
        </div>
        <Acts onReact={react} />
      </li>
    )
  }

  useEffect(() => {
    if (props.focus === undefined || !thread) return
    const target = props.focus
    const frame = requestAnimationFrame(() => {
      const node = scroller.current?.querySelector<HTMLElement>(`[data-msg-id="${target}"]`)
      if (!node) return
      const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
      node.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })
      setFlashed(target)
      setTimeout(() => setFlashed((current) => (current === target ? undefined : current)), Limits.WebScroll.flashMs)
    })
    return () => cancelAnimationFrame(frame)
  }, [props.focus, thread?.replies.length])

  const picked = picking && thread ? [thread.parent, ...thread.replies].find((item) => item.id === picking.id) : undefined
  const headerMeta = [...(props.meta ?? []), ...(props.sub ? [props.sub] : []), ...(count > 0 ? [`${count} ${count === 1 ? 'reply' : 'replies'}`] : [])]

  return (
    <aside
      aria-label="Thread"
      className="chat-thread"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || picking || event.defaultPrevented) return
        event.preventDefault()
        props.onClose()
        requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.chat .chat-bar textarea')?.focus({ preventScroll: true }))
      }}
    >
      <ThreadHeader
        badge={props.badge}
        closeLabel="Close the thread"
        copied={copied}
        meta={headerMeta}
        onClose={props.onClose}
        onCopy={() => {
          const url = location.origin + href(threadPath)
          void navigator.clipboard?.writeText(url).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), Limits.WebScroll.flashMs)
          })
        }}
        title={props.title ?? 'Thread'}
      />
      <div
        className="thread-body chat-thread-body"
        onScroll={(event) => {
          const element = event.currentTarget
          stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60
        }}
        ref={scroller}
      >
        {state.at === 'loading' && !props.head && <p className="chat-empty">Loading…</p>}
        {state.at === 'failed' && <p className="chat-empty">Couldn't load the replies. {state.error}</p>}
        {(thread || props.head || outbox.shown.length > 0) && (
          <ol aria-label="Messages" className="talk chat-thread-list">
            {typeof props.head === 'function'
              ? props.head({ handleOf })
              : (props.head ??
                (() => {
                  if (!thread) return null
                  const parent = thread.parent
                  if (parent.author === null && props.updates?.length) {
                    const matched = props.updates.find((one) => Math.abs(one.at - parent.at) < Limits.WebNow.updateMatchMs)
                    if (matched && matched.text.length > parent.text.length) {
                      return line({ ...parent, text: matched.text }, true)
                    }
                  }
                  return line(parent, true)
                })())}
            {thread && (count > 0 || !props.hideEmptyRule) && (
              <li aria-hidden="true" className="chat-thread-rule">
                <span>{count ? `${count} ${count === 1 ? 'reply' : 'replies'}` : 'No replies yet'}</span>
              </li>
            )}
            {outbox.shown.map((item) => line(item, false))}
          </ol>
        )}
      </div>
      {problem && (
        <p className="chat-error chat-thread-error" role="alert">
          {problem}
        </p>
      )}
      <Composer
        autoFocus
        config={props.config}
        disabled={thread?.me && !member ? 'Back this swarm to reply.' : undefined}
        label="Reply in thread"
        onPost={async (text) => {
          if (!me) return
          stick.current = true
          Outbox.send(place, { after: Math.max(id, last.current), author: me, parent: top, text, topic })
        }}
        placeholder={props.placeholder ?? 'Reply…'}
      />
      {picking && picked && (
        <Picker
          anchor={picking.anchor}
          onClose={() => setPicking(undefined)}
          onPick={(emoji) =>
            toggle(
              picked,
              emoji,
              !(picked.reactions ?? []).some((each) => each.emoji === emoji && each.who.some((address) => address.toLowerCase() === me?.toLowerCase())),
            )
          }
        />
      )}
    </aside>
  )
}

const agentWords: Record<Crew.State, string> = { done: 'Done', failed: 'Failed', starved: 'Out of money', stopped: 'Stopped', working: 'Working' }

function AgentHead(props: { branch: Branch; crew: CrewStatus; helpers: readonly Crew.Member[]; member: Crew.Member; swarm: string }) {
  const { branch, helpers, member, swarm } = props
  const live = member.state === 'working' && props.crew.state === 'live'
  const { goal, preamble } = splitPrompt(branch.task)
  return (
    <>
      {(goal || preamble) && (
        <li className="agent-task" data-lead="true">
          {goal && (
            <div className="agent-task-goal">
              <Markdown compact text={goal} />
            </div>
          )}
          {preamble && (
            <details className="agent-context">
              <summary>Prompt context</summary>
              <div className="agent-context-body">
                <Markdown compact text={preamble} />
              </div>
            </details>
          )}
        </li>
      )}
      <li aria-hidden="true" className="chat-thread-rule">
        <span>{live ? 'Live traces' : 'Traces'}</span>
      </li>
      <li className="msg msg-traces" data-first="true">
        <div className="msg-col">
          <section aria-label="Agent traces" className="item-work item-work-agent">
            <AgentSteps id={swarm} live={live} who={branch.who} />
          </section>
        </div>
      </li>
      {member.told && (
        <li className="msg" data-first="true">
          <Avatar address={`agent:${member.id}`} handle={member.title} />
          <div className="msg-col">
            <p className="msg-who">
              <b>{member.title}</b>
            </p>
            <div className="msg-bubble">
              <Inline text={member.told} />
            </div>
            {member.blockers && (
              <p className="msg-todo-tag">
                <b>Blocked</b> · {member.blockers}
              </p>
            )}
          </div>
        </li>
      )}
      {helpers.map((helper) => (
        <li className="msg" data-first="true" key={helper.id}>
          <Avatar address={`agent:${helper.id}`} handle={helper.title} />
          <div className="msg-col">
            <p className="msg-who">
              <b>{helper.title}</b>
              <span>
                {effectiveBadge(props.crew, helper.state, agentWords[helper.state]).label.toLowerCase()} · {spent(String(helper.spent))} spent
              </span>
            </p>
            {helper.summary && (
              <div className="msg-bubble">
                <Inline text={helper.summary} />
              </div>
            )}
          </div>
        </li>
      ))}
    </>
  )
}

export function AgentThread(props: {
  branches: readonly Branch[]
  config: Config | undefined
  crew: CrewStatus
  id: number
  onClose: () => void
  root: number | undefined
  setup?: Setup.Setup | null | undefined
  swarm: string
}) {
  const branch = props.branches.find((each) => each.id === props.id)
  const member = branch ? Crew.member(branch) : undefined
  const helpers = props.branches.filter((each) => each.parent === props.id).map(Crew.member)
  const title = member?.title ?? 'Agent'
  const spec = member ? Setup.agentSpec(member.model, member.thinking) : null
  const badge = member ? effectiveBadge(props.crew, member.state, agentWords[member.state]) : undefined
  const meta = member ? [spec ?? '', `${spent(String(member.spent))} spent`].filter(Boolean) : undefined
  if (branch && member && props.root !== undefined)
    return (
      <ChatThread
        badge={badge}
        config={props.config}
        head={<AgentHead branch={branch} crew={props.crew} helpers={helpers} member={member} swarm={props.swarm} />}
        hideEmptyRule
        id={props.root}
        meta={meta}
        onClose={props.onClose}
        placeholder={`Message ${member.title}…`}
        swarm={props.swarm}
        title={title}
        topic={Drive.topicOf('agent', props.id)}
        voice={{ address: `agent:${member.id}`, name: member.title }}
      />
    )
  return (
    <aside
      aria-label="Agent"
      className="chat-thread"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        props.onClose()
      }}
    >
      <ThreadHeader badge={badge} closeLabel="Close the agent" meta={meta} onClose={props.onClose} title={title} />
      <div className="thread-body chat-thread-body">
        {!branch || !member ? (
          <p className="chat-empty">This agent is gone.</p>
        ) : (
          <ol aria-label="Messages" className="talk chat-thread-list">
            <AgentHead branch={branch} crew={props.crew} helpers={helpers} member={member} swarm={props.swarm} />
          </ol>
        )}
      </div>
    </aside>
  )
}

const itemWords: Record<Drive.ItemState, string> = { dead: 'Dead end', done: 'Done', flying: 'Working', held: 'Taken', open: 'Open' }

const itemBadgeState: Record<Drive.ItemState, ThreadBadge['state']> = {
  dead: 'failed',
  done: 'done',
  flying: 'working',
  held: 'starved',
  open: 'stopped',
}

export function ItemThread(props: {
  config: Config | undefined
  crew: CrewStatus
  focus?: number | undefined
  item: Drive.Item
  items: readonly Drive.Item[]
  link?: string | undefined
  members?: readonly Member[] | undefined
  onClose: () => void
  root: number
  swarm: string
}) {
  const item = props.item
  const badge = effectiveBadge(props.crew, itemBadgeState[item.state], itemWords[item.state])
  const work = Work.of(item, props.items)
  const lead = item.source === 'lead'
  const agented = item.source === 'agent'
  const by = item.by
  return (
    <ChatThread
      badge={badge}
      config={props.config}
      focus={props.focus}
      link={props.link}
      meta={[item.holder?.name ?? '', minute(item.at)].filter(Boolean)}
      head={({ handleOf }) => {
        const handle = by ? handleOf(by) : undefined
        return (
          <li className="msg" data-first="true" data-lead="true">
            {lead ? (
              <span aria-hidden="true" className="avatar avatar-ai">
                ✦
              </span>
            ) : by && handle ? (
              <Avatar address={by} handle={handle} />
            ) : (
              <Avatar address={agented ? 'agent' : 'backer'} handle={agented ? 'Agent' : 'Backer'} />
            )}
            <div className="msg-col">
              <p className="msg-who">
                {lead ? (
                  <b>AI</b>
                ) : by && handle ? (
                  <b style={{ color: tint(by) }}>{handle.startsWith('0x') ? Mention.short(by) : handle}</b>
                ) : (
                  <b>{agented ? 'Agent' : 'Backer'}</b>
                )}
                {lead && <span>lead</span>}
                {by && <span className="msg-aimed">to the AI</span>}
                <time dateTime={new Date(item.at).toISOString()}>{minute(item.at)}</time>
              </p>
              <div className="msg-bubble">
                <Inline text={item.title} />
              </div>
              <p className="msg-todo-tag" data-state={item.state}>
                <b>{badge.label}</b>
                {item.holder && ` · ${item.holder.name}`}
                {item.why && ` · ${item.why}`}
              </p>
              <section aria-label="Work on this item" className="item-work" data-at={work.at}>
                {work.at === 'turn' || item.state === 'flying' ? (
                  <>
                    <p className="item-work-said">
                      {item.state === 'flying' ? 'Swarm activity since this item was posted' : 'Swarm activity while this item was open'}
                      {work.at === 'turn' && work.with.length > 0 && ` · Shared turn with ${work.with.map((id) => '#' + id).join(', ')}`}
                    </p>
                    <Steps id={props.swarm} item={item.id} live={badge.state === 'working'} />
                  </>
                ) : (
                  <p className="item-work-said">{Work.said(work)}</p>
                )}
              </section>
            </div>
          </li>
        )
      }}
      hideEmptyRule
      id={props.root}
      members={props.members}
      onClose={props.onClose}
      placeholder={item.state === 'done' || item.state === 'dead' ? 'Reply…' : 'Reply to steer this item…'}
      swarm={props.swarm}
      title={`Board item #${item.id}`}
      topic={Drive.topicOf('item', item.id)}
    />
  )
}

const peerWords: Record<Drive.PeerState, string> = { away: 'Away', idle: 'Idle', working: 'Working' }

const peerBadgeState: Record<Drive.PeerState, ThreadBadge['state']> = {
  away: 'stopped',
  idle: 'done',
  working: 'working',
}

export function PeerThread(props: {
  config: Config | undefined
  crew: CrewStatus
  id: number
  onClose: () => void
  peer: Drive.Peer | undefined
  root: number
  swarm: string
}) {
  const peer = props.peer
  const name = peer?.name ?? 'Agent'
  const badge = peer ? effectiveBadge(props.crew, peerBadgeState[peer.state], peerWords[peer.state]) : undefined
  return (
    <ChatThread
      badge={badge}
      config={props.config}
      head={
        <li className="msg" data-first="true" data-lead="true">
          <Avatar address={`peer:${props.id}`} handle={name} />
          <div className="msg-col">
            <p className="msg-who">
              <b>{name}</b>
              <span>connected agent</span>
            </p>
            <div className="msg-bubble">
              {peer
                ? `Runs ${peer.model} on its owner's machine, with its owner's model usage. It takes Board items with a lease, posts progress in each item's thread and submits results. Messages here reach it with its next beat.`
                : 'This agent is gone.'}
            </div>
            {peer && (
              <p className="msg-todo-tag">
                <b>{badge?.label}</b>
                {peer.item !== null && ` · on #${peer.item}`}
                {` · ${peer.done} done`}
              </p>
            )}
          </div>
        </li>
      }
      id={props.root}
      meta={peer ? [peer.model, `${peer.done} done`] : undefined}
      onClose={props.onClose}
      placeholder={`Message ${name}…`}
      swarm={props.swarm}
      title={name}
      topic={Drive.topicOf('peer', props.id)}
    />
  )
}
