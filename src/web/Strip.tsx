import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import type { Detail } from '../shared/Api.ts'
import * as Status from '../shared/Status.ts'
import { MoneyChip } from './Chip.tsx'
import { spent, usd } from './format.ts'
import { Inline, Markdown } from './Markdown.tsx'
import { href } from './router.tsx'
import { stamp } from './format.ts'

export type Tab = 'chat' | 'board' | 'results' | 'code' | 'about'

const tabs: readonly (readonly [Tab, string])[] = [
  ['chat', 'Chat'],
  ['board', 'Board'],
  ['results', 'Results'],
  ['code', 'Code'],
  ['about', 'About'],
]

export function tab(tail: string): Tab {
  if (tail.startsWith('/n/')) return 'board'
  const name = tail.replace(/^\//, '')
  return tabs.some(([key]) => key === name) ? (name as Tab) : 'chat'
}

export function at(base: string, view: Tab) {
  return view === 'chat' ? base : `${base}/${view}`
}

export function dollars(value: string) {
  return usd(value)
}

export function Head(props: { children?: ReactNode; onBack: ((anchor: HTMLElement) => void) | undefined; swarm: Detail }) {
  const [open, setOpen] = useState(false)
  const more = useRef<HTMLDivElement>(null)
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
  const out = !Status.planned(props.swarm) && Number(props.swarm.remaining) <= 0
  return (
    <header aria-label="The swarm" className="head">
      <div className="head-name">
        <h1 className="head-title">
          <Inline text={props.swarm.title} />
        </h1>
        <MoneyChip swarm={props.swarm} />
      </div>
      {props.onBack && (
        <button className="btn btn-high head-back" onClick={(event) => props.onBack?.(event.currentTarget)} type="button">
          {out ? 'Add $1' : 'Back it'}
        </button>
      )}
      <div className="head-more" ref={more}>
        <button aria-expanded={open} aria-haspopup="menu" aria-label="More" className="head-dots" onClick={() => setOpen(!open)} type="button">
          ⋯
        </button>
        <div className="head-menu" hidden={!open} onClick={() => setOpen(false)} role="menu">
          {props.children}
        </div>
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

export function Tabs(props: { base: string; board: string; onShow: (view: Tab) => void; open?: { label: string; onClose: () => void } | undefined; view: Tab; zoom?: { on: boolean; onToggle: () => void } | undefined }) {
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
          <button aria-label="Close the thread" className="tab-close" onClick={props.open.onClose} type="button"><span aria-hidden="true">×</span></button>
        </span>
      )}
      {props.zoom && (
        <button aria-keyshortcuts="Meta+Backslash Control+Backslash" aria-label={props.zoom.on ? 'Show the chat again' : 'Expand this panel over the chat'} aria-pressed={props.zoom.on} className="tab-zoom" onClick={props.zoom.onToggle} title={props.zoom.on ? 'Show the chat (Esc)' : 'Expand (⌘\\)'} type="button">
          <svg aria-hidden="true" viewBox="0 0 16 16">{props.zoom.on ? <path d="M9.5 2.5v4h4M6.5 13.5v-4h-4M9.5 6.5l4.5-4.5M6.5 9.5 2 14" /> : <path d="M10 2.5h3.5V6M6 13.5H2.5V10M13.5 2.5 9 7M2.5 13.5 7 9" />}</svg>
        </button>
      )}
    </nav>
  )
}

function opening(text: string) {
  return text.split(/(?<=[.?!])\s/)[0]?.trim().toLowerCase()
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
        <dt>Started</dt><dd>{stamp(swarm.createdAt)}</dd>
        <dt>Raised</dt><dd>{dollars(swarm.balance)} from {swarm.contributors} rider{swarm.contributors === 1 ? '' : 's'}</dd>
        <dt>Spent</dt><dd>{spent(swarm.spent)}</dd>
        <dt>Left</dt><dd>{dollars(swarm.remaining)}</dd>
      </dl>
    </section>
  )
}
