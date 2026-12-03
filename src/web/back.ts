import { dollars } from './amount.ts'
import type { Act } from './pay.ts'
import type { Told } from './start.ts'

export type Do = 'done' | 'none' | 'pay' | 'receipt' | 'recount'

export type At = 'backed' | 'blocked' | 'choosing' | 'counting' | 'creating' | 'ended' | 'failed' | 'funding' | 'paying' | 'refused' | 'signing' | 'waiting'

export type Screen = {
  at: At
  button: { do: Do; label: string; live: boolean }
  edits: boolean
  note: { title: string; tone: 'bad' | 'good' | 'warn' } | null
}

export type Seen = {
  act: Act
  adding: boolean
  amount: string
  ended?: string | undefined
  locked?: boolean | undefined
  ok: boolean
  ready: boolean
  signed?: boolean | undefined
  told: Told | undefined
  verb: string
  wants?: string | undefined
}

export const buys = "It pays for the agents' model calls and machines."

function waiting(at: At, label: string): Screen {
  return { at, button: { do: 'none', label, live: false }, edits: false, note: null }
}

export function screen(seen: Seen): Screen {
  const act = seen.act
  const sum = dollars(seen.amount)
  const offer = seen.ok ? seen.verb + ' with ' + sum : seen.verb
  if (act.at === 'counted')
    return {
      at: 'backed',
      button: { do: 'done', label: 'Done', live: true },
      edits: false,
      note: { title: (act.started ? 'Started with ' : 'You backed it with ') + dollars(act.amount) + '.', tone: 'good' },
    }
  if (seen.adding) return waiting('funding', 'Add funds in Tempo ID…')
  if (act.at === 'signing') return waiting('signing', 'Signing in with Tempo ID…')
  if (act.at === 'creating') return waiting('creating', 'Setting up…')
  if (act.at === 'paying' && seen.signed === false) return waiting('signing', 'Signing in with Tempo ID…')
  if (act.at === 'paying') return waiting('paying', 'Confirm ' + sum + ' in Tempo ID…')
  if (act.at === 'counting') return waiting('counting', 'Counting your ' + dollars(act.owed.amount) + '…')
  if (act.at === 'owed')
    return {
      at: 'waiting',
      button: { do: 'recount', label: 'Count it again', live: true },
      edits: false,
      note: { title: 'Sent. Not counted yet.', tone: 'warn' },
    }
  if (act.at === 'refused')
    return {
      at: 'refused',
      button: { do: 'receipt', label: 'See the payment', live: true },
      edits: false,
      note: { title: "Sent, but Swarms didn't count it.", tone: 'bad' },
    }
  if (seen.ended) return { at: 'ended', button: { do: 'none', label: 'Ended', live: false }, edits: false, note: { title: seen.ended, tone: 'warn' } }
  if (act.at === 'failed') {
    const told = seen.told ?? { title: 'That did not go through.', why: 'other' }
    const label = told.why === 'broke' && seen.ok ? 'Add funds, then ' + seen.verb.toLowerCase() + ' with ' + sum : offer
    return {
      at: 'failed',
      button: { do: 'pay', label, live: seen.ok && seen.ready },
      edits: true,
      note: { title: told.title, tone: told.why === 'cancelled' ? 'warn' : 'bad' },
    }
  }
  if (seen.locked && seen.wants) return { at: 'blocked', button: { do: 'none', label: seen.wants, live: false }, edits: true, note: null }
  if (!seen.ok) return { at: 'blocked', button: { do: 'none', label: offer, live: false }, edits: true, note: null }
  return { at: 'choosing', button: { do: 'pay', label: offer, live: seen.ready }, edits: true, note: null }
}
