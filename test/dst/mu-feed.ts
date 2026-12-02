import type * as FeedModule from '../../src/web/feed.ts'
import * as Limits from '../../src/shared/Limits.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

const limits = { events: 60, runs: 20 }

async function feed(seed: string): Promise<Outcome> {
  const random = rng('feed', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  try {
    const Feed = await load<typeof FeedModule>('src/web/feed.ts')
    applied()
    for (let run = 0; run < limits.runs; run++) {
      let now: FeedModule.Feed = random.chance(0.5) ? Feed.loading : { at: 'ready', paging: false }
      let shown = now.at === 'ready'
      let misses = 0
      let paging = false
      let why: string | undefined
      for (let i = 0; i < limits.events; i++) {
        const event = random.pick<FeedModule.Event>([{ type: 'loaded' }, { type: 'failed', why: 'down ' + i }, { type: 'paging' }, { type: 'paged' }])
        const next = Feed.step(now, event)
        if (event.type === 'loaded') {
          shown = true
          misses = 0
          why = undefined
        }
        if (event.type === 'failed') {
          misses += 1
          why = event.why
        }
        a.as('one page of earlier messages at a time')
        if (event.type === 'paging') a.equal(next === null, !shown || paging, 'paging from ' + JSON.stringify(now))
        if (event.type === 'paging' && shown && !paging) paging = true
        if (event.type === 'paged') a.equal(next === null, !shown || !paging, 'paged from ' + JSON.stringify(now))
        if (event.type === 'paged' && shown) paging = false
        now = next ?? now
        a.equal(Feed.paging(now), shown && paging, 'paging at ' + JSON.stringify(now))
        a.as('a loaded chat stays shown when a refresh fails')
        a.equal(Feed.loaded(now), shown, 'shown at ' + JSON.stringify(now))
        a.equal(Feed.why(now), why, 'why at ' + JSON.stringify(now))
        a.as('a failed feed backs off')
        const wait = Feed.retryMs(now)
        a.equal(
          wait,
          misses ? Math.min(Limits.Client.roomBackoffMostMs, Limits.Client.roomBackoffMs * 2 ** (misses - 1)) : null,
          'wait at ' + JSON.stringify(now),
        )
      }
    }
  } catch (error) {
    fail('a failed feed backs off', String((error as Error)?.stack ?? error).slice(0, 400))
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { feed }

const file = 'src/web/feed.ts'

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('web.feed.backoff', file, '2 ** (feed.misses - 1)', '2 ** 0'),
    invariant: 'a failed feed backs off',
    name: 'web.feed.backoff',
    scenario: 'feed',
    seeds: ['1', '2'],
  },
  {
    flip: mutant('web.feed.paging', file, 'return feed.paging ? null : { ...feed, paging: true }', 'return { ...feed, paging: true }'),
    invariant: 'one page of earlier messages at a time',
    name: 'web.feed.paging',
    scenario: 'feed',
    seeds: ['1', '2'],
  },
  {
    flip: mutant(
      'web.feed.stale',
      file,
      "if (feed.at === 'ready') return { at: 'stale', misses: 1, paging, why: event.why }",
      "if (feed.at === 'ready') return { at: 'failed', misses: 1, why: event.why }",
    ),
    invariant: 'a loaded chat stays shown when a refresh fails',
    name: 'web.feed.stale',
    scenario: 'feed',
    seeds: ['1', '2'],
  },
]
