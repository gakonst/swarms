import { assert } from '../shared/Assert.ts'
import * as Limits from '../shared/Limits.ts'
import { decimal, units } from '../shared/Memo.ts'
import { mach } from './format.ts'

export const smallest = decimal(Limits.Operations.transferLeastUnits)

export const rideLeast = decimal(Limits.WebContribute.rideLeastUnits)

export function valid(amount: string, minimum = smallest) {
  const text = amount.trim()
  if (!/^(\d+\.?\d{0,6}|\.\d{1,6})$/.test(text)) return false
  return units(text) >= units(minimum)
}

export function floor(least: string | undefined) {
  const at = least ?? rideLeast
  assert(units(at) >= Limits.WebContribute.rideLeastUnits, 'a ride is at least $1', at)
  return at
}

export function dollars(amount: string) {
  return `$${mach(decimal(units(amount)))}`.replace(/\.00$/, '')
}
