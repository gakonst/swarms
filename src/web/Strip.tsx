import * as Status from '../shared/Status.ts'
import { type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Detail } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import { spent, stamp, usd } from './format.ts'
import { Inline, Markdown } from './Markdown.tsx'
import * as Now from './now.ts'
import { href } from './router.tsx'

export type Tab = 'chat' | 'board' | 'results' | 'code' | 'riders' | 'traces' | 'about'

const tabs: readonly (readonly [Tab, string])[] = [
  ['chat', 'Chat'],
  ['board', 'Board'],
  ['results', 'Results'],
  ['code', 'Code'],
  ['riders', 'Riders'],
  ['about', 'About'],
]

export function tab(tail: string): Tab {
  if (tail.startsWith('/n/')) return 'board'
  const name = tail.replace(/^\//, '')
  if (name === 'traces') return 'traces'
  return tabs.some(([key]) => key === name) ? (name as Tab) : 'chat'
}

export function at(base: string, view: Tab) {
  return view === 'chat' ? base : `${base}/${view}`
}

export function dollars(value: string) {
  return usd(value)
}

function counted(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

export function facts(swarm: Detail, now: number) {
  const counts = swarm.board?.counts
  const days = Math.max(1, Math.floor((now - swarm.createdAt) / Limits.Clock.dayMs))
  return [
    Now.runsOn(swarm),
    counts && counts.done > 0 ? `${counts.done} done` : null,
    swarm.contributors > 0 ? counted(swarm.contributors, 'backer', 'backers') : null,
    counts && counts.dead > 0 ? counted(counts.dead, 'dead end', 'dead ends') : null,
    counted(days, 'day', 'days'),
  ].filter((fact): fact is string => fact !== null)
}

export type HeadNav = {
  artifacts?: number | undefined
  base: string
  code?: boolean | undefined
  onPrefetch?: ((view: Tab) => void) | undefined
  onShow: (view: Tab) => void
  riders?: number | undefined
  view: Tab
}

export function Head(props: {
  children?: ReactNode
  nav?: HeadNav | undefined
  now?: Now.Now | undefined
  onBack: ((anchor: HTMLElement) => void) | undefined
  swarm: Detail
}) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const more = useRef<HTMLDivElement>(null)
  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current)
    }
  }, [])
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => {
      if (!more.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false)
    addEventListener('pointerdown', away)
    addEventListener('keydown', escape)
    return () => {
      removeEventListener('pointerdown', away)
      removeEventListener('keydown', escape)
    }
  }, [open])
  const swarm = props.swarm
  const described = props.now ?? Now.describe(swarm)
  const out = described.phase === 'needs-money'
  const nav = props.nav
  const currentTab = useRef<HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    currentTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [nav?.view, nav?.code, nav?.artifacts, nav?.riders])
  const items: readonly (readonly [Tab, string, number | undefined])[] = nav
    ? [
        ['chat', 'Room', undefined],
        ['results', 'Results', nav.artifacts && nav.artifacts > 0 ? nav.artifacts : undefined],
        ...(nav.code ? ([['code', 'Code', undefined]] as const) : []),
        ['riders', 'Riders', nav.riders && nav.riders > 0 ? nav.riders : undefined],
        ['traces', 'Threads', undefined],
        ['about', 'About', undefined],
      ]
    : []
  return (
    <header aria-label="The swarm" className="head" data-nav={nav ? '' : undefined}>
      <div className="head-inner">
        <div className="head-top">
          <div className="head-name">
            <div className="head-title-row">
              <h1 className="head-title">
                <Inline text={swarm.title} />
              </h1>
              <div className="head-more" ref={more}>
                <button aria-expanded={open} aria-haspopup="menu" aria-label="More" className="head-dots" onClick={() => setOpen(!open)} type="button">
                  ⋯
                </button>
                <div className="head-menu" hidden={!open} onClick={() => setOpen(false)} role="menu">
                  {props.onBack && (
                    <button className="head-item" onClick={(event) => props.onBack?.(event.currentTarget)} role="menuitem" type="button">
                      Back it
                    </button>
                  )}
                  {props.children}
                </div>
              </div>
            </div>
            <div className="head-line" data-out={out || undefined}>
              <span className="head-state" data-mood={described.mood}>
                <i aria-hidden="true" />
                {described.badge}
              </span>
              {facts(swarm, Date.now())
                .slice(0, Limits.WebSwarm.headFacts)
                .map((fact) => (
                  <span className="head-fact" key={fact}>
                    {fact}
                  </span>
                ))}
              {swarm.wallet && (
                <button
                  className="head-wallet"
                  data-copied={copied || undefined}
                  onClick={() => {
                    void navigator.clipboard?.writeText(swarm.wallet!)
                    setCopied(true)
                    if (copyTimer.current) clearTimeout(copyTimer.current)
                    copyTimer.current = setTimeout(() => setCopied(false), Limits.WebScroll.flashMs)
                  }}
                  title={'Swarm wallet: ' + swarm.wallet + ' (click to copy)'}
                  type="button"
                >
                  {copied ? 'Copied' : swarm.wallet.slice(0, Limits.Wallet.shortPrefix) + '…' + swarm.wallet.slice(-Limits.Wallet.shortSuffix)}
                </button>
              )}
            </div>
          </div>
        </div>
        {nav && (
          <nav aria-label="Swarm views" className="head-nav">
            {items.map(([key, label, count]) => (
              <a
                aria-current={nav.view === key ? 'page' : undefined}
                className="head-tab"
                href={href(at(nav.base, key))}
                key={key}
                ref={nav.view === key ? currentTab : undefined}
                onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                  event.preventDefault()
                  nav.onShow(key)
                }}
                onFocus={() => nav.onPrefetch?.(key)}
                onPointerEnter={() => nav.onPrefetch?.(key)}
              >
                {label}
                {count !== undefined && <span className="head-tab-count">{count}</span>}
              </a>
            ))}
          </nav>
        )}
      </div>
    </header>
  )
}

export function useZoom() {
  const [zoomed, setZoomed] = useState(false)
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === '\\') {
        event.preventDefault()
        setZoomed((current) => !current)
        return
      }
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('.find-scrim, .overlay')) return
      setZoomed((current) => {
        if (current) event.preventDefault()
        return false
      })
    }
    addEventListener('keydown', listener)
    return () => removeEventListener('keydown', listener)
  }, [])
  return [zoomed, () => setZoomed((current) => !current)] as const
}

export function Tabs(props: {
  base: string
  board: string
  onShow: (view: Tab) => void
  open?: { label: string; onClose: () => void } | undefined
  view: Tab
  zoom?: { on: boolean; onToggle: () => void } | undefined
}) {
  return (
    <nav aria-label="Artifacts" className="tabs">
      {tabs.map(([key, label]) => (
        <a
          aria-current={props.view === key && !props.open ? 'page' : undefined}
          className={key === 'chat' ? 'tab tab-chat' : 'tab'}
          data-default={(key === 'board' && props.view === 'chat' && !props.open) || undefined}
          href={href(at(props.base, key))}
          key={key}
          onClick={(event: MouseEvent<HTMLAnchorElement>) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            props.onShow(key)
          }}
        >
          {key === 'board' ? props.board : label}
        </a>
      ))}
      {props.open && (
        <span aria-current="page" className="tab tab-open">
          {props.open.label}
          <button aria-label="Close the thread" className="tab-close" onClick={props.open.onClose} type="button">
            <span aria-hidden="true">×</span>
          </button>
        </span>
      )}
      {props.zoom && (
        <button
          aria-keyshortcuts="Meta+Backslash Control+Backslash"
          aria-label={props.zoom.on ? 'Show the chat again' : 'Expand this panel over the chat'}
          aria-pressed={props.zoom.on}
          className="tab-zoom"
          onClick={props.zoom.onToggle}
          title={props.zoom.on ? 'Show the chat (Esc)' : 'Expand (⌘\\)'}
          type="button"
        >
          <svg aria-hidden="true" viewBox="0 0 16 16">
            {props.zoom.on ? (
              <path d="M9.5 2.5v4h4M6.5 13.5v-4h-4M9.5 6.5l4.5-4.5M6.5 9.5 2 14" />
            ) : (
              <path d="M10 2.5h3.5V6M6 13.5H2.5V10M13.5 2.5 9 7M2.5 13.5 7 9" />
            )}
          </svg>
        </button>
      )}
    </nav>
  )
}

function opening(text: string) {
  return text
    .split(/(?<=[.?!])\s/)[0]
    ?.trim()
    .toLowerCase()
}

export function explainer(swarm: Detail, spec?: string) {
  const about = swarm.about?.trim()
  if (about) return about
  const goal = swarm.goal.trim()
  const more = spec?.replace(/^#[^\n]*\n+/, '').trim()
  if (!more || goal.includes(more)) return goal
  if (more.includes(goal) || opening(more) === opening(goal)) return more.length > goal.length ? more : goal
  return `${goal}\n\n${more}`
}

export function Explainer(props: { swarm: Detail; spec?: string | undefined }) {
  const swarm = props.swarm
  return (
    <section aria-label="About this swarm" className="explainer">
      <Markdown text={explainer(swarm, props.spec)} />
      <dl className="explainer-facts">
        <dt>Started</dt>
        <dd>{stamp(swarm.createdAt)}</dd>
        <dt>Raised</dt>
        <dd>
          {dollars(swarm.balance)} from {swarm.contributors} backer{swarm.contributors === 1 ? '' : 's'}
        </dd>
        {swarm.wallet && (
          <>
            <dt>Wallet</dt>
            <dd>
              <code>{swarm.wallet}</code>
            </dd>
          </>
        )}
        <dt>Spent</dt>
        <dd>{spent(swarm.spent)}</dd>
        <dt>Left</dt>
        <dd>{dollars(Status.spendable(swarm))}</dd>
      </dl>
    </section>
  )
}
