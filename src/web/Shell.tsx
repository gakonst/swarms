import { type ReactNode, type TouchEvent, useEffect, useRef, useState } from 'react'
import type { Config, Detail, Listing, Summary } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import { decimal } from '../shared/Memo.ts'
import * as Nickname from '../shared/Nickname.ts'
import * as Setup from '../shared/Setup.ts'
import * as Status from '../shared/Status.ts'
import type * as Tree from '../shared/Tree.ts'
import { Alert, explain } from './Alert.tsx'
import { ConnectRow } from './Connect.tsx'
import { signed, spent, usd } from './format.ts'
import { board } from './Home.tsx'
import { useFunding, useWallet } from './hooks.ts'
import * as Local from './local.ts'
import { Inline } from './Markdown.tsx'
import * as Now from './now.ts'
import { Overlay, useLayer } from './Overlay.tsx'
import { mine } from './Profile.tsx'
import { Avatar } from './Room.tsx'
import { Link, navigate, usePath } from './router.tsx'
import { Opener, Palette, remember, show, useShortcut } from './Search.tsx'
import { SignIn } from './SignIn.tsx'
import * as Wallet from './wallet.ts'
import * as Wire from './wire.ts'

export type StatusTone = 'amber' | 'done' | 'idle' | 'live' | 'rose'

export type SwarmState = {
  accounts: string | null
  badge: string
  short: string | null
  tone: StatusTone
}

function accountCount(count: number, noun: string, plural: string) {
  return String(count) + ' ' + (count === 1 ? noun : plural)
}

export function swarmStatus(swarm: Summary, detail: Detail | undefined, head: Tree.Headline | undefined): SwarmState {
  const now = Date.now()
  const availStr = Status.spendable(detail ?? swarm)
  const avail = Math.max(0, Number(availStr))
  const isPlan = Setup.planned(swarm.setup)

  if (detail) {
    const source = head ? { ...detail, inFlight: head.inFlight } : detail
    const described = Now.describe(source)
    const members = detail.lenderPool?.members ?? []
    const lenderCount = Math.max(detail.lenders?.length ?? 0, members.length)
    const allResting = members.length > 0 && members.every((member) => member.resting !== null && member.resting > now)
    const accounts =
      lenderCount > 0
        ? allResting
          ? accountCount(lenderCount, 'account', 'accounts') + ' resting'
          : accountCount(lenderCount, 'account', 'accounts')
        : isPlan
          ? 'Runs on plan'
          : avail > 0
            ? spent(availStr) + ' left'
            : 'Out of funds'
    const short =
      lenderCount > 0
        ? allResting
          ? 'resting'
          : accountCount(lenderCount, 'plan', 'plans')
        : isPlan
          ? 'Plan'
          : avail >= Limits.Money.cent
            ? usd(availStr)
            : avail > 0
              ? spent(availStr)
              : 'Out'

    if (described.phase === 'working' || described.phase === 'starting') return { accounts, badge: described.badge, short, tone: 'live' }
    if (described.phase === 'rate-limited') return { accounts, badge: 'Rate limited', short, tone: 'amber' }
    if (described.phase === 'stuck' || described.phase === 'plan-signed-out') return { accounts, badge: described.badge, short, tone: 'amber' }
    if (described.phase === 'goal-met') return { accounts, badge: described.badge, short, tone: 'done' }
    if (described.phase === 'needs-money') {
      if (lenderCount > 0 || isPlan) return { accounts, badge: allResting ? 'Rate limited' : 'Waiting', short, tone: 'amber' }
      return { accounts, badge: 'Needs funds', short, tone: 'rose' }
    }
    return { accounts, badge: described.badge, short, tone: 'idle' }
  }

  const brief = Now.summary(swarm, head)
  const hasRecorded = Number(swarm.remaining) > Number(swarm.pool) && Number(swarm.remaining) >= 1
  const short = isPlan ? 'Plan' : avail >= Limits.Money.cent ? usd(availStr) : hasRecorded ? null : avail > 0 ? spent(availStr) : 'Out'
  const accounts = isPlan
    ? 'Runs on plan'
    : avail >= Limits.Money.cent
      ? usd(availStr) + ' left'
      : hasRecorded
        ? null
        : avail > 0
          ? spent(availStr) + ' left'
          : 'Out of funds'

  if (swarm.status === 'paused' && (swarm.why === 'stuck' || swarm.why === 'provider')) {
    return { accounts, badge: swarm.why === 'provider' ? 'Waiting' : 'Stuck', short, tone: 'amber' }
  }
  if (brief.phase === 'working' || brief.phase === 'starting') return { accounts, badge: brief.badge, short, tone: 'live' }
  if (brief.phase === 'stuck') return { accounts, badge: brief.badge, short, tone: 'amber' }
  if (brief.phase === 'needs-money') {
    if (hasRecorded) return { accounts, badge: 'Paused', short, tone: 'amber' }
    return { accounts, badge: 'Needs funds', short, tone: 'rose' }
  }
  return { accounts, badge: brief.badge, short, tone: 'idle' }
}

export function channels(listing: Listing | undefined) {
  return board(listing).sort(
    (a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt) || Number(b.remaining) - Number(a.remaining) || Number(b.balance) - Number(a.balance),
  )
}

export function featured(listing: Listing | undefined) {
  return channels(listing).find((swarm) => !swarm.archivedAt)
}

function step(order: readonly string[], current: string | undefined, by: 1 | -1) {
  if (!order.length) return undefined
  const at = order.indexOf(current ?? '')
  return order[((((at < 0 ? (by > 0 ? -1 : 0) : at) + by) % order.length) + order.length) % order.length]
}

function useChannelKeys(items: readonly Summary[], current: string | undefined) {
  const latest = useRef({ current, items })
  latest.current = { current, items }
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
      if (
        event.isComposing ||
        (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) ||
        document.querySelector('[aria-modal="true"]')
      )
        return
      const { current, items } = latest.current
      const next = items.find(
        (swarm) =>
          swarm.id ===
          step(
            items.map((each) => each.id),
            current,
            event.key === 'ArrowDown' ? 1 : -1,
          ),
      )
      if (!next) return
      event.preventDefault()
      navigate(Nickname.path(next))
    }
    addEventListener('keydown', listener)
    return () => removeEventListener('keydown', listener)
  }, [])
}

export function Mark() {
  return (
    <svg aria-hidden="true" className="dock-mark" viewBox="8 7 16.3 18.5">
      <path
        d="M14.3194 25.4786L13.2572 24.8368V23.1992L11.8187 24.018L10.7565 23.3983V21.7607L9.36229 22.5574L8.30005 21.9156V10.408L9.2959 9.85477L10.7565 10.6957V9.01383L11.7966 8.43845L13.2572 9.27939V7.59751L14.3194 7L24.3 12.7317V13.9488L22.8616 14.7898L24.3 15.6086V16.8479L22.8837 17.6667L24.3 18.4855V19.7248L14.3194 25.4786ZM14.2752 24.2614L23.2821 19.1272L21.7994 18.2863L14.2752 22.6017V24.2614ZM11.8187 22.8008L13.2572 21.982V20.3223L11.8187 21.1411V22.8008ZM9.34016 21.3624L10.7565 20.5436V11.9129L9.34016 11.0941V21.3624ZM11.8187 19.9461L13.2572 19.1051V13.3513L11.8187 12.5325V19.9461ZM11.8187 11.3154L13.2572 12.1342V10.4744L11.8187 9.6556V11.3154ZM14.2752 21.3845L20.7592 17.6667L19.2987 16.8257L14.2752 19.7248V21.3845ZM14.2752 18.5297L18.2586 16.2282L14.2752 13.9267V18.5297ZM14.2752 12.7095L19.3208 15.6307L20.7814 14.7898L14.2752 11.0719V12.7095ZM14.2752 9.85477L21.8215 14.1923L23.2821 13.3513L14.2752 8.19502V9.85477ZM20.3609 16.2282L21.8215 17.0692L23.2821 16.2282L21.7994 15.3873L20.3609 16.2282Z"
        fill="currentColor"
      />
    </svg>
  )
}

function Yours(props: { config: Config | undefined; onClose: () => void }) {
  const wallet = useWallet()
  const [funding, fund] = useFunding(props.config)
  const failed = funding.at === 'failed' ? explain(funding.error) : undefined
  useEffect(() => {
    if (props.config && funding.at !== 'adding') Wallet.primeFunds(props.config)
  }, [props.config, funding.at])
  if (!wallet.address) return null
  return (
    <Overlay className="yours" label="Your account" onClose={props.onClose}>
      <h2 className="yours-name">{signed(wallet.account, wallet.address, wallet.email)}</h2>
      <div className="yours-row">
        <span>{wallet.balance === undefined ? '' : usd(decimal(wallet.balance))}</span>
        <button
          aria-busy={funding.at === 'adding' || undefined}
          className="btn btn-medium"
          disabled={funding.at === 'adding'}
          onClick={() => void fund()}
          type="button"
        >
          {funding.at === 'adding' ? 'Adding funds…' : 'Add funds'}
        </button>
      </div>
      {failed && (
        <Alert title={failed.title} tone="bad">
          {failed.detail}
        </Alert>
      )}
      {props.config?.ownAi !== false && <ConnectRow />}
      <div className="yours-row">
        <Link className="yours-link" replace to={mine(wallet.account, wallet.address)}>
          Your profile
        </Link>
        <button
          className="yours-link"
          onClick={() => {
            Wallet.disconnect()
            props.onClose()
          }}
          type="button"
        >
          Sign out
        </button>
      </div>
    </Overlay>
  )
}

export function Account(props: { config: Config | undefined }) {
  const wallet = useWallet()
  const [open, setOpen] = useState(false)
  const [signing, setSigning] = useState(false)
  const token = wallet.session?.token
  const known = !!wallet.account
  useEffect(() => {
    if (token && !known) void Wallet.identify()
  }, [token, known])
  const prime = () => {
    if (props.config) Wallet.prime(props.config)
  }
  if (!wallet.address)
    return (
      <div className="dock-account">
        <button className="dock-row dock-signin" onClick={() => setSigning(true)} onFocus={prime} onPointerDown={prime} onPointerEnter={prime} type="button">
          <span aria-hidden="true" className="dock-glyph">
            →
          </span>
          <span className="dock-name">Sign in</span>
        </button>
        {signing && <SignIn config={props.config} onClose={() => setSigning(false)} why="Post in swarms, back them and lend your AI." />}
      </div>
    )
  const name = signed(wallet.account, wallet.address, wallet.email)
  return (
    <div className="dock-account">
      <button
        aria-busy={wallet.pending || undefined}
        aria-haspopup="dialog"
        className="dock-row dock-me"
        onClick={() => setOpen(true)}
        onPointerEnter={() => props.config && Wallet.primeFunds(props.config)}
        type="button"
      >
        <Avatar address={wallet.address} handle={name.replace(/^@/, '')} />
        <span className="dock-name">{name}</span>
        {wallet.balance !== undefined && <span className="dock-meta">{usd(decimal(wallet.balance))}</span>}
      </button>
      {open && <Yours config={props.config} onClose={() => setOpen(false)} />}
    </div>
  )
}

function DockSwarm(props: { active: boolean; drawer: boolean; head: Tree.Headline | undefined; swarm: Summary }) {
  const swarm = props.swarm
  const row = Local.useRow(swarm.id, () => undefined)
  const detail = row?.state === 'fresh' ? (row.value as Detail) : undefined
  const state = swarmStatus(swarm, detail && detail.updatedAt >= swarm.updatedAt ? detail : undefined, props.head)
  const tip = [swarm.title, state.badge, state.accounts].filter(Boolean).join(' · ')
  return (
    <li>
      <Link className="dock-row dock-swarm" lit={props.active} replace={props.drawer} title={tip} to={Nickname.path(swarm)}>
        <i aria-hidden="true" className="dock-dot" data-tone={state.tone} />
        <Inline className="dock-name" text={swarm.title} />
        {state.short && (
          <span className="dock-short" data-tone={state.tone}>
            {state.short}
          </span>
        )}
      </Link>
    </li>
  )
}

function Side(props: {
  config: Config | undefined
  current: string | undefined
  drawer: boolean
  heads: Listing['heads'] | undefined
  items: readonly Summary[]
  loading: boolean
  path: string
}) {
  return (
    <nav aria-label="Swarms" className="dock">
      <div className="dock-top">
        <Link className="dock-brand" label="Swarms" replace={props.drawer} to="/">
          <Mark />
          <span aria-hidden="true">Swarms</span>
        </Link>
        <Opener className="dock-row dock-search" label="Search swarms">
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3 3" />
          </svg>
          <span aria-hidden="true" className="dock-name">
            Search swarms
          </span>
          <span aria-hidden="true" className="dock-key">
            ⌘K
          </span>
        </Opener>
      </div>
      <div className="dock-body">
        {props.items.length > 0 && <div className="dock-section">Swarms</div>}
        <ol className="dock-list" data-loading={props.loading || undefined}>
          {props.items.map((swarm) => (
            <DockSwarm active={props.current === swarm.id} drawer={props.drawer} head={props.heads?.[swarm.id]} key={swarm.id} swarm={swarm} />
          ))}
        </ol>
      </div>
      <div className="dock-foot">
        <div className="dock-actions">
          <Link className="dock-row dock-start" lit={props.path === '/new'} replace={props.drawer} to="/new">
            <span aria-hidden="true" className="dock-glyph">
              +
            </span>
            <span className="dock-name">Start a swarm</span>
          </Link>
          {props.config?.ownAi !== false && (
            <Link className="dock-row dock-ai" lit={props.path === '/me/ai'} replace={props.drawer} to="/me/ai">
              <span aria-hidden="true" className="dock-glyph">
                ✦
              </span>
              <span className="dock-name">Your AI</span>
              <span className="dock-meta">Plans</span>
            </Link>
          )}
        </div>
        <Account config={props.config} />
      </div>
    </nav>
  )
}

const swipe = Limits.WebShell.swipe

const edge = Limits.WebShell.edge

function held(target: EventTarget | null) {
  return target instanceof Element && !!target.closest('input, textarea, select, pre, .tabs, .tree-filters, .overlay, .sheet, [data-swipe="off"]')
}

export function useSwipe(handlers: { edge?: (() => void) | undefined; left?: (() => void) | undefined; right?: (() => void) | undefined }) {
  const start = useRef<{ x: number; y: number } | undefined>(undefined)
  return {
    onTouchCancel: () => {
      start.current = undefined
    },
    onTouchEnd: (event: TouchEvent<HTMLElement>) => {
      const from = start.current
      const touch = event.changedTouches[0]
      start.current = undefined
      event.stopPropagation()
      if (!from || !touch) return
      const dx = touch.clientX - from.x
      const dy = touch.clientY - from.y
      if (Math.abs(dx) < swipe || Math.abs(dx) < Math.abs(dy) * Limits.WebShell.swipeSlope) return
      if (dx < 0) handlers.left?.()
      else if (from.x < edge && handlers.edge) handlers.edge()
      else handlers.right?.()
    },
    onTouchStart: (event: TouchEvent<HTMLElement>) => {
      event.stopPropagation()
      const touch = event.touches[0]
      start.current =
        touch && event.touches.length === 1 && !held(event.target) && matchMedia('(max-width: 899px)').matches
          ? { x: touch.clientX, y: touch.clientY }
          : undefined
    },
  }
}

export function Shell(props: { channel: string | undefined; children: ReactNode; config: Config | undefined }) {
  const path = usePath()
  const [listing, setListing] = useState(false)
  const searching = useShortcut()
  useLayer(listing || searching, () => {
    setListing(false)
    show(false)
  })
  const swiped = useSwipe(listing ? { left: () => setListing(false) } : { edge: () => setListing(true) })
  useEffect(() => {
    if (!listing) return
    const phone = matchMedia('(max-width: 899px)')
    const hide = () => setListing(false)
    const listener = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) hide()
    }
    phone.addEventListener('change', hide)
    addEventListener('keydown', listener)
    return () => {
      phone.removeEventListener('change', hide)
      removeEventListener('keydown', listener)
    }
  }, [listing])
  const list = Wire.useSwarms()
  const items = channels(list.data).filter((swarm) => !swarm.archivedAt)
  useEffect(() => {
    if (props.channel) remember(props.channel)
  }, [props.channel])
  useChannelKeys(items, props.channel)
  return (
    <div
      className="hub"
      data-listing={listing || undefined}
      onClick={(event) => listing && event.target === event.currentTarget && setListing(false)}
      {...swiped}
    >
      <button
        aria-controls="channels"
        aria-expanded={listing}
        aria-label={listing ? 'Close swarm list' : 'Open swarm list'}
        className="hub-toggle"
        onClick={() => setListing(!listing)}
        type="button"
      >
        <svg aria-hidden="true" viewBox="0 0 20 20">
          {listing ? <path d="M5 5l10 10M15 5L5 15" /> : <path d="M3 5.5h14M3 10h14M3 14.5h14" />}
        </svg>
      </button>
      <div className="drawer" id="channels">
        <Side config={props.config} current={props.channel} drawer={listing} heads={list.data?.heads} items={items} loading={!list.data} path={path} />
      </div>
      <div className="hub-main" inert={listing || undefined}>
        {props.children}
      </div>
      {searching && <Palette />}
    </div>
  )
}
