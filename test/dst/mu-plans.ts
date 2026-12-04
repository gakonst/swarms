import type * as M1 from '../../src/shared/Api.ts'
import type * as M2 from '../../src/worker/machines/Key.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

const space = { cases: 300, spanMs: 3_600_000 }

const said = ['authenticated', 'pending', 'signed_out', 'expired', 'unavailable', 'needs_reauth'] as const

async function plans(seed: string): Promise<Outcome> {
  const random = rng('plans', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  const Api = await load<typeof M1>('src/shared/Api.ts')
  const Key = await load<typeof M2>('src/worker/machines/Key.ts')
  applied()
  const now = Date.now()
  const maybe = <T>(value: T) => (random.next() < 0.5 ? value : undefined)
  const draw = (): M1.PlanState => {
    const drawn = {
      email: maybe('ada@example.com'),
      expires_at: maybe(now + Math.floor((random.next() - 0.5) * space.spanMs)),
      poll_after_ms: maybe(Math.floor(random.next() * space.spanMs)),
      state: random.pick(said),
      user_code: maybe('ABCD-EFGH'),
      verification_url: maybe('https://auth.example.com/device'),
    }
    return Object.fromEntries(Object.entries(drawn).filter(([, value]) => value !== undefined)) as M1.PlanState
  }
  for (let i = 0; i < space.cases; i++) {
    const own: M1.OwnAi = {
      keys: [],
      plans: { claude: draw(), ...(random.next() < 0.5 ? { codex: draw() } : {}), ...(random.next() < 0.5 ? { antigravity: draw() } : {}) },
      subject: 'rider',
    }
    const read = Key.access(own, now)
    for (const plan of Api.plans) {
      const state = own.plans[plan]
      const sign = Api.signing(state, now)
      a.as('a pending plan sign-in has a page to open')
      if (sign.at === 'pending') {
        a.ok(typeof sign.url === 'string' && sign.url.length > 0, { plan, state })
        a.ok(sign.expires === null || sign.expires > now, { plan, state })
      }
      a.as('the worker and the page read a plan the same way')
      a.equal(sign.at === 'signed-in', state?.state === 'authenticated', JSON.stringify({ plan, state }))
      a.equal(sign.at === 'unavailable', !state || state.state === 'unavailable', JSON.stringify({ plan, state }))
      if (state) a.deepEqual(read.plans.get(plan), sign, JSON.stringify({ plan, state }))
    }
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { plans }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('plans.page', 'src/shared/Api.ts', 'return url && live\n        ?', 'return live\n        ?'),
    invariant: 'a pending plan sign-in has a page to open',
    name: 'plans.page',
    scenario: 'plans',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant(
      'plans.vocabulary',
      'src/worker/machines/Key.ts',
      'return [[name, signing(plan, now)]]',
      "return [[name, plan.state === 'authenticated' ? signing(plan, now) : { at: 'signed-out' as const }]]",
    ),
    invariant: 'the worker and the page read a plan the same way',
    name: 'plans.vocabulary',
    scenario: 'plans',
    seeds: ['1', '2', '3'],
  },
]
