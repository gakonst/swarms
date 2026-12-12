import { waitUntil } from 'cloudflare:workers'
import { within } from './Clock.ts'
import { Held, limits } from './Held.ts'
import * as Timing from './Timing.ts'
import * as Limits from '../shared/Limits.ts'

const memory = new Held<unknown>(limits.edge)

const refreshing = new Held<symbol>(limits.refreshes)

export type Cached<E> = { entry: E; kind: 'fresh' | 'stale' } | { kind: 'expired' }

export function classify<E extends { at: number }>(entry: E | undefined, now: number, freshMs: number, staleMs: number): Cached<E> {
  if (!entry || !Number.isFinite(entry.at) || now - entry.at >= staleMs) return { kind: 'expired' }
  return { entry, kind: now - entry.at < freshMs ? 'fresh' : 'stale' }
}

export async function cached<T>(
  env: Cloudflare.Env,
  key: string,
  seconds: number,
  read: (previous?: T) => Promise<T>,
  stale: number = seconds * Limits.Edge.staleFactor,
  patience = 0,
): Promise<T> {
  const freshMs = seconds * 1000
  const staleMs = stale * 1000
  const now = Date.now()
  const near = classify(memory.entry(key, now), now, freshMs, staleMs)
  if (near.kind === 'fresh' || (near.kind === 'stale' && refreshing.has(key, now))) return near.entry.value as T
  const consult = async () => {
    const colo = await within(shared(new Request(new URL(`/__cache/${key}`, env.SWARMS_URL))), Limits.Operations.shownPatience)
    const local = memory.entry(key)
    if (colo && (!local || colo.at > local.at) && classify(colo, Date.now(), freshMs, staleMs).kind !== 'expired') memory.set(key, colo.value, colo.at)
  }
  if (near.kind === 'expired') await consult()
  const kept = classify(memory.entry(key), Date.now(), freshMs, staleMs)
  const refresh = async () => {
    if (near.kind === 'stale' && seconds > 0) await consult()
    const before = memory.entry(key)
    const found = classify(before, Date.now(), freshMs, staleMs)
    if (found.kind === 'fresh') return found.entry.value as T
    const value = await read(found.kind === 'stale' ? (found.entry.value as T) : undefined)
    const current = memory.entry(key)
    if (!current || current === before) {
      if (value !== undefined) put(env, key, value, stale)
    } else if (kept.kind === 'stale') return current.value as T
    return value
  }
  if (kept.kind === 'expired') return refresh()
  if (kept.kind === 'fresh' || refreshing.has(key)) return kept.entry.value as T
  const token = refreshing.set(key, Symbol())
  const task = refresh().finally(() => {
    if (refreshing.get(key) === token) refreshing.delete(key)
  })
  const raced =
    patience > 0 && !(near.kind === 'stale' && seconds > 0)
      ? await within(
          task.then((value) => ({ value })),
          patience,
        )
      : undefined
  if (raced) return raced.value
  const fallback = memory.entry(key) ?? kept.entry
  if (Date.now() - fallback.at >= staleMs) return task
  waitUntil(task.catch(() => undefined))
  return fallback.value as T
}

export function put<T>(env: Cloudflare.Env, key: string, value: T, stale: number) {
  const at = Date.now()
  memory.set(key, value, at)
  waitUntil(
    caches.default
      .put(
        new Request(new URL(`/__cache/${key}`, env.SWARMS_URL)),
        Response.json(value, { headers: { 'cache-control': `public, max-age=${stale}`, 'x-cached-at': String(at) } }),
      )
      .catch(() => undefined),
  )
}

export function tag(kind: string, request: Request, version: string, salt = '') {
  const url = new URL(request.url)
  let hash: number = Limits.Edge.fnvOffset
  for (const char of `${url.pathname}${url.search}|${salt}`) hash = Math.imul(hash ^ char.charCodeAt(0), Limits.Edge.fnvPrime)
  return `W/"${kind}${(hash >>> 0).toString(Limits.Edge.tagRadix)}.${version}"`
}

export function asked(request: Request, kind: string) {
  return (request.headers.get('if-none-match') ?? '').includes(`W/"${kind}`)
}

export function matches(request: Request, tag: string) {
  return (request.headers.get('if-none-match') ?? '').split(',').some((given) => given.trim() === tag)
}

export function unchanged(tag: string) {
  return new Response(null, { headers: { 'cache-control': 'no-cache', etag: tag }, status: Limits.Http.notModified })
}

export function tagged(response: Response, tag: string | undefined) {
  if (!tag || response.status !== Limits.Http.ok) return response
  response.headers.set('etag', tag)
  response.headers.set('cache-control', 'no-cache')
  return response
}

export function minute() {
  return String(Math.floor(Date.now() / Limits.Clock.minuteMs))
}

async function shared(request: Request) {
  const hit = await Timing.span(
    'cache',
    caches.default.match(request).catch(() => undefined),
  )
  if (!hit) return undefined
  return { at: Number(hit.headers.get('x-cached-at') ?? 0), value: await hit.json() }
}

const drawn = new Held<Drawn>(limits.pages)

const drawing = new Held<true>(limits.draws)

const pageFresh = Limits.Edge.pageFresh

const pageStale = limits.pages.ms

type Drawn = { at: number; body: ArrayBuffer; headers: [string, string][] }

export type Draw = (request: Request) => Promise<{ response: Response; whole: Promise<boolean> }>

export function anonymous(request: Request) {
  if (request.headers.has('authorization') || request.headers.has('x-d1-bookmark')) return false
  if (/(?:^|;\s*)(swarms_face|swarms_d1)=/.test(request.headers.get('cookie') ?? '')) return false
  const url = new URL(request.url)
  return !url.searchParams.has('fixture') && !url.searchParams.has('scene')
}

export async function page(request: Request, variant: string, draw: Draw): Promise<Response> {
  if ((request.method !== 'GET' && request.method !== 'HEAD') || !anonymous(request)) return (await draw(request)).response
  const url = new URL(request.url)
  const search = new URLSearchParams(url.search)
  search.set('__variant', variant)
  search.sort()
  const key = new Request(new URL(`/__page${url.pathname}?${search}`, url.origin))
  const hit = drawn.get(key.url) ?? (await within(recall(key), Limits.Operations.shownPatience))
  const now = Date.now()
  const kept = classify(drawn.get(key.url, now) ?? hit, now, pageFresh, pageStale)
  if (kept.kind !== 'expired') {
    if (!drawn.has(key.url, now)) drawn.set(key.url, kept.entry, kept.entry.at)
    if (kept.kind === 'stale' && !drawing.has(key.url, now)) {
      const again = new Request(request.url, { headers: request.headers })
      const task = draw(again)
        .then(({ response, whole }) => keepPage(key, response, whole))
        .catch(() => undefined)
        .finally(() => drawing.delete(key.url))
      drawing.set(key.url, true, now)
      waitUntil(task)
    }
    return served(kept.entry, kept.kind === 'fresh' ? 'hit' : 'stale')
  }
  const { response, whole } = await draw(request)
  if (response.status !== Limits.Http.ok || !response.body) return response
  const [mine, theirs] = response.body.tee()
  waitUntil(keepPage(key, new Response(theirs, response), whole).catch(() => undefined))
  const fresh = new Response(mine, response)
  fresh.headers.set('x-page-cache', 'miss')
  return fresh
}

function served(kept: Drawn, state: string) {
  const headers = new Headers(kept.headers)
  headers.set('x-page-cache', state)
  return new Response(kept.body, { headers, status: Limits.Http.ok })
}

async function keepPage(key: Request, response: Response, whole: Promise<boolean>) {
  const body = await response.arrayBuffer()
  if (response.status !== Limits.Http.ok || !(await whole)) return
  const at = Date.now()
  const headers = [...response.headers].filter(([name]) => name !== 'set-cookie' && name !== 'x-page-cache')
  drawn.set(key.url, { at, body, headers }, at)
  const copy = new Headers(headers)
  copy.set('cache-control', `public, max-age=${pageStale / 1000}`)
  copy.set('x-drawn-at', String(at))
  await caches.default.put(key, new Response(body, { headers: copy })).catch(() => undefined)
}

async function recall(key: Request): Promise<Drawn | undefined> {
  const hit = await Timing.span(
    'cache',
    caches.default.match(key).catch(() => undefined),
  )
  if (!hit) return undefined
  const at = Number(hit.headers.get('x-drawn-at') ?? 0)
  const headers = [...hit.headers].filter(
    ([name]) => !['age', 'cache-control', 'cf-cache-status', 'content-encoding', 'content-length', 'expires', 'x-drawn-at'].includes(name),
  )
  return { at, body: await hit.arrayBuffer(), headers: [...headers, ['cache-control', 'private, no-cache']] }
}
