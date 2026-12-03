import * as Chatter from '../shared/Chatter.ts'

export type Item = { at: number; key: string } & (
  { kind: 'backed'; amount: string; note: string | null; who: string } | { count: number; kind: 'update'; text: string }
)

export function folded(list: readonly Item[]): Item[] {
  const out: Item[] = []
  for (const item of [...list].sort((a, b) => b.at - a.at)) {
    const before = out.at(-1)
    if (item.kind === 'update' && before?.kind === 'update' && Chatter.gist(before.text) === Chatter.gist(item.text))
      out[out.length - 1] = { ...before, count: before.count + item.count }
    else out.push(item)
  }
  return out
}
