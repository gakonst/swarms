import type { Plan } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'

export type Linking =
  | { at: 'idle' }
  | { at: 'signing-in'; plan: Plan }
  | { at: 'starting'; plan: Plan }
  | { at: 'pasting'; plan: Exclude<Plan, 'codex'>; until: number; url: string }
  | { at: 'device'; code: string; plan: 'codex'; poll: number; until: number; url: string }
  | { at: 'finishing'; plan: Plan }
  | { at: 'expired'; plan: Plan }
  | { at: 'failed'; error: string; plan: Plan }

export type Event =
  | { plan: Plan; signed: boolean; type: 'start' }
  | { type: 'signed-in' }
  | { type: 'paste'; until: number; url: string }
  | { code: string; poll: number; type: 'device'; until: number; url: string }
  | { type: 'finish' }
  | { type: 'linked' }
  | { type: 'expire' }
  | { error: string; type: 'fail' }

export const idle: Linking = { at: 'idle' }

export const features = `popup,width=${Limits.OwnAiFlow.popupWidth},height=${Limits.OwnAiFlow.popupHeight}`

export function busy(now: Linking) {
  return now.at === 'signing-in' || now.at === 'starting' || now.at === 'finishing'
}

export function step(now: Linking, event: Event): Linking | null {
  if (event.type === 'start') {
    if (busy(now)) return null
    return event.signed ? { at: 'starting', plan: event.plan } : { at: 'signing-in', plan: event.plan }
  }
  if (now.at === 'idle' || now.at === 'expired' || now.at === 'failed') return null
  switch (event.type) {
    case 'signed-in':
      return now.at === 'signing-in' ? { at: 'starting', plan: now.plan } : null
    case 'paste':
      return now.at === 'starting' && now.plan !== 'codex' ? { at: 'pasting', plan: now.plan, until: event.until, url: event.url } : null
    case 'device':
      return now.at === 'starting' && now.plan === 'codex'
        ? { at: 'device', code: event.code, plan: 'codex', poll: event.poll, until: event.until, url: event.url }
        : null
    case 'finish':
      return now.at === 'pasting' || now.at === 'device' ? { at: 'finishing', plan: now.plan } : null
    case 'linked':
      return now.at === 'finishing' || now.at === 'device' ? idle : null
    case 'expire':
      return now.at === 'pasting' || now.at === 'device' ? { at: 'expired', plan: now.plan } : null
    case 'fail':
      return { at: 'failed', error: event.error, plan: now.plan }
  }
}

export function plan(now: Linking) {
  return now.at === 'idle' ? undefined : now.plan
}

export function pasted(plan: Plan, text: string) {
  const value = text.trim()
  if (plan === 'claude') return /^[^\s#]+#[^\s#]+$/.test(value)
  if (/^4\/\S+$/.test(value)) return true
  try {
    return !!new URL(value).searchParams.get('code')
  } catch {
    return false
  }
}

export function coded(url: string, code: string) {
  const next = new URL(url)
  next.searchParams.set('user_code', code)
  return next.href
}
