import { mutant } from './mh-kit.ts'
import type { Outcome } from './mi.ts'

const file = 'src/web/outbox.ts'

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = {}

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('web.outbox.offline', file, "offline(error) ? { type: 'queue' }", "!error ? { type: 'queue' }"),
    invariant: 'state',
    name: 'web.outbox.offline',
    scenario: 'outbox',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant(
      'web.outbox.forgotten',
      file,
      "(message) => move(draft.client, { message, type: 'answer' })",
      "(message) => set({ ...draft, message, state: 'sent' })",
    ),
    invariant: 'forgotten',
    name: 'web.outbox.forgotten',
    scenario: 'outbox',
    seeds: ['1', '2', '3'],
  },
]
