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
import { Avatar, type Items, Item, marked, tint, Unsent } from './Room.tsx'
import * as Topic from '../shared/Topic.ts'
import { AgentSteps, LiveSteps, Steps } from './Traces.tsx'
import * as Work from './work.ts'
import * as Wire from './wire.ts'
import * as Limits from '../shared/Limits.ts'

type Loaded = { at: 'loading' } | { at: 'failed'; error: string } | { at: 'ready'; thread: Replied }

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

export type Voice = { address: string; name: string }

export function ChatThread(props: {
  config: Config | undefined
  focus?: number | undefined
  head?: ReactNode | ((ctx: { handleOf: (address: string) => string }) => ReactNode)
  updates?: readonly Update[] | undefined
  hideEmptyRule?: boolean | undefined
  id: number
  items?: Items | undefined
  link?: string | undefined
  members?: readonly Member[] | undefined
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
  const landed = outbox.landed.join()
  useEffect(() => {
    for (const client of outbox.landed) Outbox.forget(client)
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
    reacted(message.id, flip(before, emoji, me, on))
    setProblem(undefined)
    send(swarm, message.id, emoji, on, me).then(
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
      <header className="thread-head">
        <button aria-label="Close the thread" className="thread-close" onClick={props.onClose} type="button">
          <span aria-hidden="true" className="thread-x">
            ×
          </span>
          <span aria-hidden="true" className="thread-back">
            ‹
          </span>
        </button>
        <p>
          <b>{props.title ?? 'Thread'}</b>
          {(props.sub || count > 0) && <span>{[props.sub, count > 0 ? `${count} ${count === 1 ? 'reply' : 'replies'}` : ''].filter(Boolean).join(' · ')}</span>}
        </p>
        <button
          aria-label="Copy link to thread"
          className="thread-copy"
          onClick={() => {
            const url = location.origin + href(threadPath)
            void navigator.clipboard?.writeText(url).then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), Limits.WebScroll.flashMs)
            })
          }}
          title="Copy link"
          type="button"
        >
          {copied ? 'Copied' : 'Link'}
        </button>
      </header>
      <div
        className="thread-body chat-thread-body"
        onScroll={(event) => {
          const element = event.currentTarget
          stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60
        }}
        ref={scroller}
      >
        {!thread && props.head && (
          <ol aria-label="Messages" className="talk chat-thread-list">
            {typeof props.head === 'function' ? props.head({ handleOf }) : props.head}
            {outbox.shown.map((item) => line(item, false))}
          </ol>
        )}
        {state.at === 'loading' && !props.head && <p className="chat-empty">Loading…</p>}
        {!thread && !props.head && outbox.shown.length > 0 && (
          <ol aria-label="Messages" className="talk chat-thread-list">
            {outbox.shown.map((item) => line(item, false))}
          </ol>
        )}
        {state.at === 'failed' && !props.head && <p className="chat-empty">Couldn't load the thread. {state.error}</p>}
        {thread && (
          <ol aria-label="Messages" className="talk chat-thread-list">
            {typeof props.head === 'function'
              ? props.head({ handleOf })
              : (props.head ??
                (() => {
                  const parent = thread.parent
                  if (parent.author === null && props.updates?.length) {
                    const matched = props.updates.find((one) => Math.abs(one.at - parent.at) < Limits.WebNow.updateMatchMs)
                    if (matched && matched.text.length > parent.text.length) {
                      return line({ ...parent, text: matched.text }, true)
                    }
                  }
                  return line(parent, true)
                })())}
            {(count > 0 || !props.hideEmptyRule) && (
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

function task(text: string) {
  return Topic.subagentTask(text)
}

function AgentHead(props: { branch: Branch; helpers: readonly Crew.Member[]; member: Crew.Member; swarm: string }) {
  const { branch, helpers, member, swarm } = props
  return (
    <>
      <li className="msg" data-first="true" data-lead="true">
        <span aria-hidden="true" className="avatar avatar-ai">
          ✦
        </span>
        <div className="msg-col">
          <p className="msg-who">
            <b>AI</b>
            <span>lead</span>
          </p>
          <div className="msg-bubble">
            <Markdown compact text={task(branch.task)} />
          </div>
        </div>
      </li>
      <li aria-hidden="true" className="chat-thread-rule">
        <span>{agentWords[member.state]} · Traces</span>
      </li>
      <li className="msg msg-traces" data-first="true">
        <div className="msg-col">
          <section aria-label="Agent traces" className="item-work item-work-agent">
            <AgentSteps id={swarm} live={member.state === 'working'} who={branch.who} />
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
                {agentWords[helper.state].toLowerCase()} · {spent(String(helper.spent))} spent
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
  const spec = member ? Setup.agentSpec(member.model ?? props.setup?.model ?? Setup.fable, member.thinking) : null
  const sub = member ? [agentWords[member.state], spec, `${spent(String(member.spent))} spent`].filter(Boolean).join(' · ') : undefined
  if (branch && member && props.root !== undefined)
    return (
      <ChatThread
        config={props.config}
        head={<AgentHead branch={branch} helpers={helpers} member={member} swarm={props.swarm} />}
        hideEmptyRule
        id={props.root}
        onClose={props.onClose}
        placeholder={`Message ${member.title}…`}
        sub={sub}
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
      <header className="thread-head">
        <button aria-label="Close the agent" className="thread-close" onClick={props.onClose} type="button">
          <span aria-hidden="true" className="thread-x">
            ×
          </span>
          <span aria-hidden="true" className="thread-back">
            ‹
          </span>
        </button>
        <p>
          <b>{title}</b>
          {sub && <span>{sub}</span>}
        </p>
      </header>
      <div className="thread-body chat-thread-body">
        {!branch || !member ? (
          <p className="chat-empty">This agent is gone.</p>
        ) : (
          <ol aria-label="Messages" className="talk chat-thread-list">
            <AgentHead branch={branch} helpers={helpers} member={member} swarm={props.swarm} />
          </ol>
        )}
      </div>
    </aside>
  )
}

const itemWords: Record<Drive.ItemState, string> = { dead: 'Dead end', done: 'Done', flying: 'Working', held: 'Taken', open: 'Open' }

export function ItemThread(props: {
  config: Config | undefined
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
  const work = Work.of(item, props.items)
  const lead = item.source === 'lead'
  const agented = item.source === 'agent'
  const by = item.by
  return (
    <ChatThread
      config={props.config}
      focus={props.focus}
      link={props.link}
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
                <b>{itemWords[item.state]}</b>
                {item.holder && ` · ${item.holder.name}`}
                {item.why && ` · ${item.why}`}
              </p>
              <section aria-label="Work on this item" className="item-work" data-at={work.at}>
                <p className="item-work-said">{Work.said(work)}</p>
                {work.at === 'turn' ? (
                  <Steps id={props.swarm} item={item.id} live={work.live} />
                ) : item.state === 'flying' ? (
                  <LiveSteps id={props.swarm} live />
                ) : null}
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

export function PeerThread(props: { config: Config | undefined; id: number; onClose: () => void; peer: Drive.Peer | undefined; root: number; swarm: string }) {
  const peer = props.peer
  const name = peer?.name ?? 'Agent'
  return (
    <ChatThread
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
                <b>{peerWords[peer.state]}</b>
                {peer.item !== null && ` · on #${peer.item}`}
                {` · ${peer.done} done`}
              </p>
            )}
          </div>
        </li>
      }
      id={props.root}
      onClose={props.onClose}
      placeholder={`Message ${name}…`}
      sub={peer ? peer.model : undefined}
      swarm={props.swarm}
      title={name}
      topic={Drive.topicOf('peer', props.id)}
    />
  )
}
