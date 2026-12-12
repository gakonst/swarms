import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import * as Limits from '../shared/Limits.ts'

const gap = Limits.WebOverlay.gap

const edge = Limits.WebOverlay.edge

export function useLayer(active: boolean, onClose: () => void) {
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    if (!active) return
    const mark = Math.random().toString(Limits.WebOverlay.markRadix).slice(2)
    const marked = () => (history.state as { overlay?: string } | null)?.overlay === mark
    const popped = () => {
      if (!marked()) close.current()
    }
    const state = history.state as { depth?: number } | null
    history.pushState({ ...state, depth: (state?.depth ?? 0) + 1, overlay: mark }, '')
    addEventListener('popstate', popped)
    return () => {
      removeEventListener('popstate', popped)
      if (marked()) history.back()
    }
  }, [active])
}

export function useDialog(onClose: () => void, mounted = true) {
  const card = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const [back] = useState(() => (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : undefined))
  useLayoutEffect(() => {
    const own = card.current
    if (!mounted || !own) return
    const controls = () =>
      Array.from(own.querySelectorAll<HTMLElement>('a[href], button, input, textarea, select, [tabindex]')).filter(
        (item) => item.tabIndex >= 0 && !item.matches(':disabled') && item.getClientRects().length,
      )
    if (!own.contains(document.activeElement)) controls()[0]?.focus({ preventScroll: true })
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || (!own.contains(event.target as Node) && event.target !== document.body)) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        event.preventDefault()
        close.current()
      } else if (event.key === 'Tab') {
        const items = controls()
        if (!own.contains(document.activeElement) || document.activeElement === (event.shiftKey ? items[0] : items.at(-1))) {
          event.preventDefault()
          const next = event.shiftKey ? items.at(-1) : items[0]
          next?.focus()
        }
      }
    }
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('keydown', key)
      if (back?.isConnected) back.focus({ preventScroll: true })
    }
  }, [mounted])
  return card
}

export function Overlay(props: {
  anchor?: HTMLElement | null | undefined
  children: ReactNode
  className?: string | undefined
  label: string
  onClose: () => void
  sheet?: boolean | undefined
}) {
  const [mounted, setMounted] = useState(false)
  const card = useDialog(props.onClose, mounted)
  const [at, setAt] = useState<{ left: number; top: number } | undefined>()
  const anchor = props.sheet ? undefined : props.anchor
  useLayer(true, props.onClose)
  useEffect(() => setMounted(true), [])
  useLayoutEffect(() => {
    const own = card.current
    if (!anchor || !own) return
    const place = () => {
      const box = anchor.getBoundingClientRect()
      const size = own.getBoundingClientRect()
      const left = Math.max(edge, Math.min(box.left, innerWidth - size.width - edge))
      const below = box.bottom + gap
      const above = box.top - gap - size.height
      const top = below + size.height <= innerHeight - edge || above < edge ? Math.max(edge, Math.min(below, innerHeight - size.height - edge)) : above
      setAt((current) => (current && current.left === left && current.top === top ? current : { left, top }))
    }
    place()
    const sized = new ResizeObserver(place)
    sized.observe(own)
    addEventListener('resize', place)
    addEventListener('scroll', place, true)
    return () => {
      sized.disconnect()
      removeEventListener('resize', place)
      removeEventListener('scroll', place, true)
    }
  }, [anchor, mounted])
  if (!mounted) return null
  return createPortal(
    <div
      className="overlay"
      data-anchored={anchor ? '' : undefined}
      data-sheet={props.sheet ? '' : undefined}
      onClick={(event) => event.target === event.currentTarget && props.onClose()}
    >
      <div
        aria-label={props.label}
        aria-modal="true"
        className={props.className ? `overlay-card ${props.className}` : 'overlay-card'}
        data-placed={at ? '' : undefined}
        ref={card}
        role="dialog"
        style={at && ({ '--x': `${at.left}px`, '--y': `${at.top}px` } as CSSProperties)}
      >
        <button aria-label="Close" className="sheet-close" onClick={props.onClose} type="button">
          ×
        </button>
        {props.children}
      </div>
    </div>,
    document.body,
  )
}
