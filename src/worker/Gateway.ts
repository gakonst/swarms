import type { OwnAi, Plan, SignIn } from '../shared/Api.ts'
import * as Credit from '../shared/Credit.ts'
import * as Setup from '../shared/Setup.ts'
import { redact } from '../shared/Trail.ts'
import * as Clock from './Clock.ts'
import * as Edge from './Edge.ts'
import * as Filled from './Filled.ts'
import * as Timing from './Timing.ts'
import * as Limits from '../shared/Limits.ts'
import * as Key from './machines/Key.ts'

export type Result<value> = { ok: true; value: value } | { detail: string; ok: false; status: number }

export type Report = {
  error?: { message?: string } | string
  ok?: { message?: string }
  request_id: string
  spent_usd?: number
  status: string
}

export type Event = {
  event?: {
    event?: { payload?: Record<string, unknown>; type?: string }
    source?: string
    type?: string
    root_session_id?: string
    update?: unknown
  }
  created_at?: number
  request_id?: string
  seq: number
}

export type Page = { events: Event[]; has_more: boolean; next_cursor: number }

export type Listed = { connected: boolean; name: string } & Record<string, unknown>

export type Hands = { hands: Listed[] }

export type Minted = { command: string; short: string; tab?: string; token: string; url: string }

export type Commit = { date?: string | null; message: string; parents?: string[]; sha: string }

export type Standing = { deposited: string; left: string; spent: string }

export type Deposit = { amount: string; from: `0x${string}`; log: number; tag: `0x${string}`; token: 'mach' | 'ousd' | 'pathusd' | 'usdce' }

export type Credited = Deposit & { created_at: number; hash: `0x${string}` }

export type Subagent = {
  agent_id: number
  budget_usd?: number
  parent_agent_id: number | null
  result?: string
  role: string
  spent_usd?: number
  status: { error?: string; state: string }
  task: string
}

type Raw = {
  agent_id: number
  budget_usd?: number
  last_output?: unknown
  parent_agent_id: number | null
  role: string
  spent_usd?: number
  status: { error?: string; output?: unknown; state: string }
  task: string
}

type Init = { app?: string; body?: unknown; key?: string; method?: string; open?: boolean }

export function call(env: Cloudflare.Env, path: string, init: RequestInit = {}) {
  const request = Timing.traced(new Request(env.GATEWAY_URL + path, init))
  return 'GATEWAY' in env && env.GATEWAY ? env.GATEWAY.fetch(request) : fetch(request)
}

export function app(swarm: string) {
  return Credit.app(swarm)
}

async function send<value>(env: Cloudflare.Env, path: string, init: Init = {}): Promise<Result<value>> {
  const headers = new Headers({ accept: 'application/json', ...(init.open ? {} : { authorization: 'Bearer ' + (init.key ?? (await key(env))) }) })
  if (init.body !== undefined) headers.set('content-type', 'application/json')
  if (init.app) headers.set('gateway-app', init.app)

  const answered = await Timing.span(
    'gw.' + Timing.label(path),
    call(env, path, {
      body: init.body === undefined ? null : JSON.stringify(init.body),
      headers,
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      signal: AbortSignal.timeout(Clock.gatewayMs),
    }).then(async (response) => [response, await response.text()] as const),
  ).catch((error: unknown) => ({ detail: String(error), ok: false as const, status: Limits.Http.unavailable }))
  if ('ok' in answered) return answered
  const [response, text] = answered
  const parsed = (() => {
    try {
      return JSON.parse(text) as Record<string, unknown>
    } catch {
      return undefined
    }
  })()
  if (!response.ok)
    return {
      detail: String(parsed?.['detail'] ?? parsed?.['error'] ?? text.slice(0, Limits.Gateway.detailChars)),
      ok: false,
      status: response.status,
    }

  return { ok: true, value: parsed as value }
}

export async function key(env: Cloudflare.Env) {
  return (await Filled.secret(env, 'SWARMS_GATEWAY_KEY')) ?? ''
}

export function me(env: Cloudflare.Env) {
  return send<{ wallet: `0x${string}` }>(env, '/api/keys/me')
}

let operator: string | undefined

const operatorSeconds = Limits.Gateway.operatorSeconds

async function fingerprint(secret: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)))
  return Array.from(digest.subarray(0, Limits.Gateway.keyBytes), (byte) => byte.toString(Limits.Hex.radix).padStart(2, '0')).join('')
}

export async function wallet(env: Cloudflare.Env) {
  if (operator) return operator
  const known = await fingerprint(await key(env))
    .then((key) =>
      Edge.cached(
        env,
        `operator/${key}`,
        operatorSeconds,
        async () => {
          const result = await me(env)
          if (!result.ok) throw new Error(result.detail)
          return result.value.wallet.toLowerCase()
        },
        Limits.Gateway.operatorStaleSeconds,
      ),
    )
    .catch(() => me(env).then((result) => (result.ok ? result.value.wallet.toLowerCase() : undefined)))
  if (known) operator = known
  return known
}

let pricing: { at: number; value: Map<string, Setup.Price> } | undefined

export const guards = { direct: true, probe: true }

export async function prices(env: Cloudflare.Env) {
  if (pricing && Date.now() - pricing.at < Limits.Gateway.pricingMs) return pricing.value
  const listed = await Edge.cached(
    env,
    `prices/${encodeURIComponent(env.GATEWAY_URL)}`,
    Limits.Gateway.pricesFreshSeconds,
    async () => {
      const found = await Clock.within(models(env), Limits.Gateway.pricesWaitMs)
      if (!found?.length) throw new Error('The gateway listed no model prices')
      return found
    },
    Limits.Gateway.pricesStaleSeconds,
  ).catch(() => undefined)
  if (listed?.length) pricing = { at: Date.now(), value: new Map(listed.map((price) => [price.id, price])) }
  return pricing?.value
}

async function models(env: Cloudflare.Env) {
  const response = await call(env, '/v1/models')
  if (!response.ok) return undefined
  const listed = (await response.json()) as {
    data?: { capabilities?: { tools?: boolean }; id: string; kind?: string; pricing?: { cached?: number; input?: number; output?: number } }[]
  }
  const found: Setup.Price[] = []
  for (const model of listed.data ?? []) {
    const price = model.pricing
    if (model.kind !== 'generate' || model.capabilities?.tools === false || price?.input === undefined || price.output === undefined) continue
    if (guards.direct && Setup.direct(model.id)) continue
    found.push({ cached: price.cached ?? price.input, id: model.id, input: price.input, output: price.output })
  }
  return found
}

export function credit(env: Cloudflare.Env, swarm: string) {
  return send<Standing>(env, '/api/keys/credit', { app: app(swarm) })
}

export function credited(env: Cloudflare.Env, swarm: string, hash: string) {
  return send<{ created: boolean; credit: Standing; deposits: Deposit[] }>(env, '/api/keys/credit', { app: app(swarm), body: { hash } })
}

export function deposits(env: Cloudflare.Env, swarm: string) {
  return send<{ deposits: Credited[] }>(env, '/api/keys/credit/deposits', { app: app(swarm) })
}

export type Backing = {
  backer: `0x${string}`
  createdAt: number
  ended: boolean
  expiresAt: number | null
  key: `0x${string}`
  left: string
  limit: string
  spent: string
  tag: string | null
  token: string | null
}

export function backings(env: Cloudflare.Env, swarm: string) {
  return send<{ backings: Backing[]; left: string; spent: string }>(env, '/api/keys/backings', { app: app(swarm) })
}

export type Teammate = { budget: number | string | null; limit: number | string | null; member: `0x${string}`; role: 'admin' | 'member' }

export function team(env: Cloudflare.Env, name: string) {
  return send<{ address: `0x${string}` }>(env, '/v1/teams/create', { body: { name } })
}

export function disband(env: Cloudflare.Env, team: string) {
  return send<unknown>(env, '/v1/teams/delete', { body: { team } })
}

export function teammates(env: Cloudflare.Env, team: string) {
  return send<{ memberBudget: number | string | null; members: Teammate[] }>(env, '/v1/teams/members', { body: { team } })
}

export function enlist(env: Cloudflare.Env, team: string, input: { budget?: number | null; member: string; role: 'admin' | 'member' }) {
  return send<unknown>(env, '/v1/teams/add', { body: { ...input, team } })
}

export function dismiss(env: Cloudflare.Env, team: string, member: string) {
  return send<{ removed: boolean }>(env, '/v1/teams/remove', { body: { member, team } })
}

export function allowance(env: Cloudflare.Env, team: string, memberBudget: number | null) {
  return send<unknown>(env, '/v1/teams/update', { body: { memberBudget, team } })
}

export function agent(env: Cloudflare.Env, swarm: string, input: { instructions: string; name: string; setup?: Setup.Setup | null }) {
  const setup = input.setup
  return send<{ id: string }>(env, '/v1/agents', {
    app: app(swarm),
    body: {
      name: input.name,
      payer: 'backers',
      instructions: input.instructions,
      ...(setup ? { harness: setup.harness, model: setup.model, ...(setup.subagents ? { subagents: setup.subagents } : {}) } : {}),
    },
  })
}

export function instruct(env: Cloudflare.Env, swarm: string, agent: string, instructions: string) {
  return send<unknown>(env, `/v1/agents/${agent}`, { app: app(swarm), body: { instructions }, method: 'PATCH' })
}

export function fund(env: Cloudflare.Env, swarm: string, agent: string) {
  return send<unknown>(env, `/v1/agents/${agent}`, { app: app(swarm), body: { payer: 'backers' }, method: 'PATCH' })
}

export function prompt(env: Cloudflare.Env, swarm: string, agent: string, input: { credentials?: string; id?: string; prompt: string; steer: boolean }) {
  return send<{ request_id: string; status: string }>(env, `/v1/agents/${agent}/turns`, { app: app(swarm), body: input })
}

export function subject(rider: string) {
  return 'rider:' + rider.toLowerCase()
}

function credentials(rider: string) {
  return '/v1/credentials/' + encodeURIComponent(subject(rider))
}

export function credentialed(env: Cloudflare.Env) {
  return Edge.cached(
    env,
    `credentialed/${encodeURIComponent(env.GATEWAY_URL)}`,
    Limits.Gateway.credentialedSeconds,
    async () => {
      const answered = await send<unknown>(env, credentials('0x0000000000000000000000000000000000000000'), { open: true })
      if (!answered.ok && answered.status >= Limits.Http.failed) throw new Error(answered.detail)
      return answered.ok || answered.status !== Limits.Http.missing || !/^No route/.test(answered.detail)
    },
    Limits.Gateway.credentialedStaleSeconds,
  ).catch(() => false)
}

export async function ai(env: Cloudflare.Env, rider: string): Promise<Result<OwnAi>> {
  const answered = await send<unknown>(env, credentials(rider))
  return answered.ok ? Key.ownAi(answered.value) : answered
}

export function attach(env: Cloudflare.Env, rider: string, provider: 'anthropic' | 'openai', key: string) {
  return send<{ added_at: number; hint: string; provider: string }>(env, credentials(rider) + '/keys/' + provider, { body: { key }, method: 'PUT' })
}

export function unattach(env: Cloudflare.Env, rider: string, provider: 'anthropic' | 'openai') {
  return send<{ deleted: boolean }>(env, credentials(rider) + '/keys/' + provider, { method: 'DELETE' })
}

export async function signIn(env: Cloudflare.Env, rider: string, plan: Plan): Promise<Result<SignIn>> {
  const answered = await send<unknown>(env, credentials(rider) + '/plans/' + plan, { body: {} })
  return answered.ok ? Key.signIn(answered.value) : answered
}

export function signedIn(env: Cloudflare.Env, rider: string, plan: Plan, code: string) {
  return send<{ state: string }>(env, credentials(rider) + '/plans/' + plan + '/complete', { body: { code } })
}

export function signOut(env: Cloudflare.Env, rider: string, plan: Plan) {
  return send<{ deleted: boolean }>(env, credentials(rider) + '/plans/' + plan, { method: 'DELETE' })
}

export function complete(env: Cloudflare.Env, body: { max_tokens: number; messages: { content: string; role: string }[]; model: string }) {
  return send<{ choices?: { message?: { content?: string | null } }[] }>(env, '/v1/chat/completions', { body })
}

export function side(env: Cloudflare.Env, swarm: string, agent: string, question: string) {
  return send<{ text: string; usage?: { estimated_cost?: { total_usd?: number } } }>(env, `/v1/agents/${agent}/side_question`, {
    app: app(swarm),
    body: { question },
  })
}

export async function subagents(env: Cloudflare.Env, swarm: string, agent: string): Promise<Result<Subagent[]>> {
  const listed = await send<{ agents: Raw[] }>(env, `/v1/agents/${agent}/subagents`, { app: app(swarm) })
  if (!listed.ok) return listed
  return { ok: true, value: listed.value.agents.map(subagent) }
}

export function subagent(raw: Raw): Subagent {
  const output = rendered(raw.status.output ?? raw.last_output)
  const result = output === undefined ? undefined : redact(output)
  return {
    agent_id: raw.agent_id,
    ...(raw.budget_usd === undefined ? {} : { budget_usd: raw.budget_usd }),
    parent_agent_id: raw.parent_agent_id,
    ...(result ? { result } : {}),
    role: raw.role,
    ...(raw.spent_usd === undefined ? {} : { spent_usd: raw.spent_usd }),
    status: { ...(raw.status.error ? { error: raw.status.error } : {}), state: raw.status.state },
    task: redact(raw.task),
  }
}

function rendered(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return value
  if (typeof value === 'object' && !Array.isArray(value)) {
    const texts = Object.values(value).filter((item): item is string => typeof item === 'string')
    if (texts.length && texts.length === Object.keys(value).length) return texts.join('\n\n')
  }
  return JSON.stringify(value, null, 2)
}

export type Spawn = { budget_usd: number; harness: string; model: string; output_schema: unknown; role: string; task: string }

export type Keyed = Spawn & { key: string }

export async function spawn(env: Cloudflare.Env, swarm: string, agent: string, input: Keyed): Promise<Result<Subagent>> {
  const made = await send<{ agent: Raw; created: boolean }>(env, `/v1/agents/${agent}/subagents`, { app: app(swarm), body: input })
  return made.ok ? { ok: true, value: subagent(made.value.agent) } : made
}

export function budget(env: Cloudflare.Env, swarm: string, agent: string, subagent: number, usd: number | null) {
  return send<{ agent: Raw }>(env, `/v1/agents/${agent}/subagents/${subagent}/budget`, { app: app(swarm), body: { budget_usd: usd } })
}

export function tell(env: Cloudflare.Env, swarm: string, agent: string, subagent: number, message: string, priority: 'deferred' | 'urgent' = 'deferred') {
  return send<{ disposition: string }>(env, `/v1/agents/${agent}/subagents/${subagent}/messages`, { app: app(swarm), body: { message, priority } })
}

export function close(env: Cloudflare.Env, swarm: string, agent: string, subagent: number) {
  return send<{ agents: Raw[] }>(env, `/v1/agents/${agent}/subagents/${subagent}/close`, { app: app(swarm), method: 'POST' })
}

export function ask(env: Cloudflare.Env, swarm: string, agent: string, subagent: number, question: string) {
  return send<{ text: string }>(env, `/v1/agents/${agent}/subagents/${subagent}/side_question`, { app: app(swarm), body: { question } })
}

export function cancel(env: Cloudflare.Env, swarm: string, agent: string, turn: string) {
  return send<Report>(env, `/v1/agents/${agent}/turns/${turn}/cancel`, { app: app(swarm), method: 'POST' })
}

export function turn(env: Cloudflare.Env, swarm: string, agent: string, turn: string) {
  return send<Report>(env, `/v1/agents/${agent}/turns/${turn}`, { app: app(swarm) })
}

export function events(env: Cloudflare.Env, swarm: string, agent: string, after: number) {
  return send<Page>(env, `/v1/agents/${agent}/events?after=${after}&limit=128`, { app: app(swarm) })
}

type Stored = { key: string; public: boolean }

export function values(env: Cloudflare.Env, swarm: string, cursor: string | null) {
  return send<{ cursor: string | null; entries: Stored[] }>(env, '/v1/kv/list', {
    app: app(swarm),
    body: { limit: Limits.Gateway.listPage, prefix: '', ...(cursor ? { cursor } : {}) },
  })
}

export function objects(env: Cloudflare.Env, swarm: string, cursor: string | null) {
  return send<{ cursor: string | null; objects: Stored[] }>(env, '/v1/bucket/list', {
    app: app(swarm),
    body: { limit: Limits.Gateway.listPage, prefix: '', ...(cursor ? { cursor } : {}) },
  })
}

export function repos(env: Cloudflare.Env, swarm: string) {
  return send<{ repos: { name: string; public: boolean }[] }>(env, '/v1/git/list', { app: app(swarm), body: {} })
}

export function reveal(env: Cloudflare.Env, swarm: string, kind: 'bucket' | 'git' | 'kv', name: string) {
  return send<unknown>(env, `/v1/${kind}/visibility`, { app: app(swarm), body: kind === 'git' ? { name, public: true } : { key: name, public: true } })
}

export function sandboxes(env: Cloudflare.Env, swarm: string) {
  return send<{ sandboxes: { hand?: string | null; sandboxId: string; status: string }[] }>(env, '/v1/compute/list', {
    app: app(swarm),
    body: {},
  })
}

export type Logged = { before: string | null; entries: { at: number; stream: string; text: string }[]; provider?: string; sandboxId: string }

export function output(env: Cloudflare.Env, swarm: string, sandboxId: string, input: { before?: string | undefined; limit: number }) {
  return send<Logged>(env, '/v1/compute/output', {
    app: app(swarm),
    body: { limit: input.limit, sandboxId, stream: 'all', ...(input.before ? { before: input.before } : {}) },
  })
}

export async function tail(env: Cloudflare.Env, swarm: string, sandboxId: string, logPath: string, offset: number, signal: AbortSignal) {
  return call(env, '/v1/compute/logs', {
    body: JSON.stringify({ logPath, offset, sandboxId }),
    headers: { accept: 'application/x-ndjson', authorization: 'Bearer ' + (await key(env)), 'content-type': 'application/json', 'gateway-app': app(swarm) },
    method: 'POST',
    signal,
  })
}

export async function event(env: Cloudflare.Env, swarm: string, agent: string, seq: number, limit = 1) {
  return send<Page>(env, `/v1/agents/${agent}/events?after=${seq - 1}&limit=${limit}`, { app: app(swarm) })
}

export async function probe(env: Cloudflare.Env, swarm: string, provider: 'e2b' | 'modal') {
  const seconds = Limits.Provider.probeSeconds
  const target = guards.probe ? provider : 'modal'
  const body =
    target === 'modal'
      ? { cpu: Limits.Provider.probeCpu, lease: seconds, memory: Limits.Provider.probeMemory, provider: target, timeout: seconds }
      : { lease: seconds, provider: target, timeout: seconds }
  const made = await send<{ sandboxId: string }>(env, '/v1/compute/create', { app: app(swarm), body })
  if (made.ok) await terminate(env, swarm, made.value.sandboxId)
  return made
}

export function terminate(env: Cloudflare.Env, swarm: string, sandboxId: string) {
  return send<unknown>(env, '/v1/compute/terminate', { app: app(swarm), body: { sandboxId } })
}

export async function stream(env: Cloudflare.Env, swarm: string, agent: string, after: number, signal: AbortSignal) {
  return call(env, `/v1/agents/${agent}/events?after=${after}&live=1`, {
    headers: { accept: 'text/event-stream', authorization: 'Bearer ' + (await key(env)), 'gateway-app': app(swarm) },
    signal,
  })
}

export function hands(env: Cloudflare.Env, swarm: string) {
  return send<Hands>(env, '/v1/hands', { app: app(swarm) })
}

export function hand(env: Cloudflare.Env, swarm: string, name: string) {
  return send<Minted>(env, `/v1/hands?name=${encodeURIComponent(name)}`, { app: app(swarm), method: 'POST' })
}

export function cap(env: Cloudflare.Env, swarm: string, name: string, usd: number) {
  return send<unknown>(env, `/v1/hands/${encodeURIComponent(name)}/cap`, { app: app(swarm), body: { usd } })
}

export function detach(env: Cloudflare.Env, swarm: string, name: string) {
  return send<{ disconnected: boolean }>(env, `/v1/hands/${encodeURIComponent(name)}`, { app: app(swarm), method: 'DELETE' })
}

export async function code<value>(env: Cloudflare.Env, owner: string, swarm: string, path: string) {
  return Timing.span(
    'gw.p.git',
    call(env, `/p/${owner}/${app(swarm)}/git${path}`, { headers: { accept: 'application/json' } }).then((response) =>
      response.ok ? (response.json() as Promise<value>) : undefined,
    ),
  )
}
