import type * as Drive from '../shared/Drive.ts'

export type Work = { at: 'waiting' } | { at: 'peer'; name: string } | { at: 'away' } | { at: 'turn'; live: boolean; n: number; with: readonly number[] }

export function of(item: Drive.Item, items: readonly Drive.Item[]): Work {
  if (item.state === 'open') return { at: 'waiting' }
  if (item.state === 'held') return { at: 'peer', name: item.holder?.name ?? 'A connected agent' }
  const n = item.turn
  if (n === null) return { at: 'away' }
  return { at: 'turn', live: item.state === 'flying', n, with: items.filter((other) => other.id !== item.id && other.turn === n).map((other) => other.id) }
}

export function said(work: Work) {
  if (work.at === 'waiting') return 'Not started yet. The AI takes it on its next turn, unless a connected agent takes it first.'
  if (work.at === 'peer') return work.name + " is working on it on its owner's machine. What it finds posts in the replies."
  if (work.at === 'away') return 'A connected agent worked on it. What it posted is in the replies.'
  const shared = work.with.length ? ' together with ' + work.with.map((id) => '#' + id).join(', ') : ''
  return (work.live ? 'The AI is working on it now, in turn ' : 'The AI worked on it in turn ') + work.n + shared + '. Every step it took:'
}
