import type { Harness } from '../shared/Setup.ts'
import * as Limits from '../shared/Limits.ts'

export type Intent = 'lend' | 'unlend'

export type Step = 'sign-in' | 'connect' | 'lend' | 'unlend'

export type Lendable = 'claude' | 'codex'

export type Lend =
  | { at: 'closed' }
  | { at: 'sign-in'; intent: Intent }
  | { at: 'signing-in'; intent: Intent }
  | { at: 'needs-plan' }
  | { at: 'opening' }
  | { at: 'pasting'; until: number; url: string }
  | { at: 'approving'; code: string; poll: number; until: number; url: string }
  | { at: 'linking' }
  | { at: 'lending' }
  | { at: 'lent' }
  | { at: 'taking-back' }
  | { at: 'returned' }
  | { at: 'failed'; error: string; intent: Intent; step: Step }

export type Event =
  | { intent: Intent; signed: boolean; type: 'open' }
  | { type: 'sign-in' }
  | { type: 'signed-in' }
  | { type: 'needs-plan' }
  | { type: 'connect' }
  | { type: 'paste'; until: number; url: string }
  | { code: string; poll: number; type: 'device'; until: number; url: string }
  | { type: 'pasted' }
  | { type: 'linked' }
  | { type: 'expired' }
  | { type: 'confirmed' }
  | { type: 'signed-out' }
  | { error: string; type: 'failed' }
  | { type: 'retry' }
  | { type: 'take-back' }
  | { type: 'close' }

export type Open = Exclude<Lend, { at: 'closed' }>

export const closed: Lend = { at: 'closed' }

export const busyStates = ['signing-in', 'opening', 'linking', 'lending', 'taking-back'] as const

export function busy(now: Lend) {
  return (busyStates as readonly string[]).includes(now.at)
}

function working(intent: Intent): Lend {
  return intent === 'lend' ? { at: 'lending' } : { at: 'taking-back' }
}

export function intent(now: Open): Intent {
  if (now.at === 'sign-in' || now.at === 'signing-in' || now.at === 'failed') return now.intent
  return now.at === 'taking-back' || now.at === 'returned' ? 'unlend' : 'lend'
}

function step(now: Open): Step | null {
  if (now.at === 'signing-in') return 'sign-in'
  if (now.at === 'opening' || now.at === 'pasting' || now.at === 'approving' || now.at === 'linking') return 'connect'
  if (now.at === 'lending') return 'lend'
  if (now.at === 'taking-back') return 'unlend'
  return null
}

export function next(now: Lend, event: Event): Lend | null {
  if (event.type === 'open') return now.at === 'closed' ? (event.signed ? working(event.intent) : { at: 'sign-in', intent: event.intent }) : null
  if (now.at === 'closed') return null
  switch (event.type) {
    case 'close':
      return closed
    case 'sign-in':
      return now.at === 'sign-in' ? { at: 'signing-in', intent: now.intent } : null
    case 'signed-in':
      return now.at === 'sign-in' || now.at === 'signing-in' ? working(now.intent) : null
    case 'signed-out':
      return now.at === 'lending' || now.at === 'taking-back' ? { at: 'sign-in', intent: intent(now) } : null
    case 'needs-plan':
      return now.at === 'lending' ? { at: 'needs-plan' } : null
    case 'connect':
      return now.at === 'needs-plan' ? { at: 'opening' } : null
    case 'paste':
      return now.at === 'opening' ? { at: 'pasting', until: event.until, url: event.url } : null
    case 'device':
      return now.at === 'opening' ? { at: 'approving', code: event.code, poll: event.poll, until: event.until, url: event.url } : null
    case 'pasted':
      return now.at === 'pasting' ? { at: 'linking' } : null
    case 'linked':
      return now.at === 'linking' || now.at === 'approving' ? { at: 'lending' } : null
    case 'expired':
      return now.at === 'pasting' || now.at === 'approving'
        ? { at: 'failed', error: 'The sign-in page timed out before it finished.', intent: 'lend', step: 'connect' }
        : null
    case 'confirmed':
      return now.at === 'lending' ? { at: 'lent' } : now.at === 'taking-back' ? { at: 'returned' } : null
    case 'failed': {
      const at = step(now)
      return at ? { at: 'failed', error: event.error, intent: intent(now), step: at } : null
    }
    case 'retry':
      if (now.at !== 'failed') return null
      if (now.step === 'sign-in') return { at: 'signing-in', intent: now.intent }
      if (now.step === 'connect') return { at: 'opening' }
      return working(now.step)
    case 'take-back':
      return now.at === 'lent' ? { at: 'taking-back' } : null
  }
}

export function heard(intent: Intent, failure: { code?: unknown; message: string; status?: unknown }): Event {
  if (failure.status === Limits.Http.unauthorized) return { type: 'signed-out' }
  if (intent === 'lend' && failure.status === Limits.Http.conflict && /own AI|connect your/i.test(failure.message)) return { type: 'needs-plan' }
  if (intent === 'unlend' && failure.status === Limits.Http.forbidden && failure.code === 'access_denied') return { type: 'confirmed' }
  return { error: failure.message, type: 'failed' }
}

export function lendable(harness: Harness): Lendable | null {
  return harness === 'claude' || harness === 'codex' ? harness : null
}

export const names: Record<Lendable, { plan: string; site: string; tiers: string }> = {
  claude: { plan: 'Claude', site: 'Claude', tiers: 'Pro or Max' },
  codex: { plan: 'ChatGPT', site: 'OpenAI', tiers: 'Plus or Pro' },
}

export function pasted(plan: Lendable, text: string) {
  const value = text.trim()
  if (plan === 'claude') return /^[^\s#]+#[^\s#]+$/.test(value)
  try {
    return !!new URL(value).searchParams.get('code')
  } catch {
    return false
  }
}

export type Act =
  { event: 'close' | 'connect' | 'retry' | 'sign-in' | 'take-back'; label: string } | { label: string; url: string } | { label: string; paste: true }

export type View = { act: Act | null; also: Act | null; body: string; eyebrow: string; title: string; tone: 'ask' | 'bad' | 'busy' | 'done' }

export function view(now: Open, plan: Lendable): View {
  const { plan: name, site, tiers } = names[plan]
  const lends = intent(now) === 'lend'
  const eyebrow = lends ? `Lend my ${name}` : `Take my ${name} back`
  const after = lends ? 'Lending starts' : `Taking your ${name} back starts`
  const shown = (tone: View['tone'], title: string, body: string, act: Act | null = null, also: Act | null = null): View => ({
    act,
    also,
    body,
    eyebrow,
    title,
    tone,
  })
  switch (now.at) {
    case 'sign-in':
      return lends
        ? shown(
            'ask',
            `Sign in to lend your ${name}`,
            `Lending lets this swarm run its model calls on your ${name} plan instead of backers' money. Take it back anytime.`,
            { event: 'sign-in', label: 'Sign in with passkey' },
          )
        : shown('ask', `Sign in again to take your ${name} back`, `Your session ended. ${after} as soon as you're in.`, {
            event: 'sign-in',
            label: 'Sign in with passkey',
          })
    case 'signing-in':
      return shown('busy', 'Waiting for your passkey…', `${after} as soon as you're in.`)
    case 'needs-plan':
      return shown(
        'ask',
        `Connect your ${name} first`,
        `This swarm runs on ${name}. Sign in to your ${name} plan (${tiers}) once, and lending starts by itself.`,
        { event: 'connect', label: `Connect ${name}` },
      )
    case 'opening':
      return shown('busy', `Opening ${site}…`, `Sign in to ${site} in the window that opens.`)
    case 'pasting':
      return shown(
        'ask',
        `Paste the code from ${site}`,
        `After you sign in, ${site} shows a code. Paste it here and lending starts by itself.`,
        { label: 'Paste the code', paste: true },
        { label: `Open ${site} again`, url: now.url },
      )
    case 'approving':
      return shown('ask', `Enter ${now.code} on ${site}`, `The code is copied. Approve it on the ${site} page and lending starts by itself.`, {
        label: `Open ${site}`,
        url: now.url,
      })
    case 'linking':
      return shown('busy', `Connecting your ${name}…`, 'Lending starts right after.')
    case 'lending':
      return shown('busy', `Lending your ${name}…`, `Handing this swarm's model calls to your ${name} plan.`)
    case 'lent':
      return shown(
        'done',
        `Your ${name} now runs this swarm.`,
        "Its model calls use your plan, so backers' money goes to repos and machines. Take it back anytime.",
        { event: 'close', label: 'Done' },
        { event: 'take-back', label: 'Take it back' },
      )
    case 'taking-back':
      return shown('busy', `Taking your ${name} back…`, `This swarm stops using your ${name} plan.`)
    case 'returned':
      return shown('done', `Your ${name} is yours again.`, 'This swarm no longer runs on your plan. Lend it again anytime from the +.', {
        event: 'close',
        label: 'Done',
      })
    case 'failed': {
      const titles: Record<Step, string> = {
        connect: `Your ${name} didn't connect.`,
        lend: `Couldn't lend your ${name}.`,
        'sign-in': "Sign-in didn't finish.",
        unlend: `Couldn't take your ${name} back.`,
      }
      return shown('bad', titles[now.step], now.error, { event: 'retry', label: 'Try again' })
    }
  }
}
