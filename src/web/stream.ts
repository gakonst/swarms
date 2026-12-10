import type * as Drive from '../shared/Drive.ts'
import * as Topic from '../shared/Topic.ts'
import * as Limits from '../shared/Limits.ts'

export type TodoEntry<T> = { at: number; item: Drive.Item; key: string; kind: 'todo' } & T

export type DoneGroup<T> = {
  at: number
  dead: number
  done: number
  items: readonly TodoEntry<T>[]
  key: string
  kind: 'done-group'
}

export type StreamRow<R extends { kind: string }, T> = R | DoneGroup<T>

function finished<R extends { kind: string }, T>(row: R): row is R & TodoEntry<T> {
  if (row.kind !== 'todo') return false
  const item = (row as unknown as TodoEntry<T>).item
  return item.state === 'done' || item.state === 'dead'
}

export function collapse<R extends { kind: string }, T = Record<string, never>>(rows: readonly R[]): StreamRow<R, T>[] {
  const out: StreamRow<R, T>[] = []
  let run: (R & TodoEntry<T>)[] = []
  const flush = () => {
    if (!run.length) return
    if (run.length < Limits.WebRoom.doneGroupLeast) {
      for (const one of run) out.push(one)
    } else {
      const done = run.filter((one) => one.item.state === 'done').length
      const dead = run.length - done
      const first = run[0]!
      const last = run[run.length - 1]!
      out.push({
        at: last.at,
        dead,
        done,
        items: run,
        key: 'g:' + first.key + ':' + last.key,
        kind: 'done-group',
      })
    }
    run = []
  }
  for (const row of rows) {
    if (finished<R, T>(row)) run.push(row)
    else {
      flush()
      out.push(row)
    }
  }
  flush()
  return out
}

export function label(group: { dead: number; done: number; items?: readonly { item: { title: string } }[] }) {
  const parts: string[] = []
  if (group.done > 0) parts.push(String(group.done) + ' completed')
  if (group.dead > 0) parts.push(group.dead === 1 ? '1 dead end' : String(group.dead) + ' dead ends')
  const head = parts.join(' · ')
  const titles = (group.items ?? [])
    .slice(0, Limits.SharedTopic.previewTitles)
    .map((one) => Topic.splitTitle(one.item.title).title)
    .filter(Boolean)
  return titles.length ? head + ' — ' + titles.join(' · ') : head
}
