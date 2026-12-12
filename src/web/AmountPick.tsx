import type { CSSProperties } from 'react'
import * as Amount from './amount.ts'
import * as Limits from '../shared/Limits.ts'

const defaultLeast = Number(Amount.rideLeast)

const most = Limits.WebContribute.most

function sanitize(raw: string) {
  const cleaned = raw
    .replaceAll('$', '')
    .replaceAll(',', '.')
    .replace(/[^0-9.]/g, '')
  const dot = cleaned.indexOf('.')
  return dot < 0 ? cleaned : cleaned.slice(0, dot + 1) + cleaned.slice(dot + 1).replaceAll('.', '')
}

export function AmountPick(props: {
  disabled?: boolean | undefined
  focus?: number | undefined
  least?: number | undefined
  onChange(v: string): void
  value: string
}) {
  const floor = props.least && props.least > defaultLeast ? props.least : defaultLeast
  const trimmed = props.value.trim()
  const value = Number(trimmed)
  const low = trimmed === '' || !Number.isFinite(value) || value < floor
  const bad = !low && !Amount.valid(trimmed, String(floor))
  const clamped = low ? floor : Math.min(most, value)
  const at = low ? floor : Math.min(most, Math.round(value))
  const fill = most > floor ? ((clamped - floor) / (most - floor)) * Limits.Web.percent : 0
  return (
    <div className="pick">
      <div className="pick-row">
        <input
          aria-label="Amount"
          aria-valuetext={low ? `$${floor}` : `$${trimmed}`}
          className="pick-slide"
          disabled={props.disabled}
          max={most}
          min={floor}
          onChange={(event) => props.onChange(event.target.value)}
          step={1}
          style={{ '--fill': `${fill}%` } as CSSProperties}
          type="range"
          value={at}
        />
        <label className="pick-sum field">
          <span aria-hidden="true">$</span>
          <input
            aria-invalid={low || bad || undefined}
            aria-label="Amount in dollars"
            autoFocus={!!props.focus && typeof matchMedia === 'function' && !matchMedia('(pointer: coarse)').matches}
            disabled={props.disabled}
            inputMode="decimal"
            onChange={(event) => props.onChange(sanitize(event.target.value))}
            value={props.value}
          />
        </label>
      </div>
      {(low || bad) && (
        <p className="pick-least" role="alert">
          {low ? `${Amount.dollars(String(floor))} minimum` : 'Enter a valid dollar amount'}
        </p>
      )}
    </div>
  )
}
