import { useEffect, useRef, useState, type RefObject } from 'react'
import * as Limits from '../shared/Limits.ts'
import { currentPrompt, excerpt } from './scroll.ts'

export type RailItem = {
  id: string
  kind: 'ai' | 'chat' | 'prompt'
  queued?: boolean
  reply?: string
  text: string
  who: string
  when?: string
}

function kindLabel(kind: RailItem['kind']): string {
  if (kind === 'prompt') return 'To AI'
  if (kind === 'ai') return 'AI'
  return 'Chat'
}

function findCurrent(items: readonly RailItem[], elementId: (id: string) => string, bottom: number): number {
  if (items.length === 0) return -1
  let lo = 0
  let hi = items.length - 1
  let best = 0
  let missing = false
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const item = items[mid]
    const el = item ? document.getElementById(elementId(item.id)) : null
    if (!el) {
      missing = true
      break
    }
    const top = el.getBoundingClientRect().top
    if (currentPrompt([Number.NEGATIVE_INFINITY, top], bottom) === 1) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (!missing) return best
  const tops = items.map((item) => document.getElementById(elementId(item.id))?.getBoundingClientRect().top)
  return currentPrompt(tops, bottom)
}

export function PromptRail(props: {
  items: readonly RailItem[]
  scroller: RefObject<HTMLElement | null>
  elementId: (id: string) => string
  current: number
  onCurrent: (index: number) => void
  onJump: (item: RailItem, index: number) => void
}) {
  const { items, scroller, elementId, current, onCurrent, onJump } = props
  const [wide, setWide] = useState(false)
  const [hovered, setHovered] = useState<number | null>(null)
  const [cardTop, setCardTop] = useState<number>(0)
  const pinnedRef = useRef<number | null>(null)
  const navRef = useRef<HTMLElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const onCurrentRef = useRef(onCurrent)
  onCurrentRef.current = onCurrent

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const check = () => setWide(el.clientWidth >= Limits.WebScroll.minRailWidthPx)
    check()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(check)
    observer.observe(el)
    return () => observer.disconnect()
  }, [scroller])

  useEffect(() => {
    const el = scroller.current
    if (!el || items.length < 2) return
    const release = () => {
      pinnedRef.current = null
    }
    const sync = () => {
      if (pinnedRef.current !== null) return
      const bottom = el.getBoundingClientRect().bottom
      const next = findCurrent(items, elementId, bottom)
      if (next >= 0) onCurrentRef.current(next)
    }
    const onScroll = () => {
      if (rafRef.current !== null) return
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null
        sync()
      })
    }
    sync()
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', release, { passive: true })
    el.addEventListener('touchstart', release, { passive: true })
    el.addEventListener('pointerdown', release, { passive: true })
    window.addEventListener('keydown', release)
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', release)
      el.removeEventListener('touchstart', release)
      el.removeEventListener('pointerdown', release)
      window.removeEventListener('keydown', release)
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [scroller, items, elementId])

  if (!wide || items.length < 2) return null

  const active = hovered !== null ? items[hovered] : undefined

  const preview = (index: number, target: HTMLElement) => {
    setHovered(index)
    const nav = navRef.current
    if (!nav) return
    const navRect = nav.getBoundingClientRect()
    const btnRect = target.getBoundingClientRect()
    setCardTop(Math.round(btnRect.top - navRect.top + btnRect.height / 2))
  }

  return (
    <nav
      ref={navRef}
      aria-label="Messages in this room"
      className="prompt-rail"
      onMouseLeave={() => setHovered(null)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHovered(null)
      }}
    >
      <ol className="prompt-rail-ticks">
        {items.map((item, index) => {
          const state = hovered === index ? 'hover' : index === current ? 'current' : 'idle'
          return (
            <li key={item.id} className="prompt-rail-item">
              <button
                type="button"
                className="prompt-rail-tick"
                data-state={state}
                data-kind={item.kind}
                data-queued={item.queued || undefined}
                aria-current={index === current ? 'location' : undefined}
                aria-label={`Message ${index + 1} of ${items.length} by ${item.who}`}
                onMouseEnter={(event) => preview(index, event.currentTarget)}
                onFocus={(event) => preview(index, event.currentTarget)}
                onClick={() => {
                  pinnedRef.current = index
                  setHovered(null)
                  onCurrent(index)
                  onJump(item, index)
                }}
              >
                <span className="prompt-rail-bar" aria-hidden="true" />
              </button>
            </li>
          )
        })}
      </ol>
      {active && hovered !== null ? (
        <div className="prompt-rail-card" style={{ top: `${cardTop}px` }} role="status" aria-live="polite">
          <div className="prompt-rail-meta">
            <span className="prompt-rail-count">
              {hovered + 1} / {items.length} · {active.who}
            </span>
            <span className="prompt-rail-badge" data-kind={active.kind}>
              {kindLabel(active.kind)}
            </span>
            {active.when ? <span className="prompt-rail-when">{active.when}</span> : null}
          </div>
          <p className="prompt-rail-text">{excerpt(active.text, Limits.WebScroll.excerptChars)}</p>
          {active.reply ? <p className="prompt-rail-reply">{excerpt(active.reply, Limits.WebScroll.replyChars)}</p> : null}
        </div>
      ) : null}
    </nav>
  )
}
