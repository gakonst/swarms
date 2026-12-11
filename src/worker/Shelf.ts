import * as Limits from '../shared/Limits.ts'
import * as Nanoversion from './Nanoversion.ts'
import type { Result } from './Wallet.ts'

export type Commit = { date?: string | null; message: string; parents?: string[]; sha: string }

export const guards = { safeDecode: true }

export type ToolDef = { description: string; inputSchema: Record<string, unknown>; name: string }

export async function values(
  env: Cloudflare.Env,
  swarm: string,
  cursor: string | null,
): Promise<Result<{ cursor: string | null; entries: { key: string; public: boolean }[] }>> {
  const after = cursor ?? ''
  const rows = await env.DB.prepare('SELECT key FROM swarm_kv WHERE swarm = ? AND key > ? ORDER BY key ASC LIMIT ?')
    .bind(swarm, after, Limits.Shelf.pageSize + 1)
    .all<{ key: string }>()
  const list = rows.results ?? []
  const more = list.length > Limits.Shelf.pageSize
  const page = more ? list.slice(0, Limits.Shelf.pageSize) : list
  return { ok: true, value: { cursor: more ? (page.at(-1)?.key ?? null) : null, entries: page.map((row) => ({ key: row.key, public: true })) } }
}

export async function objects(
  env: Cloudflare.Env,
  swarm: string,
  cursor: string | null,
): Promise<Result<{ cursor: string | null; objects: { key: string; public: boolean }[] }>> {
  const after = cursor ?? ''
  const rows = await env.DB.prepare('SELECT key FROM swarm_objects WHERE swarm = ? AND key > ? ORDER BY key ASC LIMIT ?')
    .bind(swarm, after, Limits.Shelf.pageSize + 1)
    .all<{ key: string }>()
  const list = rows.results ?? []
  const more = list.length > Limits.Shelf.pageSize
  const page = more ? list.slice(0, Limits.Shelf.pageSize) : list
  return {
    ok: true,
    value: {
      cursor: more ? (page.at(-1)?.key ?? null) : null,
      objects: page.map((row) => ({ key: row.key, public: true })),
    },
  }
}

export async function repos(env: Cloudflare.Env, swarm: string): Promise<Result<{ repos: { name: string; public: boolean }[] }>> {
  const rows = await env.DB.prepare('SELECT name FROM swarm_repos WHERE swarm = ? ORDER BY updated_at DESC').bind(swarm).all<{ name: string }>()
  return { ok: true, value: { repos: (rows.results ?? []).map((row) => ({ name: row.name, public: true })) } }
}

export async function reveal(env: Cloudflare.Env, swarm: string, kind: 'bucket' | 'git' | 'kv', name: string): Promise<Result<unknown>> {
  if (kind === 'kv') {
    const row = await env.DB.prepare('SELECT key FROM swarm_kv WHERE swarm = ? AND key = ?').bind(swarm, name).first<{ key: string }>()
    return row ? { ok: true, value: { key: row.key } } : { detail: 'Key not found.', ok: false, status: Limits.Http.missing }
  }
  if (kind === 'bucket') {
    const row = await env.DB.prepare('SELECT key FROM swarm_objects WHERE swarm = ? AND key = ?').bind(swarm, name).first<{ key: string }>()
    return row ? { ok: true, value: { key: row.key } } : { detail: 'Object not found.', ok: false, status: Limits.Http.missing }
  }
  const row = await env.DB.prepare('SELECT name FROM swarm_repos WHERE swarm = ? AND name = ?').bind(swarm, name).first<{ name: string }>()
  return row ? { ok: true, value: { name: row.name } } : { detail: 'Repository not found.', ok: false, status: Limits.Http.missing }
}

export async function getKv(env: Cloudflare.Env, swarm: string, key: string) {
  const row = await env.DB.prepare('SELECT value, updated_at FROM swarm_kv WHERE swarm = ? AND key = ?')
    .bind(swarm, key)
    .first<{ updated_at: number; value: string }>()
  return row ?? null
}

export async function setKv(env: Cloudflare.Env, swarm: string, key: string, value: string) {
  await env.DB.prepare('INSERT OR REPLACE INTO swarm_kv (swarm, key, value, updated_at) VALUES (?, ?, ?, ?)').bind(swarm, key, value, Date.now()).run()
}

export async function deleteKv(env: Cloudflare.Env, swarm: string, key: string) {
  await env.DB.prepare('DELETE FROM swarm_kv WHERE swarm = ? AND key = ?').bind(swarm, key).run()
}

export async function getObject(env: Cloudflare.Env, swarm: string, key: string) {
  const row = await env.DB.prepare('SELECT content_type, body, size, updated_at FROM swarm_objects WHERE swarm = ? AND key = ?')
    .bind(swarm, key)
    .first<{ body: string; content_type: string; size: number; updated_at: number }>()
  return row ?? null
}

export async function putObject(env: Cloudflare.Env, swarm: string, key: string, body: string, contentType = 'text/plain; charset=utf-8') {
  const size = new TextEncoder().encode(body).byteLength
  if (size > Limits.Shelf.maxObjectBytes) throw new Error('Object exceeds maximum size.')
  await env.DB.prepare('INSERT OR REPLACE INTO swarm_objects (swarm, key, content_type, body, size, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(swarm, key, contentType, body, size, Date.now())
    .run()
  return { key, size }
}

export async function deleteObject(env: Cloudflare.Env, swarm: string, key: string) {
  await env.DB.prepare('DELETE FROM swarm_objects WHERE swarm = ? AND key = ?').bind(swarm, key).run()
}

async function shaHex(input: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(Limits.Wallet.hexRadix).padStart(2, '0')).join('')
}

export async function createRepo(env: Cloudflare.Env, swarm: string, name: string) {
  const now = Date.now()
  await env.DB.prepare("INSERT OR IGNORE INTO swarm_repos (swarm, name, default_branch, head, updated_at) VALUES (?, ?, 'main', NULL, ?)")
    .bind(swarm, name, now)
    .run()
  return { default_branch: 'main', name }
}

export async function commitRepo(env: Cloudflare.Env, swarm: string, repo: string, message: string, files: Record<string, string | null>) {
  await createRepo(env, swarm, repo)
  const existing = await env.DB.prepare('SELECT head FROM swarm_repos WHERE swarm = ? AND name = ?').bind(swarm, repo).first<{ head: string | null }>()
  const parent = existing?.head ?? null
  let tree: Record<string, string> = {}
  if (parent) {
    const prev = await env.DB.prepare('SELECT files FROM swarm_commits WHERE swarm = ? AND repo = ? AND sha = ?')
      .bind(swarm, repo, parent)
      .first<{ files: string }>()
    if (prev?.files) tree = JSON.parse(prev.files) as Record<string, string>
  }
  for (const [path, content] of Object.entries(files)) {
    const clean = path.replace(/^\/+/, '')
    if (content === null) delete tree[clean]
    else tree[clean] = content
  }
  const now = Date.now()
  const parents = parent ? [parent] : []
  const sha = await shaHex(JSON.stringify({ message, now, parents, repo, swarm, tree }))
  await env.DB.batch([
    env.DB.prepare('INSERT INTO swarm_commits (swarm, repo, sha, message, parents, files, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
      swarm,
      repo,
      sha,
      message,
      JSON.stringify(parents),
      JSON.stringify(tree),
      now,
    ),
    env.DB.prepare('UPDATE swarm_repos SET head = ?, updated_at = ? WHERE swarm = ? AND name = ?').bind(sha, now, swarm, repo),
  ])
  return { message, parents, sha }
}

export async function code<value>(env: Cloudflare.Env, swarm: string, path: string): Promise<Result<value>> {
  const [rawPath, query] = path.split('?')
  const params = new URLSearchParams(query ?? '')
  const segments = (rawPath ?? '').replace(/^\/+/, '').split('/')
  let repo = ''
  if (guards.safeDecode) {
    try {
      repo = decodeURIComponent(segments[0] ?? '')
    } catch {
      return { detail: 'Malformed repository name.', ok: false, status: Limits.Http.invalid }
    }
  } else {
    repo = decodeURIComponent(segments[0] ?? '')
  }
  const action = segments[1] ?? ''
  if (!repo) return { detail: 'Missing repository name.', ok: false, status: Limits.Http.invalid }
  const meta = await env.DB.prepare('SELECT name, default_branch, head FROM swarm_repos WHERE swarm = ? AND name = ?')
    .bind(swarm, repo)
    .first<{ default_branch: string; head: string | null; name: string }>()
  if (!meta) return { detail: 'Repository not found.', ok: false, status: Limits.Http.missing }
  const ref = params.get('ref') ?? meta.head
  if (action === 'branches' || action === 'refs') {
    const branches = meta.head ? [{ head: meta.head, name: meta.default_branch }] : []
    return { ok: true, value: { branches, defaultBranch: meta.default_branch } as value }
  }
  if (action === 'log' || action === 'commits') {
    const rows = await env.DB.prepare(
      'SELECT sha, message, parents, created_at FROM swarm_commits WHERE swarm = ? AND repo = ? ORDER BY created_at DESC LIMIT ?',
    )
      .bind(swarm, repo, Limits.Shelf.commitLimit)
      .all<{ created_at: number; message: string; parents: string; sha: string }>()
    const commits: Commit[] = (rows.results ?? []).map((row) => ({
      date: new Date(row.created_at).toISOString(),
      message: row.message,
      parents: JSON.parse(row.parents) as string[],
      sha: row.sha,
    }))
    return { ok: true, value: { commits } as value }
  }
  if (!ref) return { ok: true, value: { entries: [], files: [], sha: null } as value }
  const commit = await env.DB.prepare('SELECT sha, message, parents, files, created_at FROM swarm_commits WHERE swarm = ? AND repo = ? AND sha = ?')
    .bind(swarm, repo, ref)
    .first<{ created_at: number; files: string; message: string; parents: string; sha: string }>()
  if (!commit) return { detail: 'Commit not found.', ok: false, status: Limits.Http.missing }
  const tree = JSON.parse(commit.files) as Record<string, string>
  if (action === 'tree' || action === 'files') {
    const entries = Object.entries(tree)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, content]) => ({ name, path: name, size: content.length, type: 'blob' }))
    return { ok: true, value: { entries, files: entries, sha: commit.sha } as value }
  }
  if (action === 'blob' || action === 'file') {
    const filePath = decodeURIComponent(params.get('path') ?? segments.slice(2).join('/')).replace(/^\/+/, '')
    if (!(filePath in tree)) return { detail: 'File not found.', ok: false, status: Limits.Http.missing }
    const content = tree[filePath] ?? ''
    return { ok: true, value: { content, path: filePath, sha: commit.sha, size: content.length } as value }
  }
  if (action === 'commit') {
    return {
      ok: true,
      value: {
        commit: { date: new Date(commit.created_at).toISOString(), message: commit.message, parents: JSON.parse(commit.parents), sha: commit.sha },
        files: Object.keys(tree).map((name) => ({ path: name, status: 'modified' })),
      } as value,
    }
  }
  return { ok: true, value: { defaultBranch: meta.default_branch, head: meta.head, name: meta.name } as value }
}

export const toolDefinitions: ToolDef[] = [
  {
    description: 'Read a key from this swarm KV store.',
    inputSchema: { properties: { key: { type: 'string' } }, required: ['key'], type: 'object' },
    name: 'kv_get',
  },
  {
    description: 'Store a string value in this swarm KV store.',
    inputSchema: { properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key', 'value'], type: 'object' },
    name: 'kv_set',
  },
  {
    description: 'List keys in this swarm KV store.',
    inputSchema: { properties: { cursor: { type: 'string' } }, type: 'object' },
    name: 'kv_list',
  },
  {
    description: 'Delete a key from this swarm KV store.',
    inputSchema: { properties: { key: { type: 'string' } }, required: ['key'], type: 'object' },
    name: 'kv_delete',
  },
  {
    description: 'Store an artifact in this swarm bucket.',
    inputSchema: {
      properties: { body: { type: 'string' }, content_type: { type: 'string' }, key: { type: 'string' } },
      required: ['key', 'body'],
      type: 'object',
    },
    name: 'bucket_put',
  },
  {
    description: 'Read an artifact from this swarm bucket.',
    inputSchema: { properties: { key: { type: 'string' } }, required: ['key'], type: 'object' },
    name: 'bucket_get',
  },
  {
    description: 'List artifacts in this swarm bucket.',
    inputSchema: { properties: { cursor: { type: 'string' } }, type: 'object' },
    name: 'bucket_list',
  },
  {
    description: 'Delete an artifact from this swarm bucket.',
    inputSchema: { properties: { key: { type: 'string' } }, required: ['key'], type: 'object' },
    name: 'bucket_delete',
  },
  {
    description: 'Create a git repository for this swarm.',
    inputSchema: { properties: { name: { type: 'string' } }, required: ['name'], type: 'object' },
    name: 'git_create',
  },
  {
    description: 'Commit files to a swarm git repository (set a file value to null to delete it).',
    inputSchema: {
      properties: {
        files: { additionalProperties: { type: ['string', 'null'] }, type: 'object' },
        message: { type: 'string' },
        repo: { type: 'string' },
      },
      required: ['repo', 'message', 'files'],
      type: 'object',
    },
    name: 'git_commit',
  },
  {
    description: 'Read a file from a swarm git repository.',
    inputSchema: { properties: { path: { type: 'string' }, ref: { type: 'string' }, repo: { type: 'string' } }, required: ['repo', 'path'], type: 'object' },
    name: 'git_read',
  },
  {
    description: 'List commits in a swarm git repository.',
    inputSchema: { properties: { repo: { type: 'string' } }, required: ['repo'], type: 'object' },
    name: 'git_log',
  },
  {
    description: 'List branch refs in a public nanoversion repository.',
    inputSchema: { properties: { repo: { type: 'string' } }, required: ['repo'], type: 'object' },
    name: 'nanoversion_refs',
  },
  {
    description: 'Read commit log of a branch ref in a public nanoversion repository.',
    inputSchema: { properties: { limit: { type: 'number' }, ref: { type: 'string' }, repo: { type: 'string' } }, required: ['repo'], type: 'object' },
    name: 'nanoversion_log',
  },
  {
    description: 'Read a file or list files in a public nanoversion repository.',
    inputSchema: { properties: { path: { type: 'string' }, ref: { type: 'string' }, repo: { type: 'string' } }, required: ['repo'], type: 'object' },
    name: 'nanoversion_read',
  },
  {
    description: 'Commit files directly to a branch ref in a public nanoversion repository (no sandbox or network needed).',
    inputSchema: {
      properties: {
        author: { type: 'string' },
        base: { type: 'string' },
        files: {
          items: {
            properties: {
              base64: { type: 'string' },
              delete: { type: 'boolean' },
              kind: { type: 'string' },
              path: { type: 'string' },
              text: { type: 'string' },
            },
            required: ['path'],
            type: 'object',
          },
          type: 'array',
        },
        message: { type: 'string' },
        ref: { type: 'string' },
        repo: { type: 'string' },
      },
      required: ['repo', 'ref', 'message', 'files'],
      type: 'object',
    },
    name: 'nanoversion_write',
  },
  {
    description: 'Merge two branch refs in a public nanoversion repository.',
    inputSchema: {
      properties: {
        author: { type: 'string' },
        land: { type: 'string' },
        message: { type: 'string' },
        ours: { type: 'string' },
        repo: { type: 'string' },
        theirs: { type: 'string' },
      },
      required: ['repo', 'ours', 'theirs', 'message'],
      type: 'object',
    },
    name: 'nanoversion_merge',
  },
]

export async function runTool(env: Cloudflare.Env, swarm: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === 'kv_get') return (await getKv(env, swarm, String(args['key'] ?? ''))) ?? { found: false }
  if (name === 'kv_set') {
    await setKv(env, swarm, String(args['key'] ?? ''), String(args['value'] ?? ''))
    return { ok: true }
  }
  if (name === 'kv_list') return await values(env, swarm, typeof args['cursor'] === 'string' ? args['cursor'] : null)
  if (name === 'kv_delete') {
    await deleteKv(env, swarm, String(args['key'] ?? ''))
    return { ok: true }
  }
  if (name === 'bucket_put') {
    return await putObject(
      env,
      swarm,
      String(args['key'] ?? ''),
      String(args['body'] ?? ''),
      typeof args['content_type'] === 'string' ? args['content_type'] : undefined,
    )
  }
  if (name === 'bucket_get') return (await getObject(env, swarm, String(args['key'] ?? ''))) ?? { found: false }
  if (name === 'bucket_list') return await objects(env, swarm, typeof args['cursor'] === 'string' ? args['cursor'] : null)
  if (name === 'bucket_delete') {
    await deleteObject(env, swarm, String(args['key'] ?? ''))
    return { ok: true }
  }
  if (name === 'git_create') return await createRepo(env, swarm, String(args['name'] ?? 'repo'))
  if (name === 'git_commit') {
    return await commitRepo(
      env,
      swarm,
      String(args['repo'] ?? 'repo'),
      String(args['message'] ?? 'update'),
      (args['files'] as Record<string, string | null>) ?? {},
    )
  }
  if (name === 'git_read') {
    const repo = encodeURIComponent(String(args['repo'] ?? 'repo'))
    const file = encodeURIComponent(String(args['path'] ?? ''))
    const ref = typeof args['ref'] === 'string' ? '&ref=' + encodeURIComponent(args['ref']) : ''
    return await code(env, swarm, repo + '/blob?path=' + file + ref)
  }
  if (name === 'git_log') return await code(env, swarm, encodeURIComponent(String(args['repo'] ?? 'repo')) + '/log')
  if (name === 'nanoversion_refs') {
    const repo = String(args['repo'] ?? '').trim()
    if (!Nanoversion.validName(repo)) return { detail: 'Invalid repository name.', ok: false, status: Limits.Http.invalid }
    const refs = await Nanoversion.refs(env, repo)
    return refs ? { ok: true, refs } : { detail: 'Could not read nanoversion refs.', ok: false, status: Limits.Http.upstream }
  }
  if (name === 'nanoversion_log') {
    const repo = String(args['repo'] ?? '').trim()
    if (!Nanoversion.validName(repo)) return { detail: 'Invalid repository name.', ok: false, status: Limits.Http.invalid }
    const ref = typeof args['ref'] === 'string' && args['ref'].trim() ? args['ref'].trim() : 'main'
    const limit = typeof args['limit'] === 'number' && Number.isFinite(args['limit']) ? args['limit'] : Limits.Repo.logDefault
    const commits = await Nanoversion.log(env, repo, ref, limit)
    return commits ? { commits, ok: true } : { detail: 'Could not read nanoversion log.', ok: false, status: Limits.Http.upstream }
  }
  if (name === 'nanoversion_read') {
    const repo = String(args['repo'] ?? '').trim()
    if (!Nanoversion.validName(repo)) return { detail: 'Invalid repository name.', ok: false, status: Limits.Http.invalid }
    const ref = typeof args['ref'] === 'string' && args['ref'].trim() ? args['ref'].trim() : 'main'
    const path = typeof args['path'] === 'string' ? args['path'].trim() : ''
    if (!path) {
      const files = await Nanoversion.files(env, repo, ref)
      return files ? { files, ok: true } : { detail: 'Could not list nanoversion files.', ok: false, status: Limits.Http.upstream }
    }
    const blob = await Nanoversion.read(env, repo, path, ref)
    if (blob === undefined) return { detail: 'Could not read nanoversion file.', ok: false, status: Limits.Http.upstream }
    if (blob === null) return { detail: 'File not found.', ok: false, status: Limits.Http.missing }
    return { ok: true, ...blob }
  }
  if (name === 'nanoversion_write') {
    const repo = String(args['repo'] ?? '').trim()
    if (!Nanoversion.validName(repo)) return { detail: 'Invalid repository name.', ok: false, status: Limits.Http.invalid }
    const body = {
      author: typeof args['author'] === 'string' && args['author'].trim() ? args['author'].trim() : 'swarm',
      ...(typeof args['base'] === 'string' && args['base'].trim() ? { base: args['base'].trim() } : {}),
      files: Array.isArray(args['files']) ? args['files'] : [],
      message: String(args['message'] ?? 'update'),
      ref: typeof args['ref'] === 'string' && args['ref'].trim() ? args['ref'].trim() : 'main',
    }
    const response = await Nanoversion.call(
      env,
      '/api/r/' + encodeURIComponent(repo) + '/write',
      { body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, method: 'POST' },
      'write',
    )
    const text = await response.text()
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>
      return response.ok ? { ok: true, ...parsed } : { detail: String(parsed['error'] ?? text), ok: false, status: response.status }
    } catch {
      return response.ok ? { ok: true, text } : { detail: text || 'HTTP ' + response.status, ok: false, status: response.status }
    }
  }
  if (name === 'nanoversion_merge') {
    const repo = String(args['repo'] ?? '').trim()
    if (!Nanoversion.validName(repo)) return { detail: 'Invalid repository name.', ok: false, status: Limits.Http.invalid }
    const body = {
      author: typeof args['author'] === 'string' && args['author'].trim() ? args['author'].trim() : 'swarm',
      land: typeof args['land'] === 'string' && args['land'].trim() ? args['land'].trim() : String(args['ours'] ?? 'main'),
      message: String(args['message'] ?? 'merge'),
      ours: String(args['ours'] ?? 'main'),
      theirs: String(args['theirs'] ?? ''),
    }
    const response = await Nanoversion.call(
      env,
      '/api/r/' + encodeURIComponent(repo) + '/merge',
      { body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, method: 'POST' },
      'merge',
    )
    const text = await response.text()
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>
      return response.ok ? { ok: true, ...parsed } : { detail: String(parsed['error'] ?? text), ok: false, status: response.status }
    } catch {
      return response.ok ? { ok: true, text } : { detail: text || 'HTTP ' + response.status, ok: false, status: response.status }
    }
  }
  throw new Error('Unknown shelf tool: ' + name)
}
