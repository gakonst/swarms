import type { Snapshot } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import * as Site from '../shared/Site.ts'
import * as Timing from './Timing.ts'

export const guards = { binding: true, hash: true, internal: true, repoName: true, utf8: true }

const blake3 = /^[0-9a-f]{64}$/
const anySha = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const validRepo = /^[a-z0-9][a-z0-9_-]{0,62}$/
const decoder = new TextDecoder('utf-8')

export type Ref = { name: string; sha: string }

export type Commit = {
  author: { email: string | null; name: string | null }
  date: string | null
  message: string
  parents: string[]
  sha: string
}

type NvSummary = {
  author: string
  files: number
  id: string
  message: string
  parents: string[]
  time: number
}

type NvDiffFile = {
  kind: string
  newBlob: string | null
  newBytes: number | null
  oldBlob: string | null
  oldBytes: number | null
  path: string
  status: string
}

type NvDiffResponse = {
  changeset: { id: string; parents: string[] }
  files: NvDiffFile[]
  truncated: boolean
}

export function origin(env: Pick<Cloudflare.Env, 'NANOVERSION_URL'>) {
  return (env.NANOVERSION_URL || Site.nanoversion).replace(/\/+$/, '')
}

export function view(env: Pick<Cloudflare.Env, 'NANOVERSION_URL'>, repo: string, tail = '') {
  return origin(env) + '/' + encodeURIComponent(repo) + tail
}

export function isHash(value: string) {
  return guards.hash ? blake3.test(value) : false
}

export function isSha(value: string) {
  return anySha.test(value)
}

export function validName(name: string) {
  return validRepo.test(name)
}

export function repoName(title: string, id: string) {
  const cleanId = id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, Limits.Repo.idChars)
  const room = Math.max(1, Limits.Repo.nameChars - (cleanId ? cleanId.length + 1 : 0))
  const head =
    title
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+/, '')
      .slice(0, Math.min(Limits.Repo.slugChars, room))
      .replace(/-+$/, '') || 'swarm'
  if (!guards.repoName) return head
  return cleanId ? head + '-' + cleanId : head
}

export function call(env: Cloudflare.Env, path: string, init: RequestInit = {}, label = 'api'): Promise<Response> {
  const request = Timing.traced(new Request(origin(env) + path, init))
  const bound = guards.binding && 'NANOVERSION' in env && env.NANOVERSION
  return Timing.span('nv.' + label, bound ? bound.fetch(request) : fetch(request))
}

async function readJson<T>(env: Cloudflare.Env, path: string, label: string): Promise<{ data: T | undefined; status: number }> {
  const response = await call(env, path, {}, label).catch(() => undefined)
  if (!response) return { data: undefined, status: 0 }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return { data: undefined, status: response.status }
  }
  const data = (await response.json().catch(() => undefined)) as T | undefined
  return { data, status: response.status }
}

function encodePath(path: string) {
  return path
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
}

function isBinary(bytes: Uint8Array) {
  if (!guards.utf8) return false
  const limit = Math.min(bytes.byteLength, Limits.Repo.rawProbeBytes)
  for (let i = 0; i < limit; i++) if (bytes[i] === 0) return true
  return false
}

export async function refs(env: Cloudflare.Env, repo: string): Promise<Ref[] | undefined> {
  if (!validRepo.test(repo)) return []
  const read = await readJson<{ refs?: { id: string; name: string }[] }>(env, '/api/r/' + encodeURIComponent(repo) + '/refs', 'refs')
  if (read.status === Limits.Http.missing) return []
  if (!read.data || !Array.isArray(read.data.refs)) return undefined
  return read.data.refs.filter((item) => !guards.internal || !item.name.startsWith('nv/')).map((item) => ({ name: item.name, sha: item.id }))
}

export async function resolve(env: Cloudflare.Env, repo: string, ref: string): Promise<string | null | undefined> {
  if (!validRepo.test(repo)) return null
  if (isHash(ref)) return ref
  const read = await readJson<{ id?: string | null }>(env, '/api/r/' + encodeURIComponent(repo) + '/ref/' + encodeURIComponent(ref), 'ref')
  if (read.status === Limits.Http.missing) return null
  if (!read.data) return undefined
  return typeof read.data.id === 'string' && blake3.test(read.data.id) ? read.data.id : null
}

function adapted(entry: NvSummary): Commit {
  const when = Number.isFinite(entry.time) && entry.time > 0 ? new Date(entry.time).toISOString() : null
  return {
    author: { email: null, name: entry.author },
    date: when,
    message: entry.message,
    parents: entry.parents,
    sha: entry.id,
  }
}

export async function log(env: Cloudflare.Env, repo: string, ref = 'main', limit: number = Limits.Repo.logDefault): Promise<Commit[] | undefined> {
  const id = await resolve(env, repo, ref)
  if (id === undefined) return undefined
  if (id === null) return []
  const bound = Math.max(1, Math.min(Limits.Repo.logMost, Math.trunc(limit) || Limits.Repo.logDefault))
  const read = await readJson<{ entries?: NvSummary[] }>(env, '/api/r/' + encodeURIComponent(repo) + '/log/' + id + '?limit=' + bound, 'log')
  if (read.status === Limits.Http.missing) return []
  if (!read.data || !Array.isArray(read.data.entries)) return undefined
  return read.data.entries.map(adapted)
}

export async function files(env: Cloudflare.Env, repo: string, ref = 'main'): Promise<{ path: string; type: 'blob' }[] | undefined> {
  const id = await resolve(env, repo, ref)
  if (id === undefined) return undefined
  if (id === null) return []
  const change = await readJson<{ root?: string }>(env, '/api/r/' + encodeURIComponent(repo) + '/changeset/' + id, 'changeset')
  if (change.status === Limits.Http.missing) return []
  if (!change.data?.root) return undefined
  const listed = await readJson<{ paths?: string[] }>(
    env,
    '/api/r/' + encodeURIComponent(repo) + '/paths/' + change.data.root + '?limit=' + Limits.Repo.snapshotFiles,
    'paths',
  )
  if (listed.status === Limits.Http.missing) return []
  if (!listed.data || !Array.isArray(listed.data.paths)) return undefined
  return listed.data.paths.filter((path) => !path.endsWith('/')).map((path) => ({ path, type: 'blob' as const }))
}

export async function read(
  env: Cloudflare.Env,
  repo: string,
  path: string,
  ref = 'main',
): Promise<{ binary?: boolean; size: number; text?: string } | null | undefined> {
  const id = await resolve(env, repo, ref)
  if (id === undefined) return undefined
  if (id === null) return null
  const response = await call(env, '/api/r/' + encodeURIComponent(repo) + '/raw/' + id + '/' + encodePath(path), {}, 'raw').catch(() => undefined)
  if (!response) return undefined
  if (response.status === Limits.Http.missing) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > Limits.Repo.readBytesMost || isBinary(bytes)) return { binary: true, size: bytes.byteLength }
  return { size: bytes.byteLength, text: decoder.decode(bytes) }
}

function linesOf(text: string) {
  if (!text) return [] as string[]
  const split = text.split('\n')
  if (split.at(-1) === '') split.pop()
  return split
}

function buildPatch(path: string, before: string | null, after: string | null) {
  const oldLines = before === null ? [] : linesOf(before)
  const newLines = after === null ? [] : linesOf(after)
  let prefix = 0
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++
  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  )
    suffix++
  const removed = oldLines.slice(prefix, oldLines.length - suffix)
  const added = newLines.slice(prefix, newLines.length - suffix)
  const cap = Limits.Repo.diffLinesMost
  const body = [...removed.slice(0, cap).map((line) => '-' + line), ...added.slice(0, cap).map((line) => '+' + line)]
  const header = '@@ -' + (before === null ? 0 : prefix + 1) + ',' + removed.length + ' +' + (after === null ? 0 : prefix + 1) + ',' + added.length + ' @@'
  const patch = ['--- ' + (before === null ? '/dev/null' : 'a/' + path), '+++ ' + (after === null ? '/dev/null' : 'b/' + path), header, ...body].join('\n')
  return { additions: added.length, deletions: removed.length, patch }
}

async function rawText(env: Cloudflare.Env, repo: string, id: string | undefined, path: string, bytes: number | null) {
  if (!id || bytes === null || bytes > Limits.Repo.diffBytesMost) return null
  const response = await call(env, '/api/r/' + encodeURIComponent(repo) + '/raw/' + id + '/' + encodePath(path), {}, 'diffraw').catch(() => undefined)
  if (!response?.ok) {
    await response?.body?.cancel().catch(() => undefined)
    return null
  }
  const raw = new Uint8Array(await response.arrayBuffer())
  if (raw.byteLength > Limits.Repo.diffBytesMost || isBinary(raw)) return null
  return decoder.decode(raw)
}

export async function diff(env: Cloudflare.Env, repo: string, ref = 'main'): Promise<NonNullable<Snapshot['diff']> | undefined> {
  const id = await resolve(env, repo, ref)
  if (id === undefined) return undefined
  if (id === null) return []
  const answer = await readJson<NvDiffResponse>(env, '/api/r/' + encodeURIComponent(repo) + '/diff/' + id, 'diff')
  if (answer.status === Limits.Http.missing) return []
  if (!answer.data || !Array.isArray(answer.data.files)) return undefined
  const parent = answer.data.changeset.parents[0]
  const entries = answer.data.files.slice(0, Limits.Repo.diffFilesMost)
  return Promise.all(
    entries.map(async (file) => {
      const [before, after] = await Promise.all([
        file.oldBlob ? rawText(env, repo, parent, file.path, file.oldBytes) : Promise.resolve(null),
        file.newBlob ? rawText(env, repo, id, file.path, file.newBytes) : Promise.resolve(null),
      ])
      if (before === null && after === null) return { additions: 0, deletions: 0, oldPath: null, patch: '', path: file.path, state: file.status }
      const computed = buildPatch(file.path, before, after)
      return {
        additions: computed.additions,
        deletions: computed.deletions,
        oldPath: null,
        patch: computed.patch,
        path: file.path,
        state: file.status,
      }
    }),
  )
}
