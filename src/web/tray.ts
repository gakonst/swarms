import * as Limits from '../shared/Limits.ts'

export type Action = 'ai' | 'back' | 'lend' | 'unlend' | 'connect'

export type Seat = { archived: boolean; hosted: boolean; lend: 'lend' | 'unlend' | null; steers: boolean; welcomes: boolean }

export function actions(seat: Seat): Action[] {
  if (seat.archived) return []
  const out: Action[] = []
  if (seat.steers) out.push('ai')
  if (seat.hosted) out.push('back')
  if (seat.hosted && seat.lend) out.push(seat.lend)
  if (seat.welcomes) out.push('connect')
  return out
}

export function said(at: { left: number; lenders: number; plan: string; repo: number; short: boolean }): Record<Action, { sub: string; title: string }> {
  const runs = at.lenders
    ? `${at.lenders} connected ${at.lenders === 1 ? 'account runs' : 'accounts take turns running'} it.`
    : 'No connected account runs it yet.'
  return {
    ai: { sub: 'Your next message tells the AI what to try next.', title: 'Steer the AI' },
    back: {
      sub: at.short
        ? `Repos and machines need money: a repo costs $${at.repo}. Your message goes with it as a note.`
        : 'Add money from $1. Your message goes with it as a note.',
      title: 'Back it',
    },
    connect: { sub: 'Claude Code, Codex or any agent with a shell works the Board on your machine.', title: 'Connect your own agent' },
    lend: { sub: `${runs} Yours runs its model calls on your plan, no money needed.`, title: 'Lend your account' },
    unlend: { sub: `${runs} Yours is one of them.`, title: 'Take your account back' },
  }
}

export const chipKinds = ['answer', 'back', 'lend'] as const

export type Chip = (typeof chipKinds)[number]

export function chips(at: { acts: readonly Action[]; hidden: ReadonlySet<Chip>; lenders: number; short: boolean; stuck: boolean }): Chip[] {
  const out: Chip[] = []
  if (at.stuck && at.acts.includes('ai')) out.push('answer')
  if (at.short && at.acts.includes('back')) out.push('back')
  if (!at.lenders && at.acts.includes('lend')) out.push('lend')
  return out.filter((chip) => !at.hidden.has(chip)).slice(0, Limits.WebSwarm.chips)
}

export function chipped(_plan: string): Record<Chip, string> {
  return { answer: 'Tell the AI what to do', back: 'Back it from $1', lend: 'Lend your account' }
}
