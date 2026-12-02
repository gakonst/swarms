import type * as AmountModule from '../../src/web/amount.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

async function ride(seed: string): Promise<Outcome> {
  const random = rng('ride', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  a.as('a ride is at least $1')
  try {
    const Amount = await load<typeof AmountModule>('src/web/amount.ts')
    applied()
    const floor = Amount.floor(undefined)
    a.equal(floor, '1.000000')
    for (const least of [...['1', '1.000000', '2.5', '10']].sort(() => random.next() - 0.5)) a.equal(Amount.floor(least), least)
    for (const amount of [...['0.01', '0.5', '0.999999', '.99']].sort(() => random.next() - 0.5)) a.equal(Amount.valid(amount, floor), false)
    for (const amount of [...['1', '1.000001', '5', '250']].sort(() => random.next() - 0.5)) a.equal(Amount.valid(amount, floor), true)
    a.equal(Amount.valid('0.01'), true)
    let refused = false
    try {
      Amount.floor('0.5')
    } catch {
      refused = true
    }
    a.equal(refused, true)
  } catch (error) {
    fail('a ride is at least $1', String((error as Error)?.stack ?? error).slice(0, 400))
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { ride }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('web.ride.least', 'src/web/amount.ts', 'const at = least ?? rideLeast', 'const at = least ?? smallest'),
    invariant: 'a ride is at least $1',
    name: 'web.ride.least',
    scenario: 'ride',
    seeds: ['1', '2'],
  },
]
