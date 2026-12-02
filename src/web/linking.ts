import type { Plan } from '../shared/Api.ts'

export type Linking =
  | { at: 'idle' }
  | { at: 'starting'; plan: Plan }
  | { at: 'pasting'; plan: Exclude<Plan, 'codex'>; until: number; url: string }
  | { at: 'device'; code: string; plan: 'codex'; poll: number; until: number; url: string }
  | { at: 'finishing'; plan: Plan }
  | { at: 'expired'; plan: Plan }
  | { at: 'failed'; error: string; plan: Plan }

export type Event =
  | { plan: Plan; type: 'start' }
  | { type: 'paste'; until: number; url: string }
  | { code: string; poll: number; type: 'device'; until: number; url: string }
  | { type: 'finish' }
  | { type: 'linked' }
  | { type: 'expire' }
  | { error: string; type: 'fail' }

export const idle: Linking = { at: 'idle' }

export function step(now: Linking, event: Event): Linking | null {
  if (event.type === 'start') return now.at === 'starting' || now.at === 'finishing' ? null : { at: 'starting', plan: event.plan }
  if (now.at === 'idle' || now.at === 'expired' || now.at === 'failed') return null
  switch (event.type) {
    case 'paste':
      return now.at === 'starting' && now.plan !== 'codex' ? { at: 'pasting', plan: now.plan, until: event.until, url: event.url } : null
    case 'device':
      return now.at === 'starting' && now.plan === 'codex'
        ? { at: 'device', code: event.code, plan: 'codex', poll: event.poll, until: event.until, url: event.url }
        : null
    case 'finish':
      return now.at === 'pasting' || now.at === 'device' ? { at: 'finishing', plan: now.plan } : null
    case 'linked':
      return idle
    case 'expire':
      return now.at === 'pasting' || now.at === 'device' ? { at: 'expired', plan: now.plan } : null
    case 'fail':
      return { at: 'failed', error: event.error, plan: now.plan }
  }
}

export function plan(now: Linking) {
  return now.at === 'idle' ? undefined : now.plan
}
