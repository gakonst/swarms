import type { Said } from '../../src/shared/Api.ts'
import type * as Outbox from '../../src/web/outbox.ts'
import { applied, load, mutant, recorder, type Outcome } from './mh-kit.ts'

const file = 'src/web/outbox.ts'

async function twins(seed: string): Promise<Outcome> {
  const box = await load<typeof Outbox>(file)
  applied()
  const { same, violations } = recorder()
  const author = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const text = 'same text ' + seed
  const message: Said = { artifact: null, at: 1, author, id: 1, mentions: [], steer: null, text }
  const place = 'room:' + seed
  const a: Outbox.Draft = { after: 0, at: 1, author, client: 'a', place, state: 'sending', text }
  const b: Outbox.Draft = { ...a, client: 'b' }
  box.reset()
  const first = box.shown(place, [message], [a, b])
  same('single echo', 'an ambiguous echo cannot retire either draft before the answer', first.confirmed, [])
  same('single echo', 'an ambiguous echo does not add a third row', first.shown.map(box.key), ['ca', 'cb'])
  const confirmed = box.shown(place, [message], [{ ...a, message, state: 'sent' }, b])
  same('single echo', 'the answer confirms just one draft', confirmed.confirmed, [a.client])
  const next = box.shown(place, [message], [b])
  same('single echo', 'the same echo cannot confirm a second draft after the first leaves', next.landed, [])
  same('single echo', 'both keys survive', next.shown.map(box.key), first.shown.map(box.key))
  box.reset()
  box.shown(place, [message], [a, b])
  const reversed = box.shown(place, [message], [a, { ...b, message, state: 'sent' }])
  same('single echo', 'a reply by id beats a guess by text', reversed.confirmed, [b.client])
  box.reset()
  const refused = box.shown(place, [message], [{ ...a, error: 'refused', state: 'failed' }, b])
  same('single echo', 'a refused draft remains retryable', refused.landed, [b.client])
  same('single echo', 'the failure stays visible', refused.shown.at(-1)?.error, 'refused')
  box.reset()
  return { steps: 6, violations }
}

async function toggles(seed: string): Promise<Outcome> {
  const box = await load<typeof Outbox>(file)
  applied()
  const { same, violations } = recorder()
  const me = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const calls: boolean[] = []
  box.reset()
  const first = box.fly(seed, 1, '👍', me, true)
  const add = first.post(() => Promise.resolve(calls.push(true))).finally(first)
  const second = box.fly(seed, 1, '👍', me, false)
  const remove = second.post(() => Promise.resolve(calls.push(false))).finally(second)
  same('reaction order', 'a second write waits for the first', calls, [true])
  same('reaction order', 'the latest intent shows immediately', box.held(seed, 1, [{ emoji: '👍', who: [me] }]), [])
  await Promise.all([add, remove])
  same('reaction order', 'both writes arrive in order', calls, [true, false])
  same('reaction order', 'the overlay clears', box.held(seed, 1, [{ emoji: '👍', who: [me] }]), [{ emoji: '👍', who: [me] }])
  box.reset()
  return { steps: 2, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { outbox_toggles: toggles, outbox_twins: twins }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('web.outbox.ordered', file, 'previous ? previous.then(write, write) : write()', 'write()'),
    invariant: 'reaction order',
    name: 'web.outbox.ordered',
    scenario: 'outbox_toggles',
    seeds: ['1'],
  },
  {
    flip: mutant('web.outbox.twins', file, 'return owner === undefined || owner === draft.client', 'return true'),
    invariant: 'single echo',
    name: 'web.outbox.twins',
    scenario: 'outbox_twins',
    seeds: ['1'],
  },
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
