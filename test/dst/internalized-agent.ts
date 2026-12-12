import * as Status from '../../src/shared/Status.ts'
import { readdirSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { Credential } from 'mppx'
import { createJsonChannelStore, Mppx, tempo } from 'mppx/client'
import { encodeAbiParameters, keccak256, pad, parseAbiParameters, toBytes } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import * as Limits from '../../src/shared/Limits.ts'
import * as Setup from '../../src/shared/Setup.ts'
import { pin, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

type GuardTarget = 'Boundless' | 'Channels' | 'Index' | 'NanocodeApp' | 'Runtime' | 'Wallet'

const activeGuard: { flag: string; target: GuardTarget | null } = { flag: '', target: null }

const hookState: { installed: boolean; pendingWaitUntil: Promise<unknown>[] } = {
  installed: false,
  pendingWaitUntil: [],
}

const repoRoot = fileURLToPath(new URL('../../', import.meta.url).href)

function installRuntimeHooks() {
  if (hookState.installed) return
  hookState.installed = true
  const g = globalThis as unknown as {
    WebSocketRequestResponsePair?: new (request: string, response: string) => { request: string; response: string }
    __swarmsDstWaitUntil?: (promise: Promise<unknown>) => void
  }
  g.__swarmsDstWaitUntil = (promise: Promise<unknown>) => {
    hookState.pendingWaitUntil.push(promise)
  }
  if (!g.WebSocketRequestResponsePair) {
    g.WebSocketRequestResponsePair = class {
      request: string
      response: string
      constructor(request: string, response: string) {
        this.request = request
        this.response = response
      }
    }
  }
  const hostUrl = new URL('../load/host.ts', import.meta.url).href
  registerHooks({
    load(url, context, next) {
      if (url.endsWith('.wasm')) {
        const path = fileURLToPath(url)
        return {
          format: 'module',
          shortCircuit: true,
          source: 'import { readFileSync } from "node:fs"; export default new WebAssembly.Module(readFileSync(' + JSON.stringify(path) + '));',
        }
      }
      if (url.endsWith('.bin') || url.endsWith('.ttf') || url.endsWith('.otf') || url.endsWith('.woff2')) {
        const path = fileURLToPath(url)
        return {
          format: 'module',
          shortCircuit: true,
          source: 'import { readFileSync } from "node:fs"; export default new Uint8Array(readFileSync(' + JSON.stringify(path) + ')).buffer;',
        }
      }
      return next(url, context)
    },
    resolve(specifier, context, next) {
      if (specifier === 'cloudflare:workers') {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export const waitUntil = (p) => { globalThis.__swarmsDstWaitUntil?.(p); }; export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } } export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
        }
      }
      if (specifier === '@cloudflare/containers') {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export class Container { constructor(ctx, env) { this.ctx = ctx; this.env = env; } } export const getContainer = () => null;',
        }
      }
      if (specifier.endsWith('?raw') || specifier.endsWith('?url') || specifier.endsWith('?inline')) {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export default "";',
        }
      }
      if (specifier === './Host.ts' && context.parentURL?.endsWith('/src/worker/Swarm.ts')) {
        return { shortCircuit: true, url: hostUrl }
      }
      return next(specifier, context)
    },
  })
}

async function flushWaitUntil(sessions?: { alarmAt(id: string): number | null; fireAlarm(id: string): Promise<void>; ids(): string[] }, maxRounds = 12) {
  for (let round = 0; round < maxRounds; round++) {
    const batch = hookState.pendingWaitUntil.splice(0, hookState.pendingWaitUntil.length)
    if (batch.length) await Promise.allSettled(batch)
    const due = sessions
      ? sessions.ids().filter((id) => {
          const at = sessions.alarmAt(id)
          return at !== null && at <= Date.now() + 100
        })
      : []
    for (const id of due) await sessions!.fireAlarm(id)
    if (!batch.length && !due.length) return
  }
}

function createSqliteStorage(db: DatabaseSync) {
  let alarmAt: number | null = null
  let savepoint = 0
  const normalize = (value: unknown): SQLInputValue => {
    if (value === undefined || value === null) return null
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value
    if (value instanceof Uint8Array) return value
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    if (value instanceof ArrayBuffer) return new Uint8Array(value)
    return String(value)
  }
  const sql = {
    exec<row extends Record<string, unknown> = Record<string, unknown>>(query: string, ...bindings: unknown[]) {
      const params = bindings.map(normalize)
      const stmt = db.prepare(query)
      const cols = stmt.columns()
      const hasCols = cols.length > 0
      const columnNames = cols.map((col) => col.name)
      const rows = hasCols ? (stmt.all(...params).map((item) => ({ ...item })) as row[]) : ([] as row[])
      const info = hasCols ? { changes: 0 } : stmt.run(...params)
      return {
        [Symbol.iterator]: () => rows[Symbol.iterator](),
        columnNames,
        one: () => {
          if (rows.length === 0) throw new Error('Expected one row from SQL query')
          return rows[0]!
        },
        raw: () => rows.map((row) => columnNames.map((name) => row[name]))[Symbol.iterator](),
        rowsRead: rows.length,
        rowsWritten: Number(info.changes ?? 0),
        toArray: () => rows,
      }
    },
  }
  const storage = {
    deleteAlarm: async () => {
      alarmAt = null
    },
    getAlarm: async () => alarmAt,
    setAlarm: async (at: number | Date) => {
      alarmAt = typeof at === 'number' ? at : at.getTime()
    },
    sql,
    transactionSync<T>(fn: () => T): T {
      const name = 'sp_' + ++savepoint
      db.exec('SAVEPOINT ' + name)
      try {
        const result = fn()
        db.exec('RELEASE SAVEPOINT ' + name)
        return result
      } catch (error) {
        db.exec('ROLLBACK TO SAVEPOINT ' + name)
        db.exec('RELEASE SAVEPOINT ' + name)
        throw error
      }
    },
  }
  return {
    getAlarmAt: () => alarmAt,
    setAlarmAt: (at: number | null) => {
      alarmAt = at
    },
    storage,
  }
}

type DoCtor<T> = new (ctx: DurableObjectState, env: Cloudflare.Env) => T

function createDurableNamespace<T extends object>(Ctor: DoCtor<T>, getEnv: () => Cloudflare.Env) {
  const dbs = new Map<string, { alarmAt: number | null; db: DatabaseSync; storage: ReturnType<typeof createSqliteStorage> }>()
  const instances = new Map<string, T>()

  const ensureRecord = (id: string) => {
    let rec = dbs.get(id)
    if (!rec) {
      const db = new DatabaseSync(':memory:')
      const storage = createSqliteStorage(db)
      rec = { alarmAt: null, db, storage }
      dbs.set(id, rec)
    }
    return rec
  }

  const getInstance = (id: string): T => {
    let instance = instances.get(id)
    if (!instance) {
      const rec = ensureRecord(id)
      const ctx = {
        getWebSockets: () => [],
        id: { equals: (other: { toString(): string }) => other.toString() === id, name: id, toString: () => id },
        setWebSocketAutoResponse: () => undefined,
        storage: rec.storage.storage,
        waitUntil: (promise: Promise<unknown>) => {
          hookState.pendingWaitUntil.push(promise)
        },
      } as unknown as DurableObjectState
      instance = new Ctor(ctx, getEnv())
      instances.set(id, instance)
    }
    return instance
  }

  const proxyFor = (id: string): T =>
    new Proxy({} as T, {
      get(_target, prop) {
        const current = getInstance(id) as Record<PropertyKey, unknown>
        const value = current[prop]
        if (typeof value === 'function') return (...args: unknown[]) => value.apply(current, args)
        return value
      },
    })

  const namespace = {
    get: (id: { toString(): string }) => proxyFor(id.toString()),
    idFromName: (name: string) => ({ name, toString: () => name }),
    idFromString: (id: string) => ({ toString: () => id }),
    newUniqueId: () => {
      const id = crypto.randomUUID()
      return { toString: () => id }
    },
  } as unknown as DurableObjectNamespace

  return {
    alarmAt: (id: string) => dbs.get(id)?.storage.getAlarmAt() ?? null,
    crash: (id: string) => {
      instances.delete(id)
    },
    crashAll: () => {
      instances.clear()
    },
    dbOf: (id: string) => dbs.get(id)?.db,
    fireAlarm: async (id: string) => {
      dbs.get(id)?.storage.setAlarmAt(null)
      const instance = getInstance(id) as { alarm?: () => Promise<void> }
      if (instance.alarm) await instance.alarm()
    },
    ids: () => [...dbs.keys()],
    namespace,
  }
}

function sseResponse(chunks: string[]) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    status: Limits.Http.ok,
  })
}

function parseSseEvents(raw: string) {
  const events: { data: Record<string, unknown>; event: string }[] = []
  for (const frame of raw.split('\n\n')) {
    const lines = frame.split('\n').filter(Boolean)
    if (!lines.length) continue
    let event = ''
    let dataLine = ''
    for (const line of lines) {
      if (line.startsWith('event:')) event = line.slice('event:'.length).trim()
      if (line.startsWith('data:')) dataLine = line.slice('data:'.length).trim()
    }
    if (!dataLine || dataLine === '[DONE]') continue
    try {
      events.push({ data: JSON.parse(dataLine) as Record<string, unknown>, event })
    } catch {}
  }
  return events
}

function stripJsoncComments(raw: string) {
  return raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

async function internalizedAgent(seed: string): Promise<Outcome> {
  installRuntimeHooks()
  const random = rng(seed, 'internalized-agent')
  const { fail, same, violations } = recorder()
  const unpin = pin(random)
  const originalFetch = globalThis.fetch
  const originalSign = crypto.subtle.sign.bind(crypto.subtle)
  let steps = 0

  const [NanocodeApp, Runtime, Boundless, Wallet, Channels, WorkerIndex] = await Promise.all([
    import('../../src/worker/NanocodeApp.ts'),
    import('../../src/worker/Runtime.ts'),
    import('../../src/worker/Boundless.ts'),
    import('../../src/worker/Wallet.ts'),
    import('../../src/worker/Channels.ts'),
    import('../../src/worker/index.ts'),
  ])

  const guardMaps: Record<GuardTarget, Record<string, boolean>> = {
    Boundless: Boundless.guards,
    Channels: Channels.guards,
    Index: WorkerIndex.guards,
    NanocodeApp: NanocodeApp.guards,
    Runtime: Runtime.guards,
    Wallet: Wallet.guards,
  }

  const restoreGuard = (() => {
    if (!activeGuard.target || !activeGuard.flag) return () => undefined
    const map = guardMaps[activeGuard.target]
    const prev = map[activeGuard.flag]
    map[activeGuard.flag] = false
    return () => {
      map[activeGuard.flag] = prev ?? true
    }
  })()

  try {
    const wranglerRaw = readFileSync(join(repoRoot, 'wrangler.jsonc'), 'utf8')
    const wrangler = JSON.parse(stripJsoncComments(wranglerRaw)) as {
      durable_objects?: { bindings?: { class_name: string; name: string }[] }
      services?: { binding: string; service: string }[]
    }
    steps++
    const hasSelf = (wrangler.services ?? []).some((s) => s.binding === 'SELF' && s.service === 'swarms')
    if (!hasSelf) fail('wrangler self binding', 'wrangler.jsonc missing SELF -> swarms service binding')
    const doBindings = new Set((wrangler.durable_objects?.bindings ?? []).map((b) => b.name + ':' + b.class_name))
    for (const required of ['SESSIONS:AgentSession', 'HAND_RELAYS:HandRelay', 'PLANS:PlanVault', 'CHANNELS:Channels']) {
      if (!doBindings.has(required)) fail('wrangler do bindings', 'wrangler.jsonc missing DO binding ' + required)
    }

    const workerDir = join(repoRoot, 'src/worker')
    const workerFiles = readdirSync(workerDir).filter((file) => file.endsWith('.ts'))
    for (const file of workerFiles) {
      const source = readFileSync(join(workerDir, file), 'utf8')
      if (/from\s+['"]\.\/Gateway\.ts['"]/.test(source) || /\bGATEWAY_URL\b/.test(source)) {
        fail('zero gateway imports', file + ' still references Gateway.ts or GATEWAY_URL')
      }
    }
    steps++

    const appOpts = NanocodeApp.options()
    if (appOpts.subagents !== true || appOpts.durableSubagents !== true || appOpts.subagentBudgets !== true) {
      fail(
        'durable subagents config',
        'NanocodeApp.options must enable subagents, durableSubagents, and subagentBudgets: got ' +
          JSON.stringify({
            durableSubagents: appOpts.durableSubagents,
            subagentBudgets: appOpts.subagentBudgets,
            subagents: appOpts.subagents,
          }),
      )
    }
    if (appOpts.hands !== 'attached') {
      fail('durable subagents config', 'NanocodeApp.options.hands must be attached, got ' + String(appOpts.hands))
    }
    if (appOpts.harnesses !== 'both') {
      fail('durable subagents config', 'NanocodeApp.options.harnesses must be both, got ' + String(appOpts.harnesses))
    }
    steps++

    const signScopes: string[] = []
    crypto.subtle.sign = (async (algorithm: Parameters<typeof originalSign>[0], key: CryptoKey, data: BufferSource) => {
      const bytes =
        data instanceof Uint8Array ? data : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data)
      const decoded = new TextDecoder().decode(bytes)
      if (decoded.startsWith('swarms:wallet:v1:')) signScopes.push(decoded.slice('swarms:wallet:v1:'.length))
      return originalSign(algorithm, key, data)
    }) as typeof crypto.subtle.sign

    const walletSeed = 'dst-seed-' + seed
    const swarmNames = ['alpha-' + random.int(10, 99), 'beta_' + random.int(10, 99), 'gamma' + random.int(100, 999), 'delta-' + random.int(10, 99)]
    const derivedAddresses = new Set<string>()
    for (const name of swarmNames) {
      const first = await Wallet.deriveKey(walletSeed, name)
      const second = await Wallet.deriveKey(walletSeed, name)
      same('wallet determinism', 'deriveKey(' + name + ') repeatable', first, second)
      const scalar = BigInt(first)
      if (scalar <= 0n || scalar >= Limits.Wallet.secp256k1Order) {
        fail('wallet secp256k1 range', 'derived key out of secp256k1 order for ' + name)
      }
      const addr = privateKeyToAccount(first).address
      if (derivedAddresses.has(addr)) {
        fail('wallet swarm isolation', 'distinct swarms collided on wallet address ' + addr)
      }
      derivedAddresses.add(addr)
      const otherSeedKey = await Wallet.deriveKey(walletSeed + ':alt', name)
      if (otherSeedKey === first) fail('wallet seed isolation', 'distinct seeds produced same key for ' + name)
      steps++
    }

    let boundlessMode: 'crash-first' | 'normal' | 'status-402' | 'status-429' | 'status-503' = 'normal'
    let boundlessCalls = 0
    const boundlessRequests: { body: Record<string, unknown>; stream: boolean }[] = []

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (!url.startsWith('https://boundless.test/')) return originalFetch(input, init)
      boundlessCalls++
      const rawBody = typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.clone().text() : ''
      const parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {}
      const wantsStream = Boolean(parsed['stream'])
      boundlessRequests.push({ body: parsed, stream: wantsStream })

      if (boundlessMode === 'status-402') {
        return new Response('insufficient funds for inference', { status: Limits.Http.paymentRequired })
      }
      if (boundlessMode === 'status-429') {
        return new Response('rate limit exceeded', {
          headers: { 'retry-after': '7' },
          status: Limits.Http.tooMany,
        })
      }
      if (boundlessMode === 'status-503') {
        return new Response('upstream overloaded', { status: Limits.Http.unavailable })
      }
      if (boundlessMode === 'crash-first') {
        boundlessMode = 'normal'
        return new Response('transient upstream outage', { status: Limits.Http.unavailable })
      }

      const replyText = 'DST_OK_' + seed + '_call_' + boundlessCalls
      if (wantsStream) {
        return sseResponse([
          'data: ' +
            JSON.stringify({
              choices: [{ delta: { content: 'DST_OK_', role: 'assistant' }, finish_reason: null, index: 0 }],
              id: 'chatcmpl_' + boundlessCalls,
              object: 'chat.completion.chunk',
            }) +
            '\n\n',
          'data: ' +
            JSON.stringify({
              choices: [{ delta: { content: seed + '_call_' + boundlessCalls }, finish_reason: 'stop', index: 0 }],
              id: 'chatcmpl_' + boundlessCalls,
              object: 'chat.completion.chunk',
              usage: { completion_tokens: 9, prompt_tokens: 17, total_tokens: 26 },
            }) +
            '\n\n',
          'data: [DONE]\n\n',
        ])
      }
      return Response.json({
        choices: [{ finish_reason: 'stop', index: 0, message: { content: replyText, role: 'assistant' } }],
        id: 'chatcmpl_' + boundlessCalls,
        model: String(parsed['model'] ?? Setup.fable),
        object: 'chat.completion',
        usage: { completion_tokens: 11, prompt_tokens: 23, total_tokens: 34 },
      })
    }) as typeof globalThis.fetch

    let currentEnv!: Cloudflare.Env
    const selfDispatches: { path: string; status: number }[] = []

    const sessionsNs = createDurableNamespace(NanocodeApp.AgentSession as unknown as DoCtor<object>, () => currentEnv)
    const channelsNs = createDurableNamespace(Channels.Channels as unknown as DoCtor<object>, () => currentEnv)

    const selfFetcher = {
      async fetch(request: Request) {
        const ctx = {
          passThroughOnException: () => undefined,
          props: {},
          waitUntil: (promise: Promise<unknown>) => {
            hookState.pendingWaitUntil.push(promise)
          },
        } as unknown as ExecutionContext
        const response = await WorkerIndex.default.fetch(request, currentEnv, ctx)
        selfDispatches.push({ path: new URL(request.url).pathname, status: response.status })
        return response
      },
    } as unknown as Fetcher

    const siteFallback = {
      fetch: async () => new Response('site-404', { status: Limits.Http.missing }),
    } as unknown as Fetcher

    currentEnv = {
      BOUNDLESS_URL: 'https://boundless.test/v1',
      CHANNELS: channelsNs.namespace,
      SELF: selfFetcher,
      SESSIONS: sessionsNs.namespace,
      SITE: siteFallback,
      SWARMS_URL: 'https://swarms.new',
      SWARMS_WALLET_SEED: walletSeed,
    } as unknown as Cloudflare.Env

    const egress = Boundless.egress(currentEnv)

    const warmRes = await egress.fetch(new Request('https://egress.internal/warm', { method: 'POST' }))
    if (warmRes.status !== Limits.Http.noContent) {
      fail('warm schema valid', 'Boundless.egress /warm returned HTTP ' + warmRes.status + ', want 204')
    }
    steps++

    const noAuthRes = await egress.fetch(
      new Request('https://egress.internal/model', {
        body: JSON.stringify({ max_tokens: 64, messages: [{ content: 'hi', role: 'user' }], model: Setup.fable, stream: false }),
        headers: { 'content-type': 'application/json', 'x-nanocode-model': JSON.stringify({ provider: 'claude' }) },
        method: 'POST',
      }),
    )
    if (noAuthRes.status !== Limits.Http.unauthorized) {
      fail('egress per-swarm payer', 'missing swarm authority returned HTTP ' + noAuthRes.status + ', want 401')
    }
    steps++

    for (const swarm of swarmNames.slice(0, 2)) {
      signScopes.length = 0
      const claudeNonStream = await egress.fetch(
        new Request('https://egress.internal/model', {
          body: JSON.stringify({
            max_tokens: 128,
            messages: [{ content: 'hello claude ' + swarm, role: 'user' }],
            model: Setup.fable,
            stream: false,
          }),
          headers: {
            'content-type': 'application/json',
            'x-nanocode-model': JSON.stringify({ authority: { account_id: 'swarm-' + swarm }, provider: 'claude' }),
          },
          method: 'POST',
        }),
      )
      if (!claudeNonStream.ok) {
        fail('claude non-streaming', 'egress returned HTTP ' + claudeNonStream.status)
      } else {
        const body = (await claudeNonStream.json()) as { content?: { text?: string; type?: string }[]; type?: string }
        if (body.type !== 'message' || !body.content?.[0]?.text?.startsWith('DST_OK_')) {
          fail('claude non-streaming', 'unexpected Anthropic response: ' + JSON.stringify(body))
        }
      }
      if (!signScopes.includes(swarm) || signScopes.includes('operator')) {
        fail('egress per-swarm payer', 'expected wallet scope ' + swarm + ', observed ' + JSON.stringify(signScopes))
      }
      steps++

      const claudeStream = await egress.fetch(
        new Request('https://egress.internal/model', {
          body: JSON.stringify({
            max_tokens: 128,
            messages: [{ content: 'stream claude ' + swarm, role: 'user' }],
            model: Setup.fable,
            stream: true,
          }),
          headers: {
            'content-type': 'application/json',
            'x-nanocode-model': JSON.stringify({ authority: { account_id: 'swarm-' + swarm }, provider: 'claude' }),
          },
          method: 'POST',
        }),
      )
      if (!claudeStream.ok) {
        fail('claude streaming', 'egress returned HTTP ' + claudeStream.status)
      } else {
        const sse = parseSseEvents(await claudeStream.text())
        const names = sse.map((e) => e.event)
        if (!names.includes('message_start') || !names.includes('content_block_delta') || !names.includes('message_stop')) {
          fail('claude streaming', 'missing Anthropic SSE events: ' + JSON.stringify(names))
        }
      }
      steps++

      const codexNonStream = await egress.fetch(
        new Request('https://egress.internal/model', {
          body: JSON.stringify({
            input: [{ content: 'hello codex ' + swarm, role: 'user', type: 'message' }],
            model: Setup.flash,
            stream: false,
          }),
          headers: {
            'content-type': 'application/json',
            'x-nanocode-model': JSON.stringify({ authority: { account_id: 'swarm-' + swarm }, provider: 'codex' }),
          },
          method: 'POST',
        }),
      )
      if (!codexNonStream.ok) {
        fail('codex non-streaming', 'egress returned HTTP ' + codexNonStream.status)
      } else {
        const body = (await codexNonStream.json()) as { object?: string; output?: { content?: { text?: string }[]; type?: string }[]; status?: string }
        if (body.object !== 'response' || body.status !== 'completed' || !body.output?.[0]?.content?.[0]?.text?.startsWith('DST_OK_')) {
          fail('codex non-streaming', 'unexpected Responses payload: ' + JSON.stringify(body))
        }
      }
      steps++

      try {
        const codexStream = await egress.fetch(
          new Request('https://egress.internal/model', {
            body: JSON.stringify({
              input: [{ content: 'stream codex ' + swarm, role: 'user', type: 'message' }],
              model: Setup.flash,
              stream: true,
            }),
            headers: {
              'content-type': 'application/json',
              'x-nanocode-model': JSON.stringify({ authority: { account_id: 'swarm-' + swarm }, provider: 'codex' }),
            },
            method: 'POST',
          }),
        )
        if (!codexStream.ok) {
          fail('codex streaming', 'codex streaming returned HTTP ' + codexStream.status)
        } else {
          const sse = parseSseEvents(await codexStream.text())
          const names = sse.map((e) => e.event)
          if (!names.includes('response.created') || !names.includes('response.output_text.delta') || !names.includes('response.completed')) {
            fail('codex streaming', 'missing Responses SSE events: ' + JSON.stringify(names))
          }
        }
      } catch (error) {
        fail('codex streaming', 'codex streaming threw: ' + (error instanceof Error ? error.message : String(error)))
      }
      steps++
    }

    const errorCases: { mode: 'status-402' | 'status-429' | 'status-503'; provider: 'claude' | 'codex'; status: number }[] = [
      { mode: 'status-402', provider: 'claude', status: Limits.Http.paymentRequired },
      { mode: 'status-429', provider: 'claude', status: Limits.Http.tooMany },
      { mode: 'status-503', provider: 'claude', status: Limits.Http.unavailable },
      { mode: 'status-402', provider: 'codex', status: Limits.Http.paymentRequired },
      { mode: 'status-429', provider: 'codex', status: Limits.Http.tooMany },
      { mode: 'status-503', provider: 'codex', status: Limits.Http.unavailable },
    ]
    for (const check of errorCases) {
      boundlessMode = check.mode
      const res = await egress.fetch(
        new Request('https://egress.internal/model', {
          body: JSON.stringify(
            check.provider === 'codex'
              ? { input: [{ content: 'err test', role: 'user', type: 'message' }], model: Setup.flash, stream: false }
              : { max_tokens: 64, messages: [{ content: 'err test', role: 'user' }], model: Setup.fable, stream: false },
          ),
          headers: {
            'content-type': 'application/json',
            'x-nanocode-model': JSON.stringify({ authority: { account_id: 'swarm-' + swarmNames[0]! }, provider: check.provider }),
          },
          method: 'POST',
        }),
      )
      if (res.status !== check.status) {
        fail('boundless error propagation', check.provider + ' ' + check.mode + ' returned HTTP ' + res.status + ', want ' + check.status)
      }
      if (check.status === Limits.Http.tooMany && res.headers.get('retry-after') !== '7') {
        fail('boundless error propagation', '429 did not preserve retry-after header')
      }
      steps++
    }
    boundlessMode = 'normal'

    const primarySwarm = swarmNames[0]!
    const claudeSetup: Setup.Setup = {
      harness: 'claude',
      model: Setup.fable,
      most: '10',
      step: '1',
      steps: {},
      subagents: { harnesses: ['claude', 'codex'], models: [Setup.fable, Setup.flash] },
      template: 'cheap',
    }
    const created = await Runtime.agent(currentEnv, primarySwarm, {
      instructions: 'Be concise and verify every fact.',
      name: 'dst-lead-' + seed,
      setup: claudeSetup,
    })
    if (!created.ok) {
      fail('warm schema valid', 'Runtime.agent failed with HTTP ' + created.status + ': ' + created.detail)
    }
    steps++

    const agentId = created.ok ? created.value.id : 'agt_fallback_' + seed
    const instructed = await Runtime.instruct(currentEnv, primarySwarm, agentId, 'Updated swarm instructions for ' + seed)
    if (!instructed.ok) {
      fail('warm 204 handled', 'Runtime.instruct failed with HTTP ' + instructed.status + ': ' + instructed.detail)
    }
    steps++

    const turnId = 'turn-' + seed + '-1'
    const prompted = await Runtime.prompt(currentEnv, primarySwarm, agentId, {
      id: turnId,
      model: Setup.fable,
      project_instructions: 'Follow DST prompt instructions.',
      prompt: 'Reply with a short confirmation.',
      provider: 'claude',
      steer: false,
      subagents: true,
    })
    if (!prompted.ok) {
      fail('prompt request_id valid', 'Runtime.prompt failed with HTTP ' + prompted.status + ': ' + prompted.detail)
    }
    await flushWaitUntil(sessionsNs)
    steps++

    if (prompted.ok) {
      const report = await Runtime.turn(currentEnv, primarySwarm, agentId, turnId)
      if (!report.ok || report.value.status !== 'completed') {
        fail('turn completion', 'Runtime.turn did not complete: ' + JSON.stringify(report))
      } else if (!report.value.ok?.message?.includes('DST_OK_')) {
        fail('turn completion', 'Runtime.turn missing assistant reply: ' + JSON.stringify(report.value))
      }
      const evts = await Runtime.events(currentEnv, primarySwarm, agentId, 0)
      if (!evts.ok || evts.value.events.length === 0) {
        fail('gatelog events', 'Runtime.events returned empty or error: ' + JSON.stringify(evts))
      }
      const subs = await Runtime.subagents(currentEnv, primarySwarm, agentId)
      if (!subs.ok || !Array.isArray(subs.value)) {
        fail('subagents list', 'Runtime.subagents failed: ' + JSON.stringify(subs))
      }
      const spawnRes = await Runtime.spawn(currentEnv, primarySwarm, agentId, {
        budget_usd: 1,
        harness: 'claude',
        key: 'spawn-' + seed,
        model: Setup.fable,
        output_schema: null,
        role: 'worker',
        task: 'check',
      })
      if (spawnRes.ok || spawnRes.status !== Limits.Http.notAllowed) {
        fail('spawn route contract', 'Runtime.spawn expected HTTP 405 for dispatcher fallback, got ' + JSON.stringify(spawnRes))
      }
      const cancelled = await Runtime.cancel(currentEnv, primarySwarm, agentId, turnId)
      if (!cancelled.ok) {
        fail('turn cancel', 'Runtime.cancel failed: ' + JSON.stringify(cancelled))
      }
      steps += 4
    }

    const codexSwarm = swarmNames[1]!
    const codexAgent = await Runtime.agent(currentEnv, codexSwarm, {
      instructions: 'Codex agent instructions.',
      name: 'dst-codex-' + seed,
      setup: {
        harness: 'codex',
        model: Setup.flash,
        most: '5',
        step: '1',
        steps: {},
        subagents: { harnesses: ['codex'], models: [Setup.flash] },
        template: 'cheap',
      },
    })
    if (!codexAgent.ok) {
      fail('warm schema valid', 'Codex Runtime.agent failed: ' + codexAgent.detail)
    } else {
      const steerPrompt = await Runtime.prompt(currentEnv, codexSwarm, codexAgent.value.id, {
        model: Setup.flash,
        prompt: 'Verify codex turn without explicit id.',
        provider: 'codex',
        steer: false,
      })
      if (!steerPrompt.ok || !steerPrompt.value.request_id) {
        fail('prompt request_id valid', 'Codex Runtime.prompt without explicit id failed: ' + JSON.stringify(steerPrompt))
      }
      await flushWaitUntil(sessionsNs)
      if (steerPrompt.ok) {
        const codexTurn = await Runtime.turn(currentEnv, codexSwarm, codexAgent.value.id, steerPrompt.value.request_id)
        if (!codexTurn.ok || codexTurn.value.status !== 'completed') {
          fail('codex streaming', 'Codex real runtime turn did not complete: ' + JSON.stringify(codexTurn))
        }
      }
    }
    steps += 2

    const crashSwarm = swarmNames[2]!
    const idsBeforeCrashAgent = new Set(sessionsNs.ids())
    const crashAgent = await Runtime.agent(currentEnv, crashSwarm, {
      instructions: 'Crash recovery test agent.',
      name: 'dst-crash-' + seed,
      setup: claudeSetup,
    })
    if (!crashAgent.ok) {
      fail('crash recovery', 'Runtime.agent failed: ' + JSON.stringify(crashAgent))
    } else {
      const crashSessionId = crashAgent.value.id
      const crashTurnId = 'crash-turn-' + seed
      const doId = sessionsNs.ids().find((id) => !idsBeforeCrashAgent.has(id)) ?? 'swarm-' + crashSwarm + ':' + crashSessionId
      const stub = sessionsNs.namespace.get(sessionsNs.namespace.idFromName(doId)) as unknown as {
        begin(req: Record<string, unknown>): Promise<{ epoch: number; kind: string }>
        enqueueSteer(req: Record<string, unknown>): Promise<{ accepted: boolean; id?: number; running: boolean }>
        enqueueTurn(req: Record<string, unknown>): Promise<{ kind: string }>
      }
      const begun = await stub.begin({ active: true, request_id: crashTurnId, scope: 'owner' })
      const turnBody = JSON.stringify({
        model: Setup.fable,
        project_instructions: 'Crash recovery test agent.',
        prompt: 'Complete after DO crash and SELF alarm recovery.',
        provider: 'claude',
        request_id: crashTurnId,
        steer: false,
        subagents: true,
      })
      const enqueued = await stub.enqueueTurn({
        alarm_ms: 1000,
        bind: {
          authority: JSON.stringify({ account_id: 'swarm-' + crashSwarm, session_name: crashSessionId }),
          'claude_orchestration:owner': 'code_mode',
          'codex_orchestration:owner': 'code_mode',
          'executor:owner': '',
          'hand:owner': '',
          'model:owner': Setup.fable,
          'model_provider:owner': 'claude',
          'subagents:owner': 'true',
        },
        epoch: begun.epoch,
        input: turnBody,
        request_id: crashTurnId,
        scope: 'owner',
      })
      if (enqueued.kind !== 'queued') {
        fail('crash recovery', 'enqueueTurn did not queue: ' + JSON.stringify(enqueued))
      }
      const steerEnqueued = await stub.enqueueSteer({
        prompt: 'Priority steer queued before crash.',
        request_id: 'steer-' + seed,
        scope: 'owner',
      })
      if (!steerEnqueued.accepted) {
        fail('crash recovery', 'enqueueSteer did not accept: ' + JSON.stringify(steerEnqueued))
      }

      const preCrashAlarm = sessionsNs.alarmAt(doId)
      if (preCrashAlarm === null) {
        fail('crash recovery', 'AgentSession DO did not arm recovery alarm on enqueueTurn')
      }

      const callsBeforeCrash = boundlessCalls
      sessionsNs.crash(doId)
      selfDispatches.length = 0

      await sessionsNs.fireAlarm(doId)
      await flushWaitUntil(sessionsNs)

      const recoverDispatch = selfDispatches.find((entry) => entry.path.endsWith('/recover'))
      if (!recoverDispatch || recoverDispatch.status !== Limits.Http.ok) {
        fail('crash recovery', 'SELF /recover dispatch failed after DO crash: ' + JSON.stringify(selfDispatches))
      }

      const recoveredTurn = await Runtime.turn(currentEnv, crashSwarm, crashSessionId, crashTurnId)
      if (!recoveredTurn.ok || recoveredTurn.value.status !== 'completed') {
        fail('crash recovery', 'Turn did not complete after DO crash + SELF recovery: ' + JSON.stringify(recoveredTurn))
      }

      const callsAfterRecovery = boundlessCalls
      const replay = await Runtime.prompt(currentEnv, crashSwarm, crashSessionId, {
        id: crashTurnId,
        model: Setup.fable,
        project_instructions: 'Crash recovery test agent.',
        prompt: 'Complete after DO crash and SELF alarm recovery.',
        provider: 'claude',
        steer: false,
        subagents: true,
      })
      await flushWaitUntil(sessionsNs)
      if (!replay.ok) {
        fail('crash recovery', 'idempotent replay of completed turn failed: ' + JSON.stringify(replay))
      }
      if (boundlessCalls !== callsAfterRecovery || callsAfterRecovery <= callsBeforeCrash) {
        fail(
          'crash recovery',
          'turn execution count anomaly: before=' + callsBeforeCrash + ' afterRecovery=' + callsAfterRecovery + ' afterReplay=' + boundlessCalls,
        )
      }
      steps += 5
    }

    const channelScopes = [swarmNames[0]!, swarmNames[1]!]
    const channelModels = new Map<string, Map<string, unknown>>(channelScopes.map((scope) => [scope, new Map()]))
    const keyPool = ['ch:a', 'ch:b', 'ch:c', 'ch:d', 'ch:e']
    for (let op = 0; op < 60; op++) {
      const scope = random.pick(channelScopes)
      const model = channelModels.get(scope)!
      const store = Channels.store(currentEnv, scope)
      const key = random.pick(keyPool)
      const roll = random.next()
      if (roll < 0.35) {
        const value = { balance: random.int(1, 10_000), nonce: op, scope }
        await store.put(key, value)
        model.set(key, value)
      } else if (roll < 0.5) {
        await store.put(key, undefined)
        model.delete(key)
      } else if (roll < 0.7) {
        await store.delete(key)
        model.delete(key)
      } else if (roll < 0.85) {
        channelsNs.crash(scope)
      } else {
        const got = await store.get(key)
        const want = model.has(key) ? model.get(key) : null
        same('channels sqlite durability', 'channels[' + scope + '][' + key + ']', got, want)
      }
      steps++
    }
    channelsNs.crashAll()
    for (const scope of channelScopes) {
      const store = Channels.store(currentEnv, scope)
      const model = channelModels.get(scope)!
      for (const key of keyPool) {
        const got = await store.get(key)
        const want = model.has(key) ? model.get(key) : null
        same('channels sqlite durability', 'post-restart channels[' + scope + '][' + key + ']', got, want)
      }
      steps++
    }

    const modalOutage = Status.outage('modal' as never, true)
    if (!modalOutage.includes('Waiting on')) fail('legacy modal outage', modalOutage)
    const modalOn = Status.on('modal' as never)
    if (!modalOn) fail('legacy modal on', String(modalOn))
    const Phase = (await import('../../src/worker/Phase.ts')) as typeof import('../../src/worker/Phase.ts')
    const parsedModal = Phase.parse({
      at: 1,
      pause: { left: '0', provider: { message: 'spend limit', name: 'modal', spent: true, tries: 1 }, wake: null, why: 'money' },
      state: 'paused',
    })
    if (!parsedModal || parsedModal.state !== 'paused' || parsedModal.pause.why !== 'money' || parsedModal.pause.provider?.name !== 'e2b')
      fail('legacy modal phase', JSON.stringify(parsedModal))

    const Chain = (await import('../../src/worker/Chain.ts')) as typeof import('../../src/worker/Chain.ts')
    const machSwarm = 'mach-' + random.int(1000, 9999)
    const machSwarmAddr = await Wallet.address(currentEnv, machSwarm)
    if (!machSwarmAddr) fail('mach channel', 'failed to derive swarm address')
    else {
      const backerA = '0x2222222222222222222222222222222222222222' as `0x${string}`
      const backerB = '0x3333333333333333333333333333333333333333' as `0x${string}`
      const channelIdA = ('0x' + 'aa'.repeat(32)) as `0x${string}`
      const channelIdB = ('0x' + 'bb'.repeat(32)) as `0x${string}`
      const topicOpened = keccak256(toBytes('ChannelOpened(bytes32,address,address,address,address,address,bytes32,bytes32,uint96)'))
      const abiParams = parseAbiParameters('address operator, address token, address authorizedSigner, bytes32 salt, bytes32 expiringNonceHash, uint96 deposit')
      const makeLog = (
        channelId: `0x${string}`,
        payer: `0x${string}`,
        payee: `0x${string}`,
        operator: `0x${string}`,
        token: `0x${string}`,
        authorizedSigner: `0x${string}`,
        deposit: bigint,
      ) => ({
        address: Chain.escrow,
        data: encodeAbiParameters(abiParams, [
          operator,
          token,
          authorizedSigner,
          ('0x' + '11'.repeat(32)) as `0x${string}`,
          ('0x' + '00'.repeat(32)) as `0x${string}`,
          deposit,
        ]),
        logIndex: '0x0',
        topics: [topicOpened, channelId, pad(payer, { size: 32 }), pad(payee, { size: 32 })],
      })
      const receipts = new Map<string, { logs: ReturnType<typeof makeLog>[]; status: string }>([
        [
          '0x' + 'a1'.repeat(32),
          { logs: [makeLog(channelIdA, backerA, Chain.boundlessPayee, Chain.boundlessOperator, Chain.mach.address, machSwarmAddr, 1_000_000n)], status: '0x1' },
        ],
        [
          '0x' + 'a2'.repeat(32),
          { logs: [makeLog(channelIdB, backerB, Chain.boundlessPayee, Chain.boundlessOperator, Chain.mach.address, machSwarmAddr, 2_000_000n)], status: '0x1' },
        ],
        [
          '0x' + 'b1'.repeat(32),
          { logs: [makeLog(channelIdA, backerA, Chain.boundlessPayee, Chain.boundlessOperator, Chain.mach.address, backerB, 1_000_000n)], status: '0x1' },
        ],
        [
          '0x' + 'b2'.repeat(32),
          { logs: [makeLog(channelIdA, backerA, backerB, Chain.boundlessOperator, Chain.mach.address, machSwarmAddr, 1_000_000n)], status: '0x1' },
        ],
        [
          '0x' + 'b3'.repeat(32),
          { logs: [makeLog(channelIdA, backerA, Chain.boundlessPayee, backerB, Chain.mach.address, machSwarmAddr, 1_000_000n)], status: '0x1' },
        ],
      ])
      const depositRows: { amount_micro: string; hash: string; log_idx: number; swarm: string }[] = []
      const fakeDb = {
        async batch(stmts: { run: () => Promise<void> }[]) {
          await Promise.all(stmts.map((st) => st.run()))
          return []
        },
        prepare(sql: string) {
          return {
            bind(...args: unknown[]) {
              return {
                async all() {
                  if (sql.includes('SELECT log_idx FROM swarm_deposits')) {
                    const h = String(args[0])
                    return { results: depositRows.filter((r) => r.hash === h).map((r) => ({ log_idx: r.log_idx })) }
                  }
                  if (sql.includes('SELECT amount_micro FROM swarm_deposits')) {
                    const sw = String(args[0])
                    return { results: depositRows.filter((r) => r.swarm === sw).map((r) => ({ amount_micro: r.amount_micro })) }
                  }
                  return { results: [] }
                },
                async first() {
                  if (sql.includes('SUM(CAST(amount_micro')) {
                    const sw = String(args[0])
                    const total = depositRows.filter((r) => r.swarm === sw).reduce((acc, r) => acc + BigInt(r.amount_micro), 0n)
                    return { total: String(total) }
                  }
                  return null
                },
                async run() {
                  if (sql.includes('INSERT OR IGNORE INTO swarm_deposits')) {
                    const hash = String(args[0])
                    const logIdx = Number(args[1])
                    if (!depositRows.some((r) => r.hash === hash && r.log_idx === logIdx)) {
                      depositRows.push({ amount_micro: String(args[5]), hash, log_idx: logIdx, swarm: String(args[2]) })
                    }
                  }
                },
              }
            },
          }
        },
      }
      const prevFetch = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (url === 'https://rpc.tempo.test') {
          const body = JSON.parse(String(init?.body ?? '{}')) as
            { id?: number; method?: string; params?: string[] } | { id?: number; method?: string; params?: string[] }[]
          if (Array.isArray(body)) return Response.json(body.map((item) => ({ id: item.id ?? 1, jsonrpc: '2.0', result: '0x0' })))
          if (body.method === 'eth_call') return Response.json({ id: body.id ?? 1, jsonrpc: '2.0', result: '0x0' })
          if (body.method === 'eth_getTransactionReceipt') {
            const hash = String(body.params?.[0] ?? '')
            return Response.json({ id: body.id ?? 1, jsonrpc: '2.0', result: receipts.get(hash) ?? null })
          }
        }
        return prevFetch(input, init)
      }) as typeof globalThis.fetch
      try {
        const machEnv = { ...currentEnv, DB: fakeDb, TEMPO_RPC: 'https://rpc.tempo.test' } as unknown as Cloudflare.Env
        const badSwarm = machSwarm + '-auth'
        const badSigner = await Wallet.credited(machEnv, badSwarm, '0x' + 'b1'.repeat(32))
        if (badSigner.ok) fail('mach channel auth', 'accepted ChannelOpened with wrong authorizedSigner')
        const badPayee = await Wallet.credited(machEnv, badSwarm, '0x' + 'b2'.repeat(32))
        if (badPayee.ok) fail('mach channel auth', 'accepted ChannelOpened with wrong payee')
        const badOp = await Wallet.credited(machEnv, badSwarm, '0x' + 'b3'.repeat(32))
        if (badOp.ok) fail('mach channel auth', 'accepted ChannelOpened with wrong operator')

        const credited1 = await Wallet.credited(machEnv, machSwarm, '0x' + 'a1'.repeat(32))
        if (!credited1.ok || !credited1.value.created || credited1.value.credit.left !== '1.000000') {
          fail('mach channel credit', 'expected 1.000000 MACH channel credit, got ' + JSON.stringify(credited1))
        }
        const plan = await Boundless.selectPayment(machEnv, machSwarm)
        if (!plan || !plan.mach || plan.currencies[0]?.toLowerCase() !== Chain.mach.address.toLowerCase()) {
          fail(
            'mach channel spend',
            'Boundless.selectPayment did not select MACH channel: ' + JSON.stringify(plan ? { currencies: plan.currencies, mach: plan.mach } : null),
          )
        } else {
          const planAddr = typeof plan.account === 'string' ? plan.account : plan.account?.address
          if (planAddr?.toLowerCase() !== backerA.toLowerCase()) {
            fail('mach channel spend', 'delegated payer mismatch: ' + planAddr)
          }
          const scope = machSwarm + ':boundless'
          const stub = (
            machEnv as unknown as {
              CHANNELS: {
                get(id: unknown): { del(k: string): Promise<void>; get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void> }
                idFromName(n: string): unknown
              }
            }
          ).CHANNELS.get((machEnv as unknown as { CHANNELS: { idFromName(n: string): unknown } }).CHANNELS.idFromName(scope))
          const channelStore = createJsonChannelStore({
            delete: async (k) => stub.del(k),
            get: async (k) => (await stub.get(k)) ?? undefined,
            set: async (k, v) => stub.put(k, v),
          })
          const reqObj = {
            amount: '7921',
            currency: Chain.mach.address,
            methodDetails: {
              chainId: Chain.chain.id,
              escrowContract: Chain.escrow,
              feeToken: Chain.tokens.usdce.address,
              operator: Chain.boundlessOperator,
              sessionProtocol: 'v2',
            },
            recipient: Chain.boundlessPayee,
            suggestedDeposit: '1000000',
            unitType: 'request',
          }
          const b64 = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url')
          let gotAuth = ''
          const mock402: typeof fetch = async (input, init) => {
            const auth = (input instanceof Request ? input.headers : new Headers(init?.headers)).get('authorization')
            if (!auth) {
              return new Response('payment required', {
                headers: {
                  'www-authenticate':
                    'Payment id="chal-mach", realm="boundless.test", method="tempo", intent="session", request="' +
                    b64(reqObj) +
                    '", expires="2099-01-01T00:00:00.000Z"',
                },
                status: 402,
              })
            }
            gotAuth = auth
            return Response.json({ ok: true })
          }
          const mppxClient = Mppx.create({
            fetch: mock402,
            methods: [tempo({ account: plan.account, channelStore, currencies: plan.currencies, ...(plan.maxDeposit ? { maxDeposit: plan.maxDeposit } : {}) })],
            polyfill: false,
          })
          const paidRes = await mppxClient.fetch('https://boundless.test/mpp/v1/chat/completions', {
            body: '{}',
            headers: { 'content-type': 'application/json' },
            method: 'POST',
          })
          if (paidRes.status !== 200 || !gotAuth) fail('mach channel spend', 'mppx voucher payment failed: status=' + paidRes.status)
          const cred = Credential.deserialize(gotAuth) as {
            payload?: { action?: string; cumulativeAmount?: string; descriptor?: { authorizedSigner?: string } }
          }
          if (
            cred.payload?.action !== 'voucher' ||
            cred.payload?.cumulativeAmount !== '7921' ||
            cred.payload?.descriptor?.authorizedSigner?.toLowerCase() !== machSwarmAddr.toLowerCase()
          ) {
            fail('mach channel spend', 'unexpected voucher payload: ' + JSON.stringify(cred.payload))
          }
          const replayed = await Wallet.credited(machEnv, machSwarm, '0x' + 'a1'.repeat(32))
          if (!replayed.ok || replayed.value.created || replayed.value.credit.spent !== '0.007921') {
            fail('mach channel credit', 'replay clobbered channel cumulative spend: ' + JSON.stringify(replayed))
          }
          const credited2 = await Wallet.credited(machEnv, machSwarm, '0x' + 'a2'.repeat(32))
          if (!credited2.ok || !credited2.value.created || credited2.value.credit.left !== '2.992079') {
            fail('mach channel credit', 'second MACH channel not stacked cleanly: ' + JSON.stringify(credited2))
          }
        }
        steps += 6
      } finally {
        globalThis.fetch = prevFetch
      }
    }
    return { steps, violations }
  } finally {
    restoreGuard()
    globalThis.fetch = originalFetch
    crypto.subtle.sign = originalSign
    unpin()
  }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = {
  'internalized-agent': internalizedAgent,
}

function guardCanary(name: string, target: GuardTarget, flag: string, invariant: string): Canary {
  return {
    flip: () => {
      activeGuard.target = target
      activeGuard.flag = flag
      return () => {
        activeGuard.target = null
        activeGuard.flag = ''
      }
    },
    invariant,
    name,
    scenario: 'internalized-agent',
    seeds: ['1', '2', '3'],
  }
}

export const canaries: Canary[] = [
  guardCanary('internalized.warm-schema', 'Runtime', 'warmSchema', 'warm schema valid'),
  guardCanary('internalized.warm-nocontent', 'Runtime', 'warmNoContent', 'warm 204 handled'),
  guardCanary('internalized.prompt-request-id', 'Runtime', 'promptRequestId', 'prompt request_id valid'),
  guardCanary('internalized.boundless-warm', 'Boundless', 'warmEndpoint', 'warm schema valid'),
  guardCanary('internalized.codex-stream', 'Boundless', 'codexStream', 'codex streaming'),
  guardCanary('internalized.egress-payer', 'Boundless', 'egressPayer', 'egress per-swarm payer'),
  guardCanary('internalized.self-route', 'Index', 'routeSessions', 'crash recovery'),
  guardCanary('internalized.durable-subagents', 'NanocodeApp', 'durableSubagents', 'durable subagents config'),
  guardCanary('internalized.wallet-isolation', 'Wallet', 'swarmIsolation', 'wallet swarm isolation'),
  guardCanary('internalized.channels-delete', 'Channels', 'deleteClears', 'channels sqlite durability'),
  guardCanary('internalized.mach-channel-auth', 'Wallet', 'machChannelAuth', 'mach channel auth'),
  guardCanary('internalized.mach-channel-spend', 'Boundless', 'machChannel', 'mach channel spend'),
]
