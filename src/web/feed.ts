import { assert } from '../shared/Assert.ts'
import * as Limits from '../shared/Limits.ts'

export type Feed =
  | { at: 'loading' }
  | { at: 'failed'; misses: number; why: string }
  | { at: 'ready'; paging: boolean }
  | { at: 'stale'; misses: number; paging: boolean; why: string }

export type Event = { type: 'loaded' } | { type: 'failed'; why: string } | { type: 'paging' } | { type: 'paged' }

export const loading: Feed = { at: 'loading' }

export function step(feed: Feed, event: Event): Feed | null {
  const paging = feed.at === 'ready' || feed.at === 'stale' ? feed.paging : false
  if (event.type === 'loaded') return { at: 'ready', paging }
  if (event.type === 'failed') {
    if (feed.at === 'loading') return { at: 'failed', misses: 1, why: event.why }
    if (feed.at === 'failed') return { at: 'failed', misses: feed.misses + 1, why: event.why }
    if (feed.at === 'ready') return { at: 'stale', misses: 1, paging, why: event.why }
    return { ...feed, misses: feed.misses + 1, why: event.why }
  }
  if (feed.at !== 'ready' && feed.at !== 'stale') return null
  if (event.type === 'paging') return feed.paging ? null : { ...feed, paging: true }
  return feed.paging ? { ...feed, paging: false } : null
}

export function loaded(feed: Feed) {
  return feed.at === 'ready' || feed.at === 'stale'
}

export function paging(feed: Feed) {
  return (feed.at === 'ready' || feed.at === 'stale') && feed.paging
}

export function why(feed: Feed) {
  return feed.at === 'failed' || feed.at === 'stale' ? feed.why : undefined
}

export function retryMs(feed: Feed) {
  if (feed.at !== 'failed' && feed.at !== 'stale') return null
  assert(feed.misses >= 1, 'a failed feed counts its misses', feed)
  return Math.min(Limits.Client.roomBackoffMostMs, Limits.Client.roomBackoffMs * 2 ** (feed.misses - 1))
}
