import type { CSSProperties } from 'react'
import * as Amount from './amount.ts'
import * as Limits from '../shared/Limits.ts'

const least = Number(Amount.rideLeast)

const most = Limits.WebContribute.most

export function AmountPick(props: { disabled?: boolean | undefined; onChange(v: string): void; value: string }) {
  const value = Number(props.value)
  const low = !(value >= least)
  const at = low ? least : Math.min(most, Math.round(value))
  return (
    <div className="pick">
      <div className="pick-row">
        <input
          aria-label="Amount"
          aria-valuetext={`$${at}`}
          className="pick-slide"
          disabled={props.disabled}
          max={most}
          min={least}
          onChange={(event) => props.onChange(event.target.value)}
          step={least}
          style={{ '--fill': `${((at - least) / (most - least)) * Limits.Web.percent}%` } as CSSProperties}
          type="range"
          value={at}
        />
        <label className="pick-sum field">
          <span aria-hidden="true">$</span>
          <input
            aria-label="Amount in dollars"
            disabled={props.disabled}
            inputMode="decimal"
            onBlur={() => low && props.onChange(String(least))}
            onChange={(event) => props.onChange(event.target.value.replace(',', '.').replace('$', ''))}
            value={props.value}
          />
        </label>
      </div>
      {low && <p className="pick-least">{Amount.dollars(Amount.rideLeast)} minimum</p>}
    </div>
  )
}
