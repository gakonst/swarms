import type * as LinkModule from '../../src/web/link.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

const limits = { events: 60, runs: 20 }

async function link(seed: string): Promise<Outcome> {
  const random = rng('link', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  try {
    const Link = await load<typeof LinkModule>('src/web/link.ts')
    applied()
    for (let run = 0; run < limits.runs; run++) {
      let now = Link.opening
      let open = false
      let welcomed = false
      let timedOut = false
      for (let i = 0; i < limits.events; i++) {
        const event = random.pick<LinkModule.Event>([{ type: 'opened' }, { type: 'closed' }, { type: 'welcome' }, { type: 'timeout' }])
        const before = now
        now = Link.step(now, event)
        if (event.type === 'opened') open = true
        if (event.type === 'closed') {
          open = false
          welcomed = false
          timedOut = true
        }
        if (event.type === 'welcome') {
          open = true
          welcomed = true
        }
        if (event.type === 'timeout' && !welcomed) timedOut = true
        a.as('a live link stays live until it closes')
        a.equal(now.at, welcomed ? 'live' : timedOut ? 'down' : 'opening', JSON.stringify(event) + ' after ' + JSON.stringify(before))
        a.as('an open socket counts as connected')
        a.equal(Link.connected(now), open, JSON.stringify(event) + ' after ' + JSON.stringify(before))
      }
    }
  } catch (error) {
    fail('a live link stays live until it closes', String((error as Error)?.stack ?? error).slice(0, 400))
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { link }

const file = 'src/web/link.ts'

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('web.link.timeout', file, "return link.at === 'opening' ? { at: 'down', open: link.open } : link", "return { at: 'down', open: false }"),
    invariant: 'a live link stays live until it closes',
    name: 'web.link.timeout',
    scenario: 'link',
    seeds: ['1', '2'],
  },
  {
    flip: mutant('web.link.connected', file, "return link.at === 'live' || link.open", "return link.at === 'live'"),
    invariant: 'an open socket counts as connected',
    name: 'web.link.connected',
    scenario: 'link',
    seeds: ['1', '2'],
  },
]
