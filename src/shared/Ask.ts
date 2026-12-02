import type { Listing, Summary } from './Api.ts'
import * as Fuzzy from './Fuzzy.ts'
import * as Limits from './Limits.ts'
import { open, type Problem } from './ResearchBrief.ts'
import * as Status from './Status.ts'
import type * as Tree from './Tree.ts'

const bounds = Limits.SharedAsk

export type Ask = { kind: 'ideas'; topic: string } | { kind: 'solve'; topic: string }

export type State = 'Working' | 'Stuck' | 'Paused' | 'Out of money' | 'Done'

const asking = /\b(?:ideas?|suggest(?:ions?)?|inspire|inspiration|recommend(?:ations?)?|brainstorm)\b|^\s*what (?:should|could|can) (?:i|we)\b/i

const filler = new Set(
  'a about any are around be can could do does for from give get got have help how i in into is it its let me more my need of on or our please really show so some something swarm swarms tell that the there these this to us want we what which with would you your idea ideas suggest suggestion suggestions inspire inspiration recommend recommendation recommendations brainstorm should start prove solve vs versus find make build fix'.split(
    ' ',
  ),
)

function fold(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

export function words(text: string) {
  return [...new Set(fold(text).split(/[^\p{L}\p{N}+#]+/u))].filter((word) => word.length >= bounds.wordLeast && !filler.has(word))
}

export function parse(text: string): Ask {
  const topic = words(text).join(' ')
  return asking.test(text) ? { kind: 'ideas', topic } : { kind: 'solve', topic }
}

function said(word: string, text: string) {
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${word.replace(/[+#]/g, '\\$&')}`, 'u').test(fold(text))
}

export function score(query: readonly string[], title: string, body: string) {
  let hits = 0
  let total = 0
  for (const word of query) {
    const named = said(word, title) ? Fuzzy.match(word, title) : undefined
    const found = named ? named.score : said(word, body) ? bounds.bodyScore : 0
    if (found <= 0) continue
    hits += 1
    total += found
  }
  return hits >= Math.ceil(query.length / 2) && hits > 0 ? total + hits * bounds.hitScore : 0
}

function ranked<T>(items: readonly T[], weigh: (item: T) => number) {
  return items
    .map((item, at) => ({ at, item, weight: weigh(item) }))
    .filter((one) => one.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.at - b.at)
    .map((one) => one.item)
}

export function listed(listing: Listing | undefined) {
  return (listing?.swarms ?? []).filter((swarm) => !Status.test(swarm) && !swarm.archivedAt)
}

export function matches(listing: Listing | undefined, topic: string, most: number = bounds.shown) {
  const query = words(topic)
  if (!query.length) return []
  return ranked(listed(listing), (swarm) => score(query, swarm.title, swarm.goal)).slice(0, most)
}

export function ideas(listing: Listing | undefined, topic: string, most: number = bounds.ideas): Problem[] {
  const free = open(listing?.swarms ?? [])
  const query = words(topic)
  const fit = query.length ? ranked(free, (problem) => score(query, problem.label + ' ' + problem.title, problem.hint + ' ' + problem.goal)) : []
  return [...fit, ...free.filter((problem) => !fit.includes(problem))].slice(0, most)
}

export function state(swarm: Summary, head?: Tree.Headline | undefined): State {
  if (swarm.answer?.done) return 'Done'
  const word = Status.standing({ ...swarm, inFlight: head?.inFlight }).word
  if (word === 'Working' || word === 'Starting') return 'Working'
  if (word === 'Needs money' || word === 'Not started' || Status.broke(swarm)) return 'Out of money'
  return word === 'Stuck' ? 'Stuck' : 'Paused'
}

export function dollars(value: number) {
  return '$' + Math.floor(Math.max(0, value)).toLocaleString('en-US')
}

export function totals(listing: Listing | undefined) {
  const swarms = listed(listing)
  const working = swarms.filter((swarm) => state(swarm, listing?.heads[swarm.id]) === 'Working').length
  const raised = (listing?.swarms ?? []).filter((swarm) => !Status.test(swarm)).reduce((sum, swarm) => sum + Math.max(0, Number(swarm.balance)), 0)
  const count = working || swarms.length
  return `${count} swarm${count === 1 ? '' : 's'}${working ? ' working' : ''} · ${dollars(raised)} raised`
}

export function tally(done: number, dead: number) {
  return `${done} done · ${dead} dead end${dead === 1 ? '' : 's'}`
}
