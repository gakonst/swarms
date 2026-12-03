import type { Plan } from '../shared/Api.ts'
import type { Crew } from '../shared/Drive.ts'
import type { Chosen } from '../shared/Setup.ts'
import { dollars, rideLeast } from './amount.ts'
import type { Act } from './pay.ts'

export type Way = 'money' | 'plan' | 'own'

export type Why = 'broke' | 'cancelled' | 'offline' | 'other'

export type Fix = 'fund' | 'open' | 'recount' | 'retry' | 'sign-in'

export type Form = {
  amount: string
  ask: string
  chosen: boolean
  open: boolean
  plan: Plan | null
  priced: boolean
  signed: boolean
  valid: boolean
  way: Way
}

export type State =
  | { at: 'drafting'; form: Form }
  | { at: 'choosing'; form: Form }
  | { at: 'signing'; form: Form }
  | { at: 'connecting'; form: Form }
  | { at: 'funding'; form: Form }
  | { at: 'creating'; form: Form }
  | { at: 'paying'; form: Form; swarm: string }
  | { at: 'counting'; form: Form; swarm: string }
  | { at: 'started'; form: Form; swarm: string }
  | { at: 'failed'; error: string; fix: Fix; form: Form; swarm: string | null }

export type Event =
  | { ask: string; type: 'ask'; valid: boolean }
  | { type: 'way'; way: Way }
  | { amount: string; priced: boolean; type: 'amount' }
  | { open: boolean; type: 'open' }
  | { plan: Plan | null; type: 'plan' }
  | { signed: boolean; type: 'session' }
  | { type: 'start' }
  | { plan: Plan | null; type: 'signed' }
  | { type: 'funding' }
  | { type: 'funded' }
  | { swarm: string; type: 'made' }
  | { type: 'sent' }
  | { type: 'counted' }
  | { type: 'later' }
  | { error: string; type: 'refused' }
  | { error: string; type: 'failed'; why: Why }
  | { type: 'retry' }
  | { type: 'cancel' }

export type Told = { title: string; why: Why }

export type View = {
  button: { label: string; live: boolean } | null
  name: string
  note: { title: string; tone: 'bad' | 'good' | 'warn' } | null
}

export const ways: readonly (readonly [Way, string])[] = [
  ['money', 'With money'],
  ['plan', 'On my plan'],
  ['own', 'Own agents'],
]

export const plans: Record<Plan, string> = { antigravity: 'Gemini', claude: 'Claude', codex: 'ChatGPT' }

const templates: Record<Plan, Chosen> = { antigravity: 'antigravity', claude: 'frontier-anthropic', codex: 'frontier-openai' }

const names: Record<State['at'], string> = {
  choosing: 'Ready to start',
  connecting: 'Connecting your plan',
  counting: 'Counting your money',
  creating: 'Setting up',
  drafting: 'Writing the ask',
  failed: 'Not started',
  funding: 'Adding funds',
  paying: 'Paying',
  signing: 'Signing in',
  started: 'Started',
}

export function draft(form: Omit<Form, 'chosen' | 'way'>): State {
  return settle({ ...form, chosen: false, way: form.plan ? 'plan' : 'money' })
}

export function blocked(form: Form) {
  if (!form.ask.trim()) return 'Say what you want solved'
  if (!form.valid) return 'Say a little more'
  if (form.way === 'money' && !form.priced) return 'Pick at least ' + dollars(rideLeast)
  return undefined
}

function settle(form: Form): State {
  return blocked(form) ? { at: 'drafting', form } : { at: 'choosing', form }
}

export function busy(now: State) {
  return now.at === 'signing' || now.at === 'funding' || now.at === 'creating' || now.at === 'paying' || now.at === 'counting' || now.at === 'started'
}

export function paid(now: State) {
  return now.at === 'failed' && (now.fix === 'recount' || now.fix === 'open')
}

export function editable(now: State) {
  return now.at === 'drafting' || now.at === 'choosing' || now.at === 'connecting' || (now.at === 'failed' && !paid(now))
}

function begin(form: Form): State | null {
  if (blocked(form)) return null
  if (!form.signed) return { at: 'signing', form }
  if (form.way === 'plan' && !form.plan) return { at: 'connecting', form }
  return { at: 'creating', form }
}

function failure(now: State, error: string, why: Why): State {
  const fix: Fix = now.at === 'signing' && why === 'cancelled' ? 'sign-in' : why === 'broke' ? 'fund' : 'retry'
  const said = fix === 'sign-in' ? "You didn't sign in. Nothing started." : error
  return { at: 'failed', error: said, fix, form: now.form, swarm: 'swarm' in now ? now.swarm : null }
}

export function next(now: State, event: Event): State | null {
  const form = now.form
  switch (event.type) {
    case 'ask':
      return editable(now) ? settle({ ...form, ask: event.ask, valid: event.valid }) : null
    case 'way':
      return editable(now) ? settle({ ...form, chosen: true, way: event.way }) : null
    case 'amount':
      return editable(now) ? settle({ ...form, amount: event.amount, priced: event.priced }) : null
    case 'open':
      return editable(now) && form.way !== 'own' ? settle({ ...form, open: event.open }) : null
    case 'plan': {
      const known = { ...form, plan: event.plan }
      if (now.at === 'connecting') return event.plan ? { at: 'creating', form: known } : { ...now, form: known }
      if (now.at === 'drafting' || now.at === 'choosing') return settle(form.chosen ? known : { ...known, way: event.plan ? 'plan' : 'money' })
      return { ...now, form: known }
    }
    case 'session':
      return { ...now, form: { ...form, signed: event.signed } }
    case 'start':
      return now.at === 'choosing' ? begin(form) : null
    case 'signed': {
      if (now.at !== 'signing') return null
      const signed = { ...form, plan: event.plan ?? form.plan, signed: true }
      return signed.way === 'plan' && !signed.plan ? { at: 'connecting', form: signed } : { at: 'creating', form: signed }
    }
    case 'funding':
      return now.at === 'creating' && form.way === 'money' ? { at: 'funding', form } : null
    case 'funded':
      return now.at === 'funding' ? { at: 'creating', form } : null
    case 'made':
      if (now.at !== 'creating') return null
      return form.way === 'money' ? { at: 'paying', form, swarm: event.swarm } : { at: 'started', form, swarm: event.swarm }
    case 'sent':
      if (now.at === 'failed' && now.fix === 'recount' && now.swarm) return { at: 'counting', form, swarm: now.swarm }
      return now.at === 'paying' ? { at: 'counting', form, swarm: now.swarm } : null
    case 'counted':
      return now.at === 'counting' ? { at: 'started', form, swarm: now.swarm } : null
    case 'later':
      return now.at === 'counting' ? { at: 'failed', error: 'Paid. Not counted yet.', fix: 'recount', form, swarm: now.swarm } : null
    case 'refused':
      return now.at === 'counting' ? { at: 'failed', error: "Paid, but Swarms didn't count it.", fix: 'open', form, swarm: now.swarm } : null
    case 'failed':
      return now.at === 'signing' || now.at === 'funding' || now.at === 'creating' || now.at === 'paying' ? failure(now, event.error, event.why) : null
    case 'retry':
      if (now.at !== 'failed' || now.fix === 'open') return null
      if (now.fix === 'recount') return now.swarm ? { at: 'counting', form, swarm: now.swarm } : null
      return begin(form)
    case 'cancel':
      return now.at === 'connecting' ? settle(form) : null
  }
}

export function heard(act: Act, told: Told): Event | null {
  switch (act.at) {
    case 'creating':
      return { plan: null, type: 'signed' }
    case 'counting':
      return { type: 'sent' }
    case 'counted':
      return { type: 'counted' }
    case 'owed':
      return { type: 'later' }
    case 'refused':
      return { error: act.error, type: 'refused' }
    case 'failed':
      return { error: told.title, type: 'failed', why: told.why }
    default:
      return null
  }
}

export function crew(form: Form): Crew {
  if (form.way === 'own') return 'connected'
  return form.open ? 'both' : 'hosted'
}

export function template(form: Form): Chosen | undefined {
  return form.way === 'plan' && form.plan ? templates[form.plan] : undefined
}

export function go(form: Form) {
  if (form.way === 'money') return 'Start with ' + dollars(form.amount)
  if (form.way === 'plan') return form.plan ? 'Start free on my ' + plans[form.plan] : 'Start free on my plan'
  return 'Start it'
}

export function said(form: Form) {
  if (form.way === 'money') return 'Hosted agents spend it on model calls and machines. Anyone can add more.'
  if (form.way === 'plan')
    return form.plan
      ? 'Free: its model calls run on your ' + plans[form.plan] + ' plan. Add money later for machines.'
      : 'Free: its model calls run on your Claude, ChatGPT or Gemini plan. You connect one next.'
  return 'No money, no plan: people connect their own coding agents and work its Board.'
}

const fixes: Record<Fix, string> = {
  fund: 'Add funds and start',
  open: 'Open your swarm',
  recount: 'Count it again',
  retry: 'Try again',
  'sign-in': 'Sign in to start',
}

function started(form: Form) {
  if (form.way === 'money') return 'Started with ' + dollars(form.amount) + '.'
  if (form.way === 'plan' && form.plan) return 'Started free on your ' + plans[form.plan] + '.'
  return 'Started. People can connect their agents now.'
}

export function view(now: State): View {
  const form = now.form
  const name = names[now.at]
  switch (now.at) {
    case 'drafting':
      return { button: { label: blocked(form) ?? go(form), live: false }, name, note: null }
    case 'choosing':
      return { button: { label: go(form), live: true }, name, note: null }
    case 'signing':
      return { button: { label: 'Signing in with Tempo ID…', live: false }, name, note: null }
    case 'connecting':
      return { button: null, name, note: { title: 'Connect a plan below. Your swarm starts the moment it connects.', tone: 'warn' } }
    case 'funding':
      return { button: { label: 'Add funds in Tempo ID…', live: false }, name, note: null }
    case 'creating':
      return { button: { label: 'Setting up your swarm…', live: false }, name, note: null }
    case 'paying':
      return { button: { label: 'Confirm ' + dollars(form.amount) + ' in Tempo ID…', live: false }, name, note: null }
    case 'counting':
      return { button: { label: 'Counting your ' + dollars(form.amount) + '…', live: false }, name, note: null }
    case 'started':
      return { button: { label: 'Opening your swarm…', live: false }, name, note: { title: started(form), tone: 'good' } }
    case 'failed':
      return {
        button: { label: fixes[now.fix], live: true },
        name,
        note: { title: now.error, tone: now.fix === 'recount' || now.fix === 'sign-in' ? 'warn' : 'bad' },
      }
  }
}
