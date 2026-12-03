import type * as NewsModule from '../../src/web/news.ts'
import type * as ChatterModule from '../../src/shared/Chatter.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = { rounds: 300, itemsMost: 14, gists: 3 }

const named = {
  fold: 'the Updates list folds a run of updates that say the same thing into one with its count, never folds a backing, and loses none',
}

const said = ['The repository was refused again: the treasury is short.', 'Parsing is now 1.2 times C.', 'Nothing changed this turn.']

async function fold(seed: string): Promise<Outcome> {
  const random = rng('ux', 'fold', seed)
  const { fail, violations } = recorder()
  const News = await load<typeof NewsModule>('src/web/news.ts')
  const Chatter = await load<typeof ChatterModule>('src/shared/Chatter.ts')
  applied()
  let steps = 0
  for (let round = 0; round < limits.rounds; round++) {
    const list: NewsModule.Item[] = Array.from({ length: random.int(0, limits.itemsMost) }, (_, k) =>
      random.chance(0.25)
        ? { amount: '1', at: random.int(0, 50), key: 'c' + k, kind: 'backed', note: null, who: 'ada' }
        : {
            at: random.int(0, 50),
            count: 1,
            key: 'u' + k,
            kind: 'update',
            text: said[random.int(0, limits.gists - 1)] + (random.chance(0.5) ? ' More detail ' + k + '.' : ''),
          },
    )
    const out = News.folded(list)
    steps++
    const total = (items: readonly NewsModule.Item[]) => items.reduce((sum, item) => sum + (item.kind === 'update' ? item.count : 0), 0)
    if (total(out) !== total(list)) fail(named.fold, 'folding ' + total(list) + ' updates kept ' + total(out))
    const tally = (items: readonly NewsModule.Item[]) => {
      const by = new Map<string, number>()
      for (const item of items) if (item.kind === 'update') by.set(Chatter.gist(item.text), (by.get(Chatter.gist(item.text)) ?? 0) + item.count)
      return [...by].sort().join()
    }
    if (tally(out) !== tally(list)) fail(named.fold, 'updates that say different things were folded together: ' + tally(out) + ' from ' + tally(list))
    if (out.filter((item) => item.kind === 'backed').length !== list.filter((item) => item.kind === 'backed').length)
      fail(named.fold, 'a backing was folded away')
    for (let k = 1; k < out.length; k++) {
      const a = out[k - 1]!
      const b = out[k]!
      if (a.at < b.at) fail(named.fold, 'the list is not newest first at ' + k)
      if (a.kind === 'update' && b.kind === 'update' && Chatter.gist(a.text) === Chatter.gist(b.text))
        fail(named.fold, 'two updates in a row say ' + Chatter.gist(a.text))
    }
  }
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { ux_fold: fold }

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant('ux.fold', 'src/web/news.ts', '&& Chatter.gist(before.text) === Chatter.gist(item.text))', '&& !!before.text)'),
    invariant: named.fold,
    name: 'ux.fold',
    scenario: 'ux_fold',
    seeds,
  },
  {
    flip: mutant('ux.count', 'src/web/news.ts', 'count: before.count + item.count', 'count: before.count'),
    invariant: named.fold,
    name: 'ux.count',
    scenario: 'ux_fold',
    seeds,
  },
]
