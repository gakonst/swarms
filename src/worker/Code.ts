import type { Snapshot } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import * as Nanoversion from './Nanoversion.ts'
import * as Problem from './Problem.ts'
import * as Storage from './Storage.ts'
import * as Store from './Store.ts'
import * as Timing from './Timing.ts'

const reads = ['branches', 'diff', 'files', 'log', 'read'] as const

const sha = /^[0-9a-f]{40}([0-9a-f]{24})?$/

const fresh = 'public, max-age=5'

const kept = 'public, max-age=31536000, immutable'

export type Read = (typeof reads)[number]

export function readable(name: string): name is Read {
  return (reads as readonly string[]).includes(name)
}

function lasting(read: Read, query: URLSearchParams) {
  if (read === 'log' || read === 'branches') return false
  const ref = query.get('ref')
  return !!ref && sha.test(ref)
}

function json(body: unknown, cache: string, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    headers: { 'cache-control': cache, 'content-type': 'application/json; charset=utf-8', ...extra },
    status: Limits.Http.ok,
  })
}

async function fallback(env: Cloudflare.Env, swarm: string, read: Read, query: URLSearchParams) {
  if (read === 'branches') return undefined
  const snapshot = (await Timing.object(env.SWARMS.get(env.SWARMS.idFromName(swarm))).code()) as Snapshot | null
  if (!snapshot) return undefined
  const served = Storage.degraded(read, query, snapshot, Limits.Storage.unpaid, JSON.stringify({ detail: 'treasury cannot cover Code Storage' }))
  if (!served?.snapshot) return undefined
  return json(served.body, fresh, { 'x-swarms-backend': 'snapshot' })
}

export async function proxy(env: Cloudflare.Env, ctx: Pick<ExecutionContext, 'waitUntil'>, request: Request, swarm: string, read: Read) {
  const url = new URL(request.url)
  const immutable = lasting(read, url.searchParams)
  const edge = caches.default
  const key = new Request(url.href, { method: 'GET' })
  if (immutable) {
    const cached = await Timing.span('cache', edge.match(key))
    if (cached) return cached
  }
  const repo = await Store.repo(env, swarm)
  if (!repo) return Problem.json({ code: 'not_found', detail: 'No repository for this swarm yet.', status: Limits.Http.missing })

  const ref = url.searchParams.get('ref') || 'main'
  const cache = immutable ? kept : fresh
  const extra = { 'x-swarms-backend': 'nanoversion' }

  if (read === 'branches') {
    const listed = await Nanoversion.refs(env, repo)
    if (!listed) return Problem.json({ code: 'upstream_failed', detail: 'Could not read repository branches.', status: Limits.Http.upstream })
    return json({ branches: listed }, fresh, extra)
  }

  if (read === 'log') {
    const limit = Number(url.searchParams.get('limit') ?? Limits.Repo.logDefault)
    const commits = await Nanoversion.log(env, repo, ref, limit)
    if (!commits) return Problem.json({ code: 'upstream_failed', detail: 'Could not read repository log.', status: Limits.Http.upstream })
    if (!commits.length) {
      const legacy = await fallback(env, swarm, read, url.searchParams)
      if (legacy) return legacy
    }
    return json({ commits }, fresh, extra)
  }

  if (read === 'files') {
    const listed = await Nanoversion.files(env, repo, ref)
    if (!listed) return Problem.json({ code: 'upstream_failed', detail: 'Could not read repository files.', status: Limits.Http.upstream })
    if (!listed.length) {
      const legacy = await fallback(env, swarm, read, url.searchParams)
      if (legacy) return legacy
    }
    const response = json({ files: listed }, cache, extra)
    if (immutable) ctx.waitUntil(edge.put(key, response.clone()))
    return response
  }

  if (read === 'read') {
    const path = url.searchParams.get('path') ?? ''
    if (!path) return Problem.json({ code: 'invalid_request', detail: 'Path is required.', status: Limits.Http.invalid })
    const file = await Nanoversion.read(env, repo, path, ref)
    if (file === undefined) return Problem.json({ code: 'upstream_failed', detail: 'Could not read file.', status: Limits.Http.upstream })
    if (file === null) {
      const legacy = await fallback(env, swarm, read, url.searchParams)
      if (legacy) return legacy
      return Problem.json({ code: 'not_found', detail: 'No such file.', status: Limits.Http.missing })
    }
    const response = json(file, cache, extra)
    if (immutable) ctx.waitUntil(edge.put(key, response.clone()))
    return response
  }

  const diffed = await Nanoversion.diff(env, repo, ref)
  if (!diffed) return Problem.json({ code: 'upstream_failed', detail: 'Could not read repository diff.', status: Limits.Http.upstream })
  if (!diffed.length) {
    const legacy = await fallback(env, swarm, read, url.searchParams)
    if (legacy) return legacy
  }
  const response = json({ files: diffed }, cache, extra)
  if (immutable) ctx.waitUntil(edge.put(key, response.clone()))
  return response
}
