import type * as LinkingModule from '../../src/web/linking.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = { rounds: 400, steps: 24 }

const named = {
  resumes: 'a plan picked while signed out signs in first, then connects that same plan without another tap',
  confirmed: 'a plan shows connected only after its sign-in finished: a pasted code was checked or the device approval came back',
  busy: 'while signing in, starting or checking a code, another tap on any plan does nothing',
  forward: 'a failed or timed-out plan can always be picked again',
}

type Plan = LinkingModule.Linking extends infer L ? (L extends { plan: infer P } ? P : never) : never

function event(random: ReturnType<typeof rng>, plans: Plan[]): LinkingModule.Event {
  const until = 1000
  return random.pick([
    { plan: random.pick(plans), signed: random.chance(0.5), type: 'start' },
    { type: 'signed-in' },
    { type: 'paste', until, url: 'https://example.com/a' },
    { code: 'ABCD', poll: 10, type: 'device', until, url: 'https://example.com/d' },
    { type: 'finish' },
    { type: 'linked' },
    { type: 'expire' },
    { error: 'no', type: 'fail' },
  ] as LinkingModule.Event[])
}

async function walk(seed: string): Promise<Outcome> {
  const random = rng('linking', 'walk', seed)
  const { fail, violations } = recorder()
  const Linking = await load<typeof LinkingModule>('src/web/linking.ts')
  applied()
  const plans: Plan[] = ['claude', 'codex', 'antigravity']
  let steps = 0
  for (let round = 0; round < limits.rounds; round++) {
    let now = Linking.idle
    let picked: { plan: Plan; signed: boolean } | null = null
    for (let i = 0; i < limits.steps; i++) {
      steps++
      const sent = event(random, plans)
      const next = Linking.step(now, sent)
      const busy = now.at === 'signing-in' || now.at === 'starting' || now.at === 'finishing'
      if (sent.type === 'start' && busy && next) fail(named.busy, 'a tap on ' + sent.plan + ' moved ' + now.at + ' to ' + next.at)
      if (sent.type === 'start' && (now.at === 'failed' || now.at === 'expired') && !next)
        fail(named.forward, 'picking ' + sent.plan + ' after ' + now.at + ' did nothing')
      if (sent.type === 'start' && next) {
        picked = { plan: sent.plan, signed: sent.signed }
        if (!sent.signed && next.at !== 'signing-in') fail(named.resumes, 'a signed-out pick went to ' + next.at + ' instead of signing in')
        if (sent.signed && next.at !== 'starting') fail(named.resumes, 'a signed-in pick went to ' + next.at)
        if (Linking.plan(next) !== sent.plan) fail(named.resumes, 'picked ' + sent.plan + ' but the flow holds ' + Linking.plan(next))
      }
      if (sent.type === 'signed-in' && now.at === 'signing-in') {
        if (!next || next.at !== 'starting') fail(named.resumes, 'signing in finished but the connect did not start')
        else if (next.plan !== now.plan) fail(named.resumes, 'signing in for ' + now.plan + ' started ' + next.plan)
      }
      if (next && next.at === 'idle' && now.at !== 'idle' && now.at !== 'finishing' && now.at !== 'device')
        fail(named.confirmed, now.at + ' became connected on ' + sent.type)
      if (next && next.at === 'starting' && now.at !== 'signing-in' && sent.type !== 'start') fail(named.resumes, 'started from ' + now.at)
      if (next && picked && Linking.plan(next) !== undefined && Linking.plan(next) !== picked.plan) fail(named.resumes, 'the flow switched plans on its own')
      if (next) now = next
    }
  }
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { linking_walk: walk }

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant(
      'linking.signed',
      'src/web/linking.ts',
      "event.signed ? { at: 'starting', plan: event.plan } : { at: 'signing-in', plan: event.plan }",
      "{ at: 'starting', plan: event.plan }",
    ),
    invariant: named.resumes,
    name: 'linking.signed',
    scenario: 'linking_walk',
    seeds,
  },
  {
    flip: mutant(
      'linking.resume',
      'src/web/linking.ts',
      "now.at === 'signing-in' ? { at: 'starting', plan: now.plan } : null",
      "now.at === 'signing-in' ? idle : null",
    ),
    invariant: named.confirmed,
    name: 'linking.resume',
    scenario: 'linking_walk',
    seeds,
  },
  {
    flip: mutant('linking.busy', 'src/web/linking.ts', '    if (busy(now)) return null\n', ''),
    invariant: named.busy,
    name: 'linking.busy',
    scenario: 'linking_walk',
    seeds,
  },
  {
    flip: mutant('linking.linked', 'src/web/linking.ts', "now.at === 'finishing' || now.at === 'device' ? idle : null", 'idle'),
    invariant: named.confirmed,
    name: 'linking.linked',
    scenario: 'linking_walk',
    seeds,
  },
]
