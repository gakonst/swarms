import type * as StartModule from '../../src/web/start.ts'
import type * as PayModule from '../../src/web/pay.ts'
import type * as AmountModule from '../../src/web/amount.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome, type Rng } from './mh-kit.ts'

const limits = {
  reach: ['money:started', 'plan:started', 'own:started', 'plan:connecting', 'money:funding', 'money:counting', 'money:failed', 'plan:failed'],
  runs: 300,
  steps: 60,
}

const named = {
  confirmed: 'a swarm shows started only after the server made it, and a start with money only after the server counted the money',
  resumes: 'after signing in, adding funds or connecting a plan, the start the person chose carries on by itself and never drops back to the form',
  forward: 'every failed state says what went wrong and offers a live button that fixes it in place',
  single: 'busy states refuse a second start and every edit, and keep the chosen way, ask and amount',
  said: 'the main button says exactly what will happen: the amount for money, the plan for free, and only a ready form has a live button',
  paid: 'once money is sent the form locks: no edit can turn a paid start into a second swarm',
  crew: 'each way creates the crew it promises: only people for own agents, hosted plus people when welcome, a plan template only on a plan',
}

const asks = ['', ' ', 'Port sqlite to Rust', 'Prove it']
const amounts = ['1', '2.5', '0.5', '', '100']
const plans = [null, 'claude', 'codex', 'antigravity'] as const
const whys = ['broke', 'cancelled', 'offline', 'other'] as const

function told(random: Rng): StartModule.Told {
  return { title: random.pick(['Cancelled. Nothing was charged.', 'Not enough in your balance.', "Couldn't reach Swarms. Try again."]), why: random.pick(whys) }
}

function person(random: Rng, Amount: typeof AmountModule): StartModule.Event {
  const ask = random.pick(asks)
  const amount = random.pick(amounts)
  return random.pick<StartModule.Event>([
    { ask, type: 'ask', valid: ask.trim().length > 4 && random.chance(0.8) },
    { type: 'way', way: random.pick(['money', 'plan', 'own'] as const) },
    { amount, priced: Amount.valid(amount, Amount.rideLeast), type: 'amount' },
    { open: random.chance(0.5), type: 'open' },
    { type: 'start' },
    { type: 'start' },
    { type: 'retry' },
    { type: 'cancel' },
  ])
}

function world(random: Rng, money: boolean): StartModule.Event {
  const said = told(random)
  const all: StartModule.Event[] = [
    { plan: random.pick(plans), type: 'plan' },
    { signed: random.chance(0.7), type: 'session' },
    { plan: random.pick(plans), type: 'signed' },
    { swarm: 'sw' + random.int(1, 3), type: 'made' },
    { error: said.title, type: 'failed', why: said.why },
    { type: 'funding' },
    { type: 'funded' },
  ]
  if (!money) all.push({ type: 'sent' }, { type: 'counted' }, { type: 'later' }, { error: 'no', type: 'refused' })
  return random.pick(all)
}

function payEvent(random: Rng, act: PayModule.Act, made: boolean): PayModule.Event {
  const owed = { amount: '1.000000', hash: '0x' + random.int(1, 9), note: '', started: true, swarm: 'sw1' }
  if (random.chance(0.6)) {
    if (act.at === 'signing') return { type: 'signed' }
    if (act.at === 'creating' && made) return { type: 'created' }
    if (act.at === 'paying') return { owed, type: 'sent' }
    if (act.at === 'counting') return random.chance(0.7) ? { type: 'counted' } : { type: 'later' }
  }
  return random.pick<PayModule.Event>([
    { type: 'signed' },
    { type: 'created' },
    { owed, type: 'sent' },
    { type: 'counted' },
    { type: 'later' },
    { error: 'refused', type: 'refused' },
    { error: random.pick(['You declined the request in Tempo ID.', 'Your balance is less than the amount.']), type: 'failed' },
    { type: 'retry' },
  ])
}

async function flow(seed: string): Promise<Outcome> {
  const random = rng('start', 'flow', seed)
  const { fail, violations } = recorder()
  const Start = await load<typeof StartModule>('src/web/start.ts')
  const Pay = await load<typeof PayModule>('src/web/pay.ts')
  const Amount = await load<typeof AmountModule>('src/web/amount.ts')
  applied()
  let steps = 0
  const reached = new Set<string>()
  for (let run = 0; run < limits.runs; run++) {
    const ask = random.pick(asks)
    let now = Start.draft({
      amount: '1',
      ask,
      open: random.chance(0.7),
      plan: random.pick(plans),
      priced: true,
      signed: random.chance(0.5),
      valid: ask.trim().length > 4,
    })
    let act: PayModule.Act = Pay.idle
    let made = false
    let counted = false
    for (let step = 0; step < limits.steps; step++) {
      steps++
      const from = now
      const money = from.form.way === 'money'
      const roll = random.next()
      let event: StartModule.Event | null
      if (roll < 0.45) event = person(random, Amount)
      else if (money && Start.busy(from) && roll < 0.8) {
        const moved = Pay.next(act, payEvent(random, act, made))
        if (!moved) continue
        act = moved
        if (act.at === 'counted') counted = true
        event = Start.heard(act, told(random))
      } else event = world(random, money)
      if (!event) continue
      const to = Start.next(from, event)
      check(Start, from, event, to)
      if (!to) continue
      if (event.type === 'start' || (event.type === 'retry' && from.at === 'failed' && from.fix !== 'recount')) {
        made = false
        counted = false
        if (money)
          act =
            Pay.next(act.at === 'idle' || act.at === 'failed' || act.at === 'counted' || act.at === 'refused' ? act : Pay.idle, {
              creates: true,
              signed: from.form.signed,
              type: 'start',
            }) ?? Pay.idle
      }
      if (event.type === 'retry' && from.at === 'failed' && from.fix === 'recount') act = Pay.next(act, { type: 'retry' }) ?? act
      if (event.type === 'made') made = true
      if (to.at === 'started' && from.at !== 'started') {
        if (!made) fail(named.confirmed, 'started on ' + event.type + ' from ' + from.at + ' before the server made the swarm')
        if (to.form.way === 'money' && (!counted || act.at !== 'counted'))
          fail(named.confirmed, 'a start with money shows started while the payment is ' + act.at)
      }
      reached.add(to.form.way + ':' + to.at)
      now = to
    }
  }
  for (const want of limits.reach) if (!reached.has(want)) fail(named.confirmed, 'no run reached ' + want)
  return { steps, violations }

  function check(Start: typeof StartModule, from: StartModule.State, event: StartModule.Event, to: StartModule.State | null) {
    const view = Start.view(from)
    if (!view.name.trim()) fail(named.said, from.at + ' has no name')
    if (Start.busy(from)) {
      if (event.type === 'start' && to) fail(named.single, 'a second start is accepted while ' + from.at)
      if ((event.type === 'ask' || event.type === 'way' || event.type === 'amount' || event.type === 'open') && to)
        fail(named.single, event.type + ' changes the form while ' + from.at)
      if (view.button?.live) fail(named.single, from.at + ' shows a live button')
      if (to && (to.form.way !== from.form.way || to.form.ask !== from.form.ask || to.form.amount !== from.form.amount))
        fail(named.single, event.type + ' changed the way, ask or amount while ' + from.at)
    }
    if (from.at === 'failed') {
      if (!view.button?.live || !view.button.label.trim()) fail(named.forward, 'failed (' + from.fix + ') offers no live button')
      if (!view.note?.title.trim()) fail(named.forward, 'failed (' + from.fix + ') does not say what went wrong')
      if (from.fix !== 'open' && !Start.next(from, { type: 'retry' })) fail(named.forward, 'the ' + from.fix + ' button does nothing')
      if (from.fix === 'open' && !from.swarm) fail(named.forward, 'failed offers to open a swarm that was never made')
    }
    if (Start.paid(from) && to && (event.type === 'ask' || event.type === 'way' || event.type === 'amount' || event.type === 'open'))
      fail(named.paid, event.type + ' edits a start that already paid (' + from.at + ')')
    if (from.at === 'choosing') {
      if (!view.button?.live) fail(named.said, 'a ready form has no live button')
      const label = view.button?.label ?? ''
      const form = from.form
      if (form.way === 'money' && label !== 'Start with ' + Amount.dollars(form.amount)) fail(named.said, 'money says ' + label)
      if (form.way === 'plan' && form.plan && !(label.includes('free') && label.includes(Start.plans[form.plan])))
        fail(named.said, 'a ' + form.plan + ' plan says ' + label)
      if (form.way === 'own' && label !== 'Start it') fail(named.said, 'own agents says ' + label)
    }
    if (from.at === 'drafting' && view.button?.live) fail(named.said, 'an unfinished form has a live button')
    if (to && event.type === 'start' && from.at !== 'choosing') fail(named.said, 'start from ' + from.at)
    if (to && from.at === 'signing' && event.type === 'signed' && to.at !== 'creating' && to.at !== 'connecting')
      fail(named.resumes, 'after signing in it went to ' + to.at)
    if (to && from.at === 'connecting' && event.type === 'plan' && event.plan && to.at !== 'creating')
      fail(named.resumes, 'after connecting a plan it went to ' + to.at)
    if (to && from.at === 'funding' && event.type === 'funded' && to.at !== 'creating') fail(named.resumes, 'after adding funds it went to ' + to.at)
    if (to && from.at === 'failed' && from.fix === 'recount' && event.type === 'sent' && to.at !== 'counting')
      fail(named.resumes, 'a recount that started on its own is not shown')
    const form = from.form
    const crew = Start.crew(form)
    if (form.way === 'own' ? crew !== 'connected' : crew !== (form.open ? 'both' : 'hosted'))
      fail(named.crew, form.way + ' open=' + form.open + ' creates crew ' + crew)
    if ((Start.template(form) !== undefined) !== (form.way === 'plan' && !!form.plan)) fail(named.crew, form.way + ' gets template ' + Start.template(form))
  }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { start_flow: flow }

const seeds = ['1', '2', '3', '4']

const file = 'src/web/start.ts'

export const canaries: Canary[] = [
  {
    flip: mutant('start.paid', file, "(now.at === 'failed' && !paid(now))", "now.at === 'failed'"),
    invariant: named.paid,
    name: 'start.paid',
    scenario: 'start_flow',
    seeds,
  },
  {
    flip: mutant(
      'start.resume',
      file,
      "? { at: 'connecting', form: signed } : { at: 'creating', form: signed }",
      "? { at: 'connecting', form: signed } : settle(signed)",
    ),
    invariant: named.resumes,
    name: 'start.resume',
    scenario: 'start_flow',
    seeds,
  },
  {
    flip: mutant('start.double', file, "return now.at === 'choosing' ? begin(form) : null", "return now.at === 'choosing' || busy(now) ? begin(form) : null"),
    invariant: named.single,
    name: 'start.double',
    scenario: 'start_flow',
    seeds,
  },
  {
    flip: mutant(
      'start.unpaid',
      file,
      "return form.way === 'money' ? { at: 'paying', form, swarm: event.swarm }",
      "return form.way === 'money' ? { at: 'started', form, swarm: event.swarm }",
    ),
    invariant: named.confirmed,
    name: 'start.unpaid',
    scenario: 'start_flow',
    seeds,
  },
  {
    flip: mutant(
      'start.stuck',
      file,
      "if (now.at !== 'failed' || now.fix === 'open') return null",
      "if (now.at !== 'failed' || now.fix !== 'retry') return null",
    ),
    invariant: named.forward,
    name: 'start.stuck',
    scenario: 'start_flow',
    seeds,
  },
  {
    flip: mutant('start.label', file, "return 'Start with ' + dollars(form.amount)", "return 'Start'"),
    invariant: named.said,
    name: 'start.label',
    scenario: 'start_flow',
    seeds,
  },
  {
    flip: mutant('start.crew', file, "return form.open ? 'both' : 'hosted'", "return 'both'"),
    invariant: named.crew,
    name: 'start.crew',
    scenario: 'start_flow',
    seeds,
  },
]
