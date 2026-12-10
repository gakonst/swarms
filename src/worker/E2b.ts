import { createJsonChannelStore, Mppx, tempo } from 'mppx/client'

import * as Chain from './Chain.ts'
import * as Limits from '../shared/Limits.ts'
import * as Wallet from './Wallet.ts'
import type { Result } from './Wallet.ts'
import type { ToolDef } from './Shelf.ts'

export type Logged = { before: string | null; entries: { at: number; stream: string; text: string }[]; provider: 'e2b'; sandboxId: string }

type SandboxRow = {
  access_token: string
  domain: string
  ended_at: number | null
  expires_at: number
  id: string
  started_at: number
  status: string
  template: string
}

export const guards = { expireSandboxes: true, multiTokenPay: true }

const templates = new Set(['amp', 'base', 'base-4', 'base-8', 'claude', 'code-interpreter-v1', 'codex', 'desktop', 'openclaw', 'opencode'])

const payTokens: readonly `0x${string}`[] = [Chain.tokens.usdce.address, Chain.tokens.ousd.address, Chain.tokens.pathusd.address, Chain.mach.address]

function endpoint(env: Cloudflare.Env) {
  return ((env as unknown as { E2B_URL?: string }).E2B_URL ?? Limits.E2b.baseUrl).replace(/\/+$/, '')
}

function pickTemplate(raw: unknown, cpu?: unknown, memory?: unknown) {
  if (typeof raw === 'string' && templates.has(raw)) return raw
  const wantCpu = typeof cpu === 'number' ? cpu : 0
  const wantMem = typeof memory === 'number' ? memory : 0
  if (wantCpu > Limits.Provider.e2bCpu || wantMem > Limits.Provider.e2bMemory) return 'base-8'
  return Limits.E2b.defaultTemplate
}

function clampTimeout(raw: unknown) {
  const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : Limits.E2b.defaultTimeout
  return Math.max(Limits.E2b.minTimeout, Math.min(Limits.E2b.maxTimeout, value))
}

function channelKv(env: Cloudflare.Env, scope: string) {
  const ns = (
    env as unknown as {
      CHANNELS?: {
        get(id: unknown): { del(key: string): Promise<void>; get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void> }
        idFromName(name: string): unknown
      }
    }
  ).CHANNELS
  if (!ns) {
    const local = new Map<string, string>()
    return {
      async delete(key: string) {
        local.delete(key)
      },
      async get(key: string) {
        return local.get(key)
      },
      async set(key: string, value: string) {
        local.set(key, value)
      },
    }
  }
  const stub = ns.get(ns.idFromName(scope))
  return {
    async delete(key: string) {
      await stub.del(key)
    },
    async get(key: string) {
      const raw = await stub.get(key)
      return raw === null ? undefined : raw
    },
    async set(key: string, value: string) {
      await stub.put(key, value)
    },
  }
}

export async function pickCurrency(
  env: Cloudflare.Env,
  scope: string,
  address: `0x${string}`,
): Promise<{ currency: `0x${string}`; maxDeposit: string } | null> {
  if (!guards.multiTokenPay) {
    const maxDeposit = await Wallet.maxDepositFor(env, scope, address, Chain.tokens.usdce.address)
    return { currency: Chain.tokens.usdce.address, maxDeposit: maxDeposit ?? '' }
  }
  const checks = await Promise.all(payTokens.map(async (currency) => ({ currency, maxDeposit: await Wallet.maxDepositFor(env, scope, address, currency) })))
  let best: { currency: `0x${string}`; maxDeposit: string; value: number } | null = null
  for (const one of checks) {
    if (!one.maxDeposit) continue
    const value = Number(one.maxDeposit)
    if (!Number.isFinite(value) || value <= 0) continue
    if (!best || value > best.value) best = { currency: one.currency, maxDeposit: one.maxDeposit, value }
  }
  return best ? { currency: best.currency, maxDeposit: best.maxDeposit } : null
}

async function mppFetch(env: Cloudflare.Env, swarm: string, url: string, init: RequestInit) {
  const acc = await Wallet.account(env, swarm)
  if (!acc) return fetch(url, init)
  const scope = swarm + ':e2b'
  const picked = await pickCurrency(env, scope, acc.address)
  if (!picked) {
    return new Response(
      JSON.stringify({
        detail:
          'Swarm wallet has $0 on-chain for E2B sandboxes (Boundless MACH channel funds cover model calls only). Send USDC.e or MACH directly to the swarm wallet to enable sandboxes.',
      }),
      { headers: { 'content-type': 'application/json' }, status: Limits.Http.paymentRequired },
    )
  }
  const channelStore = createJsonChannelStore(channelKv(env, scope))
  const client = Mppx.create({
    methods: [tempo({ account: acc, channelStore, currencies: [picked.currency], ...(picked.maxDeposit ? { maxDeposit: picked.maxDeposit } : {}) })],
    polyfill: false,
  })
  try {
    return await client.fetch(url, init)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const isPayment = /challenge|payment|402|insufficient|balance|funds|method found|maxDeposit|max.?deposit|deposit|voucher|channel/i.test(message)
    return new Response(message, { status: isPayment ? Limits.Http.paymentRequired : Limits.Http.upstream })
  }
}

function envdBase(row: SandboxRow) {
  const host = row.domain.startsWith('http') ? row.domain : 'https://' + Limits.E2b.envdPort + '-' + row.id + '.' + row.domain
  return host.replace(/\/+$/, '')
}

function envdHeaders(row: SandboxRow, extra?: Record<string, string>) {
  const headers: Record<string, string> = { ...extra }
  if (row.access_token) headers['X-Access-Token'] = row.access_token
  return headers
}

async function findSandbox(env: Cloudflare.Env, swarm: string, sandboxId: string): Promise<SandboxRow | null> {
  const row = await env.DB.prepare(
    'SELECT id, template, domain, access_token, started_at, expires_at, ended_at, status FROM swarm_sandboxes WHERE id = ? AND swarm = ?',
  )
    .bind(sandboxId, swarm)
    .first<SandboxRow>()
  return row ?? null
}

export async function create(
  env: Cloudflare.Env,
  swarm: string,
  input: { cpu?: unknown; image?: unknown; lease?: unknown; memory?: unknown; template?: unknown; timeout?: unknown } = {},
): Promise<Result<{ provider: 'e2b'; sandboxId: string; template: string; timeout: number }>> {
  const template = pickTemplate(input.template ?? input.image, input.cpu, input.memory)
  const timeout = clampTimeout(input.timeout ?? input.lease)
  const response = await mppFetch(env, swarm, endpoint(env) + '/sandboxes', {
    body: JSON.stringify({ templateID: template, timeout }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(Limits.E2b.execTimeoutMs),
  })
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, Limits.Provider.messageMost) || 'E2B HTTP ' + response.status
    return { detail, ok: false, status: response.status }
  }
  const data = (await response.json()) as { domain?: string; envdAccessToken?: string; sandboxID?: string; sandboxId?: string }
  const sandboxId = data.sandboxID ?? data.sandboxId ?? ''
  if (!sandboxId) return { detail: 'E2B returned no sandboxID.', ok: false, status: Limits.Http.upstream }
  const now = Date.now()
  const domain = data.domain ?? 'e2b.app'
  const token = data.envdAccessToken ?? ''
  await env.DB.prepare(
    "INSERT OR REPLACE INTO swarm_sandboxes (id, swarm, template, domain, access_token, started_at, expires_at, ended_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'running')",
  )
    .bind(sandboxId, swarm, template, domain, token, now, now + timeout * 1000)
    .run()
  return { ok: true, value: { provider: 'e2b', sandboxId, template, timeout } }
}

export async function renew(env: Cloudflare.Env, swarm: string, sandboxId: string, seconds: number): Promise<Result<{ expiresAt: number; sandboxId: string }>> {
  const timeout = clampTimeout(seconds)
  const response = await mppFetch(env, swarm, endpoint(env) + '/sandboxes/' + encodeURIComponent(sandboxId) + '/timeout', {
    body: JSON.stringify({ timeout }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(Limits.E2b.execTimeoutMs),
  })
  if (!response.ok) return { detail: (await response.text().catch(() => '')) || 'E2B renew HTTP ' + response.status, ok: false, status: response.status }
  const expiresAt = Date.now() + timeout * 1000
  await env.DB.prepare('UPDATE swarm_sandboxes SET expires_at = ? WHERE id = ? AND swarm = ?').bind(expiresAt, sandboxId, swarm).run()
  return { ok: true, value: { expiresAt, sandboxId } }
}

export async function terminate(env: Cloudflare.Env, swarm: string, sandboxId: string): Promise<Result<{ ok: true; sandboxId: string }>> {
  const response = await mppFetch(env, swarm, endpoint(env) + '/sandboxes/' + encodeURIComponent(sandboxId), {
    method: 'DELETE',
    signal: AbortSignal.timeout(Limits.E2b.execTimeoutMs),
  })
  await env.DB.prepare("UPDATE swarm_sandboxes SET status = 'stopped', ended_at = ? WHERE id = ? AND swarm = ?").bind(Date.now(), sandboxId, swarm).run()
  if (!response.ok && response.status !== Limits.Http.missing)
    return { detail: (await response.text().catch(() => '')) || 'E2B terminate HTTP ' + response.status, ok: false, status: response.status }
  return { ok: true, value: { ok: true, sandboxId } }
}

export async function probe(env: Cloudflare.Env, swarm: string): Promise<Result<{ sandboxId: string }>> {
  const made = await create(env, swarm, { template: Limits.Provider.e2bDefaultTemplate, timeout: Limits.Provider.probeSeconds })
  if (!made.ok) return made
  await terminate(env, swarm, made.value.sandboxId)
  return { ok: true, value: { sandboxId: made.value.sandboxId } }
}

export async function sandboxes(
  env: Cloudflare.Env,
  swarm: string,
): Promise<Result<{ sandboxes: { hand?: string | null; sandboxId: string; status: string }[] }>> {
  if (guards.expireSandboxes) {
    await env.DB.prepare(
      "UPDATE swarm_sandboxes SET status = 'expired', ended_at = COALESCE(ended_at, expires_at) WHERE swarm = ? AND status = 'running' AND expires_at <= ?",
    )
      .bind(swarm, Date.now())
      .run()
  }
  const rows = await env.DB.prepare(
    'SELECT id, template, started_at, expires_at, ended_at, status FROM swarm_sandboxes WHERE swarm = ? ORDER BY started_at DESC LIMIT ?',
  )
    .bind(swarm, Limits.Shelf.pageSize)
    .all<{ ended_at: number | null; expires_at: number; id: string; started_at: number; status: string; template: string }>()
  return {
    ok: true,
    value: {
      sandboxes: (rows.results ?? []).map((row) => ({
        endedAt: row.ended_at,
        expiresAt: row.expires_at,
        image: row.template,
        provider: 'e2b',
        sandboxId: row.id,
        startedAt: row.started_at,
        status: row.status,
      })),
    },
  }
}

export async function output(
  env: Cloudflare.Env,
  swarm: string,
  sandboxId: string,
  input: { before?: string | undefined; limit: number },
): Promise<Result<Logged>> {
  const params = new URLSearchParams({ limit: String(input.limit) })
  if (input.before) params.set('start', input.before)
  const response = await mppFetch(env, swarm, endpoint(env) + '/v2/sandboxes/' + encodeURIComponent(sandboxId) + '/logs?' + params.toString(), {
    method: 'GET',
    signal: AbortSignal.timeout(Limits.E2b.execTimeoutMs),
  })
  if (!response.ok) return { detail: (await response.text().catch(() => '')) || 'E2B logs HTTP ' + response.status, ok: false, status: response.status }
  const data = (await response.json()) as { logs?: { line?: string; message?: string; timestamp?: string }[] }
  const entries = (data.logs ?? []).map((entry) => ({
    at: entry.timestamp ? Date.parse(entry.timestamp) || Date.now() : Date.now(),
    stream: 'stdout',
    text: entry.line ?? entry.message ?? '',
  }))
  return { ok: true, value: { before: null, entries, provider: 'e2b', sandboxId } }
}

export async function tail(env: Cloudflare.Env, swarm: string, sandboxId: string, logPath: string, offset: number, signal: AbortSignal) {
  const row = await findSandbox(env, swarm, sandboxId)
  if (!row) return new Response(JSON.stringify({ detail: 'Sandbox not found.' }), { status: Limits.Http.missing })
  const url = envdBase(row) + '/files?path=' + encodeURIComponent(logPath)
  const response = await fetch(url, { headers: envdHeaders(row), signal })
  if (!response.ok) return response
  const text = await response.text()
  const slice = offset > 0 ? text.slice(offset) : text
  const body = 'data: ' + JSON.stringify({ chunk: slice, offset: text.length }) + '\n\n'
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

export async function exec(
  env: Cloudflare.Env,
  swarm: string,
  sandboxId: string,
  command: string,
  cwd?: string,
): Promise<Result<{ exitCode: number; stderr: string; stdout: string }>> {
  const row = await findSandbox(env, swarm, sandboxId)
  if (!row) return { detail: 'Sandbox not found: ' + sandboxId, ok: false, status: Limits.Http.missing }
  const response = await fetch(envdBase(row) + '/process.Process/Start', {
    body: JSON.stringify({
      process: { args: ['-lc', command], cmd: '/bin/bash', ...(cwd ? { cwd } : {}) },
      stdin: false,
    }),
    headers: envdHeaders(row, { 'content-type': 'application/json' }),
    method: 'POST',
    signal: AbortSignal.timeout(Limits.E2b.execTimeoutMs),
  })
  if (!response.ok) return { detail: (await response.text().catch(() => '')) || 'envd exec HTTP ' + response.status, ok: false, status: response.status }
  const raw = await response.text()
  let stdout = ''
  let stderr = ''
  let exitCode = 0
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const frame = JSON.parse(line) as { event?: { data?: { stderr?: string; stdout?: string }; end?: { exitCode?: number } } }
      if (frame.event?.data?.stdout) stdout += atob(frame.event.data.stdout)
      if (frame.event?.data?.stderr) stderr += atob(frame.event.data.stderr)
      if (typeof frame.event?.end?.exitCode === 'number') exitCode = frame.event.end.exitCode
    } catch {
      stdout += line + '\n'
    }
  }
  return { ok: true, value: { exitCode, stderr: stderr.slice(0, Limits.E2b.maxOutputBytes), stdout: stdout.slice(0, Limits.E2b.maxOutputBytes) } }
}

export async function readFile(env: Cloudflare.Env, swarm: string, sandboxId: string, path: string): Promise<Result<{ content: string; path: string }>> {
  const row = await findSandbox(env, swarm, sandboxId)
  if (!row) return { detail: 'Sandbox not found: ' + sandboxId, ok: false, status: Limits.Http.missing }
  const response = await fetch(envdBase(row) + '/files?path=' + encodeURIComponent(path), {
    headers: envdHeaders(row),
    signal: AbortSignal.timeout(Limits.E2b.execTimeoutMs),
  })
  if (!response.ok) return { detail: (await response.text().catch(() => '')) || 'envd read HTTP ' + response.status, ok: false, status: response.status }
  return { ok: true, value: { content: await response.text(), path } }
}

export async function writeFile(
  env: Cloudflare.Env,
  swarm: string,
  sandboxId: string,
  path: string,
  content: string,
): Promise<Result<{ ok: true; path: string }>> {
  const row = await findSandbox(env, swarm, sandboxId)
  if (!row) return { detail: 'Sandbox not found: ' + sandboxId, ok: false, status: Limits.Http.missing }
  const form = new FormData()
  form.append('file', new Blob([content], { type: 'application/octet-stream' }), path)
  const response = await fetch(envdBase(row) + '/files?path=' + encodeURIComponent(path), {
    body: form,
    headers: envdHeaders(row),
    method: 'POST',
    signal: AbortSignal.timeout(Limits.E2b.execTimeoutMs),
  })
  if (!response.ok) return { detail: (await response.text().catch(() => '')) || 'envd write HTTP ' + response.status, ok: false, status: response.status }
  return { ok: true, value: { ok: true, path } }
}

export const toolDefinitions: ToolDef[] = [
  {
    description:
      'Create an E2B Pro Linux sandbox paid over MPP. Templates: base-4 (4 vCPU, 4 GiB, default), base-8 (8 vCPU, 8 GiB), base (2 vCPU, 512 MiB), code-interpreter-v1, opencode, desktop. Timeout up to 86400s (24h).',
    inputSchema: {
      properties: {
        cpu: { type: 'number' },
        image: { type: 'string' },
        memory: { type: 'number' },
        template: { type: 'string' },
        timeout: { type: 'number' },
      },
      type: 'object',
    },
    name: 'compute_create',
  },
  {
    description: 'Run a shell command inside an E2B sandbox.',
    inputSchema: {
      properties: { command: { type: 'string' }, cwd: { type: 'string' }, sandboxId: { type: 'string' } },
      required: ['sandboxId', 'command'],
      type: 'object',
    },
    name: 'compute_exec',
  },
  {
    description: 'Read a file from an E2B sandbox.',
    inputSchema: { properties: { path: { type: 'string' }, sandboxId: { type: 'string' } }, required: ['sandboxId', 'path'], type: 'object' },
    name: 'compute_read',
  },
  {
    description: 'Write a file inside an E2B sandbox.',
    inputSchema: {
      properties: { content: { type: 'string' }, path: { type: 'string' }, sandboxId: { type: 'string' } },
      required: ['sandboxId', 'path', 'content'],
      type: 'object',
    },
    name: 'compute_write',
  },
  {
    description: 'Extend an E2B sandbox lease up to 86400s (24h).',
    inputSchema: { properties: { sandboxId: { type: 'string' }, timeout: { type: 'number' } }, required: ['sandboxId', 'timeout'], type: 'object' },
    name: 'compute_renew',
  },
  {
    description: 'Terminate an E2B sandbox.',
    inputSchema: { properties: { sandboxId: { type: 'string' } }, required: ['sandboxId'], type: 'object' },
    name: 'compute_terminate',
  },
  {
    description: 'List active E2B sandboxes for this swarm.',
    inputSchema: { properties: {}, type: 'object' },
    name: 'compute_list',
  },
]

export async function runTool(env: Cloudflare.Env, swarm: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === 'compute_create') return await create(env, swarm, args)
  if (name === 'compute_exec')
    return await exec(env, swarm, String(args['sandboxId'] ?? ''), String(args['command'] ?? ''), typeof args['cwd'] === 'string' ? args['cwd'] : undefined)
  if (name === 'compute_read') return await readFile(env, swarm, String(args['sandboxId'] ?? ''), String(args['path'] ?? ''))
  if (name === 'compute_write') return await writeFile(env, swarm, String(args['sandboxId'] ?? ''), String(args['path'] ?? ''), String(args['content'] ?? ''))
  if (name === 'compute_renew') return await renew(env, swarm, String(args['sandboxId'] ?? ''), Number(args['timeout'] ?? Limits.E2b.defaultTimeout))
  if (name === 'compute_terminate') return await terminate(env, swarm, String(args['sandboxId'] ?? ''))
  if (name === 'compute_list') return await sandboxes(env, swarm)
  throw new Error('Unknown compute tool: ' + name)
}
