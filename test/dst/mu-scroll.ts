import type * as LimitsModule from '../../src/shared/Limits.ts'
import type * as ScrollModule from '../../src/web/scroll.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = { rounds: 400, itemsMost: 24 }

const named = {
  wheelReading: 'scrolling up while following switches intent to reading unless clamped at bottom',
  nearEnd: 'reading just above the end survives a composer resize and incoming messages',
  bottomFollow: 'scrolling down within followPx of bottom while reading resumes following',
  railCurrent: 'currentPrompt picks the last item whose top is at or above bottom minus railPeekPx',
  invariants: 'clampTop, distanceToEnd, wheelsUp, newLabel and excerpt uphold all boundary invariants',
}

async function intent(seed: string): Promise<Outcome> {
  const random = rng('scroll', 'intent', seed)
  const { fail, violations } = recorder()
  const Scroll = await load<typeof ScrollModule>('src/web/scroll.ts')
  const Limits = await load<typeof LimitsModule>('src/shared/Limits.ts')
  applied()
  let steps = 0

  for (let round = 0; round < limits.rounds; round++) {
    steps++
    const client = random.int(300, 1200)
    const extra = random.int(200, 4000)
    const height = client + extra
    const maxTop = height - client

    const rawTop = random.int(-50, maxTop + 100)
    const m = { client, height, top: rawTop }
    const clamped = Scroll.clampTop(m)
    if (clamped < 0 || clamped > maxTop) fail(named.invariants, 'clampTop out of bounds: ' + clamped)
    const dist = Scroll.distanceToEnd(m)
    if (dist < 0 || dist > maxTop) fail(named.invariants, 'distanceToEnd out of bounds: ' + dist)
    if (rawTop >= maxTop && dist !== 0) fail(named.invariants, 'expected 0 distance at end, got ' + dist)

    const atEnd = { client, height, top: maxTop }
    const upDelta = random.int(1, Math.min(200, maxTop))
    const scrolledUp = { client, height, top: maxTop - upDelta }
    if (Scroll.nextIntent('following', atEnd, scrolledUp, 'scroll') !== 'reading') {
      fail(named.wheelReading, 'scrolling up from bottom while following did not switch to reading')
    }
    if (Scroll.nextIntent('gliding', atEnd, scrolledUp, 'scroll') !== null) {
      fail(named.invariants, 'gliding intent must return null')
    }
    if (Scroll.nextIntent('following', atEnd, scrolledUp, 'resize') === 'reading') {
      fail(named.invariants, 'resize while following must not switch to reading')
    }

    const near = { ...atEnd, top: maxTop - random.int(1, Limits.WebScroll.followPx) }
    const writing = { ...near, client: client - Limits.Web.composeMostPx }
    const incoming = { ...writing, height: height + extra }
    const reading = Scroll.nextIntent('following', atEnd, near, 'scroll')
    if (
      reading !== 'reading' ||
      Scroll.nextIntent(reading, near, writing, 'resize') === 'following' ||
      Scroll.nextIntent(reading, writing, incoming, 'scroll') === 'following'
    ) {
      fail(named.nearEnd, 'the reader was pulled back to the end')
    }

    const shrunkHeight = Math.max(client, height - random.int(10, Math.min(200, extra)))
    const clampedEnd = { client, height: shrunkHeight, top: shrunkHeight - client }
    if (Scroll.nextIntent('following', atEnd, clampedEnd, 'scroll') === 'reading') {
      fail(named.invariants, 'shrink clamp at end must keep following')
    }

    const readStart = { client, height, top: Math.max(0, maxTop - Limits.WebScroll.followPx - random.int(20, 200)) }
    const nearOffset = random.int(0, Limits.WebScroll.followPx)
    const nearEnd = { client, height, top: maxTop - nearOffset }
    if (Scroll.nextIntent('reading', readStart, nearEnd, 'scroll') !== 'following') {
      fail(named.bottomFollow, 'scrolling down within followPx while reading did not resume following')
    }

    const farOffset = Limits.WebScroll.followPx + random.int(1, 150)
    if (maxTop > farOffset && readStart.top < maxTop - farOffset) {
      const stillFar = { client, height, top: maxTop - farOffset }
      if (Scroll.nextIntent('reading', readStart, stillFar, 'scroll') !== null) {
        fail(named.invariants, 'scrolling down outside followPx prematurely resumed following')
      }
    }

    const dy = random.int(-100, 100)
    const dx = random.int(-100, 100)
    const ctrl = random.chance(0.25)
    const up = Scroll.wheelsUp(dx, dy, ctrl)
    const expectedUp = !ctrl && dy < 0 && Math.abs(dy) >= Math.abs(dx)
    if (up !== expectedUp) fail(named.invariants, 'wheelsUp mismatch')

    const count = random.int(0, limits.itemsMost)
    const tops: (number | undefined)[] = []
    let cursor = random.int(-100, 200)
    for (let i = 0; i < count; i++) {
      cursor += random.int(40, 180)
      tops.push(random.chance(0.1) ? undefined : cursor)
    }
    const bottom = random.int(0, cursor + 200)
    const got = Scroll.currentPrompt(tops, bottom)
    let expected = count === 0 ? -1 : 0
    for (let i = 0; i < tops.length; i++) {
      const t = tops[i]
      if (t !== undefined && t <= bottom - Limits.WebScroll.railPeekPx) expected = i
    }
    if (got !== expected) fail(named.railCurrent, 'currentPrompt got ' + got + ', expected ' + expected)

    const n = random.int(0, Limits.WebScroll.maxNewBadge + 50)
    const lbl = Scroll.newLabel(n)
    if (n > Limits.WebScroll.maxNewBadge && lbl !== Limits.WebScroll.maxNewBadge + '+ new') {
      fail(named.invariants, 'newLabel cap mismatch: ' + lbl)
    }
    if (n <= Limits.WebScroll.maxNewBadge && lbl !== n + ' new') {
      fail(named.invariants, 'newLabel exact mismatch: ' + lbl)
    }

    const ex = Scroll.excerpt('```ts\nconst x = 1\n```\n**Hello** [world](https://example.com) ' + 'a'.repeat(120), Limits.WebScroll.excerptChars)
    if (ex.length > Limits.WebScroll.excerptChars || !ex.endsWith('…') || ex.includes('```')) {
      fail(named.invariants, 'excerpt invariant failed: ' + ex)
    }
  }

  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { scroll_intent: intent }

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant(
      'scroll.wheel.reading',
      'src/web/scroll.ts',
      "if (curTop < prevTop && !clamped) return 'reading'",
      "if (false && curTop < prevTop && !clamped) return 'reading'",
    ),
    invariant: named.wheelReading,
    name: 'scroll.wheel.reading',
    scenario: 'scroll_intent',
    seeds,
  },
  {
    flip: mutant(
      'scroll.near.end',
      'src/web/scroll.ts',
      "if (cause === 'resize') return kind === 'following' ? 'following' : null",
      "if (cause === 'resize') return 'following'",
    ),
    invariant: named.nearEnd,
    name: 'scroll.near.end',
    scenario: 'scroll_intent',
    seeds,
  },
  {
    flip: mutant(
      'scroll.bottom.follow',
      'src/web/scroll.ts',
      "if (curTop > prevTop && distanceToEnd(now) <= Limits.WebScroll.followPx) return 'following'",
      "if (false && curTop > prevTop && distanceToEnd(now) <= Limits.WebScroll.followPx) return 'following'",
    ),
    invariant: named.bottomFollow,
    name: 'scroll.bottom.follow',
    scenario: 'scroll_intent',
    seeds,
  },
  {
    flip: mutant(
      'scroll.rail.current',
      'src/web/scroll.ts',
      'const cutoff = bottom - Limits.WebScroll.railPeekPx',
      'const cutoff = bottom + Limits.WebScroll.railPeekPx',
    ),
    invariant: named.railCurrent,
    name: 'scroll.rail.current',
    scenario: 'scroll_intent',
    seeds,
  },
]
