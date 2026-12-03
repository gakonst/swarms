import type * as LendModule from '../../src/web/lend.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = { sessions: 300, steps: 40 }

const named = {
  confirmed: 'lending shows done only after the server confirmed it, and taking back shows done only after the server confirmed that',
  resumes: 'after signing in or connecting the plan, the action the user chose starts by itself: lend stays lend and take back stays take back',
  forward: 'every failed state names what went wrong and offers one button that tries again, and every open sheet can be closed',
  busy: 'a busy state shows no button to press and refuses a second submit until it settles',
  words: 'every state says in words what is happening and, unless busy, offers exactly one main action',
  impossible: 'events that make no sense in a state change nothing',
}

type Lend = LendModule.Lend
type Event = LendModule.Event

const submits: Event[] = [{ intent: 'lend', signed: true, type: 'open' }, { type: 'sign-in' }, { type: 'connect' }, { type: 'retry' }, { type: 'take-back' }]

function noise(random: ReturnType<typeof rng>): Event {
  return random.pick<Event>([
    { intent: random.pick(['lend', 'unlend'] as const), signed: random.chance(0.5), type: 'open' },
    { type: 'sign-in' },
    { type: 'signed-in' },
    { type: 'needs-plan' },
    { type: 'connect' },
    { type: 'paste', until: 1, url: 'https://claude.ai/oauth' },
    { code: 'K7QF-3XWM', poll: 1, type: 'device', until: 1, url: 'https://auth.openai.com/codex/device' },
    { type: 'pasted' },
    { type: 'linked' },
    { type: 'expired' },
    { type: 'confirmed' },
    { type: 'signed-out' },
    { error: 'The gateway did not answer.', type: 'failed' },
    { type: 'retry' },
    { type: 'take-back' },
    { type: 'close' },
  ])
}

async function walks(seed: string): Promise<Outcome> {
  const random = rng('lend', 'walks', seed)
  const { fail, violations } = recorder()
  const Lend = await load<typeof LendModule>('src/web/lend.ts')
  applied()
  let steps = 0
  for (let session = 0; session < limits.sessions; session++) {
    const plan = random.pick(['claude', 'codex'] as const)
    const world = { connected: random.chance(0.4), lending: random.chance(0.3), signed: random.chance(0.5) }
    let now: Lend = Lend.closed
    let wanted: LendModule.Intent | null = null
    for (let turn = 0; turn < limits.steps; turn++) {
      steps++
      const server = (on: boolean): Event => {
        const roll = random.int(0, 9)
        if (!world.signed || roll === 0)
          return Lend.heard(on ? 'lend' : 'unlend', { code: 'unauthorized', message: 'Sign in with Tempo ID to use your own AI.', status: 401 })
        if (roll === 1) return Lend.heard(on ? 'lend' : 'unlend', { code: 'upstream_failed', message: 'The gateway did not answer.', status: 502 })
        if (on && !world.connected)
          return Lend.heard('lend', {
            code: 'conflict',
            message: "This swarm's agent runs on Claude: connect your Claude plan or an Anthropic key under Use your own AI first.",
            status: 409,
          })
        if (!on && !world.lending) return Lend.heard('unlend', { code: 'access_denied', message: 'You do not lend your AI to this swarm.', status: 403 })
        world.lending = on
        return { type: 'confirmed' }
      }
      const real = (): Event => {
        switch (now.at) {
          case 'closed':
            return { intent: world.lending ? 'unlend' : 'lend', signed: world.signed, type: 'open' }
          case 'sign-in':
            return random.chance(0.8) ? { type: 'sign-in' } : { type: 'close' }
          case 'signing-in':
            if (random.chance(0.2)) return { error: 'You declined the request in Tempo ID.', type: 'failed' }
            world.signed = true
            return { type: 'signed-in' }
          case 'needs-plan':
            return random.chance(0.85) ? { type: 'connect' } : { type: 'close' }
          case 'opening':
            if (random.chance(0.15)) return { error: 'Connecting this subscription is coming soon.', type: 'failed' }
            return plan === 'claude'
              ? { type: 'paste', until: 1, url: 'https://claude.ai/oauth' }
              : { code: 'K7QF-3XWM', poll: 1, type: 'device', until: 1, url: 'https://auth.openai.com/codex/device' }
          case 'pasting':
            return random.chance(0.85) ? { type: 'pasted' } : { type: 'expired' }
          case 'approving':
          case 'linking':
            if (random.chance(0.15)) return now.at === 'approving' ? { type: 'expired' } : { error: 'That code did not work.', type: 'failed' }
            world.connected = true
            return { type: 'linked' }
          case 'lending':
            return server(true)
          case 'taking-back':
            return server(false)
          case 'lent':
            return random.chance(0.5) ? { type: 'take-back' } : { type: 'close' }
          case 'returned':
            return { type: 'close' }
          case 'failed':
            return random.chance(0.85) ? { type: 'retry' } : { type: 'close' }
        }
      }
      const event = random.chance(0.8) ? real() : noise(random)
      const was = now
      const got = Lend.next(was, event)
      if (Lend.busy(was)) for (const again of submits) if (Lend.next(was, again) !== null) fail(named.busy, was.at + ' accepts a second ' + again.type)
      if (was.at !== 'closed' && Lend.next(was, { type: 'close' })?.at !== 'closed') fail(named.forward, was.at + ' cannot be closed')
      if (was.at === 'closed' && event.type !== 'open' && got !== null) fail(named.impossible, 'a closed sheet moved on ' + event.type)
      if (!got) continue
      if (event.type === 'open') wanted = event.intent
      if (event.type === 'take-back') wanted = 'unlend'
      if (got.at === 'lent' && !(was.at === 'lending' && event.type === 'confirmed')) fail(named.confirmed, 'lent after ' + was.at + ' on ' + event.type)
      if (got.at === 'returned' && !(was.at === 'taking-back' && event.type === 'confirmed'))
        fail(named.confirmed, 'returned after ' + was.at + ' on ' + event.type)
      if (event.type === 'signed-in' && got.at !== (wanted === 'unlend' ? 'taking-back' : 'lending'))
        fail(named.resumes, 'signing in to ' + wanted + ' went to ' + got.at)
      if (event.type === 'linked' && got.at !== 'lending') fail(named.resumes, 'connecting the plan went to ' + got.at + ', not lending')
      now = got
      if (now.at === 'closed') {
        wanted = null
        continue
      }
      if (wanted && Lend.intent(now) !== wanted) fail(named.resumes, 'the user asked to ' + wanted + ' but ' + now.at + ' is about ' + Lend.intent(now))
      if (now.at === 'needs-plan' && wanted !== 'lend') fail(named.resumes, 'taking back asks to connect a plan')
      const view = Lend.view(now, plan)
      if (!view.title.trim() || !view.body.trim() || !view.eyebrow.trim()) fail(named.words, now.at + ' has no words')
      const busy = Lend.busy(now)
      if (busy !== (view.act === null)) fail(named.words, now.at + (busy ? ' is busy but offers ' + view.act?.label : ' offers nothing to do'))
      if (busy && !view.title.endsWith('…')) fail(named.busy, now.at + ' is busy but its title does not say something is happening: ' + view.title)
      if (busy !== (view.tone === 'busy')) fail(named.words, now.at + ' shows the ' + view.tone + ' tone')
      if (now.at === 'failed') {
        if (!now.error.trim() || view.body !== now.error) fail(named.forward, 'a failed state hides what went wrong')
        if (!view.act || !('event' in view.act) || view.act.event !== 'retry') fail(named.forward, 'a failed ' + now.step + ' offers no Try again')
        const retried = Lend.next(now, { type: 'retry' })
        if (!retried || !Lend.busy(retried)) fail(named.forward, 'Try again after a failed ' + now.step + ' goes to ' + retried?.at)
      }
      if ((now.at === 'lent' || now.at === 'returned') && view.tone !== 'done') fail(named.words, now.at + ' does not read as done')
    }
  }
  for (const failure of [
    { code: 'conflict', message: 'connect your Claude plan under Use your own AI first.', status: 409 },
    { code: 'unauthorized', message: 'Sign in.', status: 401 },
    { code: 'access_denied', message: 'You do not lend your AI to this swarm.', status: 403 },
  ])
    if (Lend.heard('unlend', failure).type === 'needs-plan') fail(named.resumes, 'taking back hears ' + failure.status + ' as a missing plan')
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { lend_walks: walks }

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant(
      'lend.linked',
      'src/web/lend.ts',
      "now.at === 'linking' || now.at === 'approving' ? { at: 'lending' } : null",
      "now.at === 'linking' || now.at === 'approving' ? { at: 'needs-plan' } : null",
    ),
    invariant: named.resumes,
    name: 'lend.linked',
    scenario: 'lend_walks',
    seeds,
  },
  {
    flip: mutant(
      'lend.intent',
      'src/web/lend.ts',
      "now.at === 'sign-in' || now.at === 'signing-in' ? working(now.intent) : null",
      "now.at === 'sign-in' || now.at === 'signing-in' ? working('lend') : null",
    ),
    invariant: named.resumes,
    name: 'lend.intent',
    scenario: 'lend_walks',
    seeds,
  },
  {
    flip: mutant(
      'lend.early',
      'src/web/lend.ts',
      "return now.at === 'lending' ? { at: 'needs-plan' } : null",
      "return now.at === 'lending' ? { at: 'lent' } : null",
    ),
    invariant: named.confirmed,
    name: 'lend.early',
    scenario: 'lend_walks',
    seeds,
  },
  {
    flip: mutant(
      'lend.double',
      'src/web/lend.ts',
      "return now.at === 'lent' ? { at: 'taking-back' } : null",
      "return now.at === 'lent' || now.at === 'taking-back' ? { at: 'taking-back' } : null",
    ),
    invariant: named.busy,
    name: 'lend.double',
    scenario: 'lend_walks',
    seeds,
  },
  {
    flip: mutant('lend.retry', 'src/web/lend.ts', "now.error, { event: 'retry', label: 'Try again' })", 'now.error)'),
    invariant: named.forward,
    name: 'lend.retry',
    scenario: 'lend_walks',
    seeds,
  },
  {
    flip: mutant(
      'lend.heard',
      'src/web/lend.ts',
      "if (intent === 'lend' && failure.status === Limits.Http.conflict",
      'if (failure.status === Limits.Http.conflict',
    ),
    invariant: named.resumes,
    name: 'lend.heard',
    scenario: 'lend_walks',
    seeds,
  },
]
