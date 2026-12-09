import type * as TrayModule from '../../src/web/tray.ts'
import type * as LimitsModule from '../../src/shared/Limits.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = { rounds: 500, lendersMost: 6 }

const named = {
  one: "the composer's + offers each way to take part once and only where it works: steering for a member who may, backing on a hosted swarm, lending or taking back (never both) where a plan can run it, connecting where agents are welcome, nothing on an archived swarm",
  chips: 'suggestions above the composer are only things the + can do, at most a few, never one you hid, and a stuck AI asks to be told what to do first',
  said: 'every action in the + says what it does, and the lend line counts the subscriptions that run it',
}

async function seats(seed: string): Promise<Outcome> {
  const random = rng('tray', 'seats', seed)
  const { fail, violations } = recorder()
  const Tray = await load<typeof TrayModule>('src/web/tray.ts')
  applied()
  let steps = 0
  for (let round = 0; round < limits.rounds; round++) {
    steps++
    const seat: TrayModule.Seat = {
      archived: random.chance(0.2),
      hosted: random.chance(0.7),
      lend: random.pick(['lend', 'unlend', null] as const),
      steers: random.chance(0.6),
      welcomes: random.chance(0.5),
    }
    const acts = Tray.actions(seat)
    const has = (act: TrayModule.Action) => acts.includes(act)
    if (new Set(acts).size !== acts.length) fail(named.one, 'an action shows twice: ' + acts.join(','))
    if (seat.archived && acts.length) fail(named.one, 'an archived swarm offers ' + acts.join(','))
    if (seat.archived) continue
    if (has('ai') !== seat.steers)
      fail(named.one, 'steering is ' + (has('ai') ? 'offered' : 'missing') + ' for a seat that ' + (seat.steers ? 'may' : 'may not') + ' steer')
    if (has('back') !== seat.hosted) fail(named.one, 'backing is ' + (has('back') ? 'offered on a connected-only swarm' : 'missing on a hosted swarm'))
    if (has('lend') && has('unlend')) fail(named.one, 'lend and take back both show')
    const lends = seat.hosted && seat.lend !== null
    if ((has('lend') || has('unlend')) !== lends)
      fail(named.one, 'lending shows ' + (has('lend') || has('unlend')) + ' where a plan ' + (lends ? 'can' : 'cannot') + ' run it')
    if (lends && !has(seat.lend!)) fail(named.one, 'the seat lends ' + seat.lend + ' but the + offers ' + acts.join(','))
    if (has('connect') !== seat.welcomes)
      fail(named.one, 'connecting is ' + (has('connect') ? 'offered where agents are not welcome' : 'missing where agents are welcome'))
    const lenders = random.int(0, limits.lendersMost)
    const said = Tray.said({ left: random.int(0, 9), lenders, plan: 'Claude', repo: 3, short: random.chance(0.5) })
    for (const act of acts) if (!said[act]?.title.trim() || !said[act]?.sub.trim()) fail(named.said, act + ' has no words')
    const counted = lenders ? said.lend.sub.startsWith(lenders + ' connected') : said.lend.sub.startsWith('No connected')
    if (!counted) fail(named.said, 'with ' + lenders + ' lenders the lend line says ' + said.lend.sub)
  }
  return { steps, violations }
}

async function suggested(seed: string): Promise<Outcome> {
  const random = rng('tray', 'chips', seed)
  const { fail, violations } = recorder()
  const Tray = await load<typeof TrayModule>('src/web/tray.ts')
  const Limits = await load<typeof LimitsModule>('src/shared/Limits.ts')
  applied()
  let steps = 0
  const all: TrayModule.Action[] = ['ai', 'back', 'lend', 'unlend', 'connect']
  for (let round = 0; round < limits.rounds; round++) {
    steps++
    const acts = all.filter(() => random.chance(0.5))
    const hidden = new Set(Tray.chipKinds.filter(() => random.chance(0.3)))
    const at = { acts, hidden, lenders: random.int(0, 3), short: random.chance(0.5), stuck: random.chance(0.5) }
    const got = Tray.chips(at)
    if (got.length > Limits.WebSwarm.chips) fail(named.chips, got.length + ' suggestions show')
    if (new Set(got).size !== got.length) fail(named.chips, 'a suggestion shows twice')
    for (const chip of got) {
      if (hidden.has(chip)) fail(named.chips, chip + ' shows after it was hidden')
      const needs = chip === 'answer' ? 'ai' : chip
      if (!acts.includes(needs)) fail(named.chips, chip + ' shows but the + cannot do ' + needs)
    }
    if (got.includes('answer') && got[0] !== 'answer') fail(named.chips, 'telling a stuck AI what to do is not the first suggestion')
    if (at.stuck && acts.includes('ai') && !hidden.has('answer') && !got.includes('answer'))
      fail(named.chips, 'a stuck AI gets no suggestion to tell it what to do')
    if (got.includes('lend') && at.lenders) fail(named.chips, 'lending is suggested though ' + at.lenders + ' subscriptions run it')
    if (got.includes('back') && !at.short) fail(named.chips, 'backing is suggested though it has money')
    for (const chip of got) if (!Tray.chipped('Claude')[chip]?.trim()) fail(named.chips, chip + ' has no words')
  }
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { tray_chips: suggested, tray_seats: seats }

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant('tray.hidden', 'src/web/tray.ts', 'out.filter((chip) => !at.hidden.has(chip))', 'out.filter((chip) => !!chip)'),
    invariant: named.chips,
    name: 'tray.hidden',
    scenario: 'tray_chips',
    seeds,
  },
  {
    flip: mutant('tray.chip.lend', 'src/web/tray.ts', "if (!at.lenders && at.acts.includes('lend'))", "if (at.acts.includes('lend'))"),
    invariant: named.chips,
    name: 'tray.chip.lend',
    scenario: 'tray_chips',
    seeds,
  },
  {
    flip: mutant('tray.chip.answer', 'src/web/tray.ts', "if (at.stuck && at.acts.includes('ai')) out.push('answer')", "if (at.stuck) out.push('answer')"),
    invariant: named.chips,
    name: 'tray.chip.answer',
    scenario: 'tray_chips',
    seeds,
  },
  {
    flip: mutant('tray.back', 'src/web/tray.ts', "  if (seat.hosted) out.push('back')", "  out.push('back')"),
    invariant: named.one,
    name: 'tray.back',
    scenario: 'tray_seats',
    seeds,
  },
  {
    flip: mutant('tray.lend', 'src/web/tray.ts', 'out.push(seat.lend)', "out.push('lend')"),
    invariant: named.one,
    name: 'tray.lend',
    scenario: 'tray_seats',
    seeds,
  },
  {
    flip: mutant('tray.archived', 'src/web/tray.ts', '  if (seat.archived) return []\n', ''),
    invariant: named.one,
    name: 'tray.archived',
    scenario: 'tray_seats',
    seeds,
  },
  {
    flip: mutant('tray.count', 'src/web/tray.ts', '${at.lenders} connected', 'connected'),
    invariant: named.said,
    name: 'tray.count',
    scenario: 'tray_seats',
    seeds,
  },
]
