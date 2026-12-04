import type * as Drive from '../../src/shared/Drive.ts'
import type * as LimitsModule from '../../src/shared/Limits.ts'
import type * as StreamModule from '../../src/web/stream.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = { rounds: 300, rowsMost: 18 }

const named = {
  preserve: 'collapsing finished board items keeps every item in order and loses none',
  active: 'open, flying, held items and non-todo rows are never folded into a done-group',
  runs: 'consecutive runs of finished board items at or above the threshold collapse into one group with exact counts',
}

type FakeRow = { at: number; key: string; kind: 'said' } | { at: number; item: Drive.Item; key: string; kind: 'todo' }

async function group(seed: string): Promise<Outcome> {
  const random = rng('stream', 'group', seed)
  const { fail, violations } = recorder()
  const Stream = await load<typeof StreamModule>('src/web/stream.ts')
  const Limits = await load<typeof LimitsModule>('src/shared/Limits.ts')
  applied()
  let steps = 0
  const states: Drive.ItemState[] = ['done', 'dead', 'open', 'flying', 'held']
  for (let round = 0; round < limits.rounds; round++) {
    steps++
    const count = random.int(0, limits.rowsMost)
    const rows: FakeRow[] = Array.from({ length: count }, (_, idx) =>
      random.chance(0.35)
        ? { at: idx, key: 's' + idx, kind: 'said' }
        : {
            at: idx,
            item: {
              at: idx,
              id: idx + 1,
              message: idx + 1,
              source: 'lead',
              state: random.pick(states),
              title: 'Task ' + idx,
              turn: 1,
              why: null,
            },
            key: 't' + idx,
            kind: 'todo',
          },
    )
    const collapsed = Stream.collapse(rows)
    const flat: FakeRow[] = []
    for (const row of collapsed) {
      if (row.kind === 'done-group') {
        if (row.items.length < Limits.WebRoom.doneGroupLeast) fail(named.runs, 'grouped only ' + row.items.length + ' items')
        let done = 0
        let dead = 0
        for (const one of row.items) {
          if (one.item.state !== 'done' && one.item.state !== 'dead') fail(named.active, 'folded active item ' + one.item.state)
          if (one.item.state === 'done') done++
          else dead++
          flat.push(one as FakeRow)
        }
        if (done !== row.done || dead !== row.dead) fail(named.runs, 'counts mismatch')
        if (!Stream.label(row).trim()) fail(named.runs, 'empty group label')
      } else flat.push(row)
    }
    if (flat.map((one) => one.key).join() !== rows.map((one) => one.key).join()) fail(named.preserve, 'flattened order changed')
    let streak = 0
    for (const row of collapsed) {
      if (row.kind === 'todo' && (row.item.state === 'done' || row.item.state === 'dead')) {
        streak++
        if (streak >= Limits.WebRoom.doneGroupLeast) fail(named.runs, 'left ' + streak + ' finished items ungrouped')
      } else streak = 0
    }
  }
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { stream_group: group }

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant(
      'stream.active',
      'src/web/stream.ts',
      "return item.state === 'done' || item.state === 'dead'",
      "return item.state === 'done' || item.state === 'dead' || item.state === 'open'",
    ),
    invariant: named.active,
    name: 'stream.active',
    scenario: 'stream_group',
    seeds,
  },
  {
    flip: mutant(
      'stream.threshold',
      'src/web/stream.ts',
      'if (run.length < Limits.WebRoom.doneGroupLeast)',
      'if (run.length < Limits.WebRoom.doneGroupLeast + 1)',
    ),
    invariant: named.runs,
    name: 'stream.threshold',
    scenario: 'stream_group',
    seeds,
  },
  {
    flip: mutant('stream.count', 'src/web/stream.ts', 'const dead = run.length - done', 'const dead = done'),
    invariant: named.runs,
    name: 'stream.count',
    scenario: 'stream_group',
    seeds,
  },
]
