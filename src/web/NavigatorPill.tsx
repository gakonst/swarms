import { useEffect } from 'react'
import { newLabel } from './scroll.ts'

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

export function NavigatorPill(props: {
  current: number
  currentWho?: string | undefined
  newCount: number
  onJumpIndex: (index: number) => void
  onLatest: () => void
  onFirstNew?: () => void
  scrolledUp: boolean
  total: number
}) {
  const { current, currentWho, newCount, onJumpIndex, onLatest, onFirstNew, scrolledUp, total } = props
  const clamped = total > 0 ? Math.max(0, Math.min(current, total - 1)) : -1
  const hasStepper = total >= 2
  const visible = scrolledUp || newCount > 0 || (hasStepper && clamped >= 0 && clamped < total - 1)

  useEffect(() => {
    if (!hasStepper) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return
      if (isEditable(event.target)) return
      if (event.code === 'BracketLeft' || event.key === '[') {
        if (clamped > 0) {
          event.preventDefault()
          onJumpIndex(clamped - 1)
        }
      } else if (event.code === 'BracketRight' || event.key === ']') {
        if (clamped < total - 1) {
          event.preventDefault()
          onJumpIndex(clamped + 1)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [hasStepper, clamped, total, onJumpIndex])

  if (!visible) return null

  return (
    <div className="nav-pill-row">
      <div className="nav-pill" role="toolbar" aria-label="Message navigation">
        {hasStepper ? (
          <div className="nav-pill-step">
            <button
              type="button"
              className="nav-pill-btn nav-pill-arrow"
              disabled={clamped <= 0}
              title="Previous message (Alt+[)"
              aria-label="Previous message"
              onClick={() => {
                if (clamped > 0) onJumpIndex(clamped - 1)
              }}
            >
              ↑
            </button>
            <span className="nav-pill-pos">
              <span className="nav-pill-num">
                {clamped + 1} / {total}
              </span>
              {currentWho ? <span className="nav-pill-who">· {currentWho}</span> : null}
            </span>
            <button
              type="button"
              className="nav-pill-btn nav-pill-arrow"
              disabled={clamped >= total - 1}
              title="Next message (Alt+])"
              aria-label="Next message"
              onClick={() => {
                if (clamped < total - 1) onJumpIndex(clamped + 1)
              }}
            >
              ↓
            </button>
          </div>
        ) : null}
        {newCount > 0 ? (
          <>
            {hasStepper ? <span className="nav-pill-sep" aria-hidden="true" /> : null}
            <button
              type="button"
              className="nav-pill-btn nav-pill-new"
              onClick={() => {
                if (onFirstNew) onFirstNew()
                else onLatest()
              }}
            >
              {newLabel(newCount)}
            </button>
          </>
        ) : null}
        {scrolledUp ? (
          <>
            {hasStepper || newCount > 0 ? <span className="nav-pill-sep" aria-hidden="true" /> : null}
            <button type="button" className="nav-pill-btn nav-pill-latest" onClick={onLatest}>
              Latest ↓
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}
