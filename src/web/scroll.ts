import * as Limits from '../shared/Limits.ts'

export type IntentKind = 'following' | 'gliding' | 'reading'

export type Metrics = {
  client: number
  height: number
  top: number
}

export function clampTop(at: Metrics): number {
  const max = Math.max(0, at.height - at.client)
  return Math.max(0, Math.min(at.top, max))
}

export function distanceToEnd(at: Metrics): number {
  const max = Math.max(0, at.height - at.client)
  return Math.max(0, max - clampTop(at))
}

export function nextIntent(kind: IntentKind, before: Metrics, now: Metrics, cause: 'scroll' | 'resize'): 'following' | 'reading' | null {
  if (kind === 'gliding') return null
  if (cause === 'resize') return kind === 'following' ? 'following' : null
  const prevTop = clampTop(before)
  const curTop = clampTop(now)
  const maxBefore = Math.max(0, before.height - before.client)
  const maxNow = Math.max(0, now.height - now.client)
  const clamped = maxNow < maxBefore && distanceToEnd(now) <= Limits.WebScroll.followPx
  if (kind === 'following') {
    if (curTop < prevTop && !clamped) return 'reading'
    return clamped ? 'following' : null
  }
  if (curTop > prevTop && distanceToEnd(now) <= Limits.WebScroll.followPx) return 'following'
  return null
}

export function wheelsUp(deltaX: number, deltaY: number, ctrlKey: boolean): boolean {
  if (ctrlKey) return false
  if (deltaY >= 0) return false
  return Math.abs(deltaY) >= Math.abs(deltaX)
}

export function currentPrompt(tops: readonly (number | undefined)[], bottom: number): number {
  if (tops.length === 0) return -1
  const cutoff = bottom - Limits.WebScroll.railPeekPx
  let found = 0
  for (let i = 0; i < tops.length; i++) {
    const top = tops[i]
    if (top !== undefined && top <= cutoff) found = i
  }
  return found
}

export function newLabel(count: number): string {
  const n = Math.max(0, Math.floor(count))
  if (n > Limits.WebScroll.maxNewBadge) return `${Limits.WebScroll.maxNewBadge}+ new`
  return `${n} new`
}

export function excerpt(text: string, limit: number): string {
  if (limit <= 0) return ''
  const clean = text
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s{0,2}[#>*+-]+\s+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (clean.length <= limit) return clean
  if (limit === 1) return '…'
  return clean.slice(0, limit - 1).trimEnd() + '…'
}
