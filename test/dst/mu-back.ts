import type * as BackModule from '../../src/web/back.ts'
import type * as PayModule from '../../src/web/pay.ts'
import type * as AmountModule from '../../src/web/amount.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome, type Rng } from './mh-kit.ts'

const limits = { runs: 200, steps: 50 }

const named = {
  backed: 'Back it says backed only once the server counted the money, and says how much was counted',
  busy: 'while signing in, adding funds, paying or counting, the button is not live, says what is happening, and the amount cannot change',
  forward: 'every failed, uncounted or refused payment says what happened and offers a live way forward',
  said: 'a ready Back it offers one live button that names the amount',
}

const amounts = ['1', '5', '2.5', '0.5', '']
const busy = new Set(['signing', 'creating', 'paying', 'counting'])

function event(random: Rng): PayModule.Event {
  const owed = { amount: random.pick(['1.000000', '5.000000']), hash: '0x' + random.int(1, 9), note: '', swarm: 'sw1' }
  return random.pick<PayModule.Event>([
    { creates: random.chance(0.3), signed: random.chance(0.5), type: 'start' },
    { creates: random.chance(0.3), signed: random.chance(0.5), type: 'start' },
    { type: 'signed' },
    { type: 'created' },
    { owed, type: 'sent' },
    { owed, type: 'sent' },
    { type: 'counted' },
    { type: 'later' },
    { error: 'refused', type: 'refused' },
    { error: 'no', type: 'failed' },
    { type: 'retry' },
    { type: 'reset' },
  ])
}

async function flow(seed: string): Promise<Outcome> {
  const random = rng('back', 'flow', seed)
  const { fail, violations } = recorder()
  const Back = await load<typeof BackModule>('src/web/back.ts')
  const Pay = await load<typeof PayModule>('src/web/pay.ts')
  const Amount = await load<typeof AmountModule>('src/web/amount.ts')
  applied()
  let steps = 0
  const reached = new Set<string>()
  for (let run = 0; run < limits.runs; run++) {
    let act: PayModule.Act = Pay.idle
    let last = ''
    let adding = false
    let amount = '1'
    for (let step = 0; step < limits.steps; step++) {
      steps++
      const roll = random.next()
      if (roll < 0.6) {
        const sent = event(random)
        const moved = Pay.next(act, sent)
        if (moved) {
          act = moved
          last = sent.type
          adding = adding && Pay.busy(act)
        }
      } else if (roll < 0.75) adding = Pay.busy(act) && random.chance(0.5)
      else if (Pay.busy(act) || act.at === 'counted') continue
      else amount = random.pick(amounts)
      const ok = Amount.valid(amount, Amount.rideLeast)
      const ready = random.chance(0.85)
      const signed = random.chance(0.7)
      const ended = random.chance(0.1) ? 'This item has ended. Back the whole swarm instead.' : undefined
      const seen = {
        act,
        adding,
        amount,
        ended,
        ok,
        ready,
        signed,
        told:
          act.at === 'failed'
            ? random.pick<BackModule.Seen['told']>([
                { title: 'Cancelled. Nothing was charged.', why: 'cancelled' },
                { title: 'Not enough in your balance.', why: 'broke' },
              ])
            : undefined,
        verb: 'Back',
      }
      const screen = Back.screen(seen)
      reached.add(screen.at)
      if (screen.at === 'backed') {
        if (act.at !== 'counted' || last !== 'counted') fail(named.backed, 'backed shows while the payment is ' + act.at + ' after ' + last)
        if (act.at === 'counted' && !screen.note?.title.includes(Amount.dollars(act.amount)))
          fail(named.backed, 'backed says ' + screen.note?.title + ' for ' + act.amount)
      }
      if (act.at === 'counted' && screen.at !== 'backed') fail(named.backed, 'a counted payment shows ' + screen.at)
      if (busy.has(act.at) || adding) {
        if (screen.button.live) fail(named.busy, act.at + (adding ? ' while adding funds' : '') + ' has a live button')
        if (screen.edits) fail(named.busy, act.at + ' lets the amount change')
        if (!screen.button.label.endsWith('…')) fail(named.busy, act.at + ' says ' + screen.button.label)
      }
      if (act.at === 'paying' && !adding && !signed && screen.at !== 'signing') fail(named.busy, 'signing in before paying says ' + screen.button.label)
      if (adding && Pay.busy(act) && screen.at !== 'funding') fail(named.busy, 'adding funds shows ' + screen.at)
      if (act.at === 'owed' || act.at === 'refused' || (act.at === 'failed' && !ended)) {
        if (!screen.note?.title.trim()) fail(named.forward, act.at + ' says nothing')
        const way = screen.button.live || (act.at === 'failed' && screen.edits && !(ok && ready))
        if (!way) fail(named.forward, act.at + ' offers no way forward')
        if (act.at === 'owed' && screen.button.do !== 'recount') fail(named.forward, 'an uncounted payment offers ' + screen.button.do)
      }
      if (act.at === 'idle' && !adding && !ended && ok && ready) {
        if (!screen.button.live || screen.button.do !== 'pay') fail(named.said, 'a ready Back it has no live pay button')
        if (!screen.button.label.includes(Amount.dollars(amount))) fail(named.said, 'the button says ' + screen.button.label + ' for ' + amount)
      }
    }
  }
  for (const want of ['backed', 'choosing', 'counting', 'failed', 'funding', 'paying', 'waiting', 'refused'])
    if (!reached.has(want)) fail(named.backed, 'no run reached ' + want)
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { back_flow: flow }

const seeds = ['1', '2', '3', '4']

const file = 'src/web/back.ts'

export const canaries: Canary[] = [
  {
    flip: mutant('back.early', file, "return waiting('counting', ", "return waiting('backed', "),
    invariant: named.backed,
    name: 'back.early',
    scenario: 'back_flow',
    seeds,
  },
  {
    flip: mutant('back.funding', file, "  if (seen.adding) return waiting('funding', 'Add funds in Tempo ID…')\n", ''),
    invariant: named.busy,
    name: 'back.funding',
    scenario: 'back_flow',
    seeds,
  },
  {
    flip: mutant(
      'back.owed',
      file,
      "button: { do: 'recount', label: 'Count it again', live: true }",
      "button: { do: 'recount', label: 'Count it again', live: false }",
    ),
    invariant: named.forward,
    name: 'back.owed',
    scenario: 'back_flow',
    seeds,
  },
  {
    flip: mutant('back.label', file, "const offer = seen.ok ? seen.verb + ' with ' + sum : seen.verb", 'const offer = seen.verb'),
    invariant: named.said,
    name: 'back.label',
    scenario: 'back_flow',
    seeds,
  },
]
