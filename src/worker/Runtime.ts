import type { OwnAi, Plan, SignIn } from '../shared/Api.ts'
import * as Boundless from './Boundless.ts'
import * as E2b from './E2b.ts'
import * as Limits from '../shared/Limits.ts'
import * as Key from './machines/Key.ts'
import * as Setup from '../shared/Setup.ts'
import * as Shelf from './Shelf.ts'
import { redact } from '../shared/Trail.ts'
import * as Wallet from './Wallet.ts'

export type { Backing, Credited, Deposit, Result, Standing, Teammate } from './Wallet.ts'
export type { Commit } from './Shelf.ts'
export type { Logged } from './E2b.ts'

export type Report = {
  error?: { message?: string } | string
  ok?: { message?: string }
  request_id: string
  spent_usd?: number
  status: string
}

export type Event = {
  created_at?: number
  event?: {
    event?: { payload?: Record<string, unknown>; type?: string }
    root_session_id?: string
    source?: string
    type?: string
    update?: unknown
  }
  request_id?: string
  seq: number
}

export type Page = { events: Event[]; has_more: boolean; next_cursor: number }

export type Listed = { connected: boolean; name: string } & Record<string, unknown>

export type Hands = { hands: Listed[] }

export type Minted = { command: string; short: string; tab?: string; token: string; url: string }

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

export type Spawn = { budget_usd: number; harness: string; model: string; output_schema: unknown; role: string; task: string }

export type Keyed = Spawn & { key: string }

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

type RuntimeEnv = Cloudflare.Env & {
  HAND_RELAYS?: DurableObjectNamespace
  PLANS?: DurableObjectNamespace
  RUNTIME_FETCH?: { fetch(request: Request): Promise<Response> }
  SESSIONS: DurableObjectNamespace
}

export const guards = { direct: true, executionContext: true, probe: true, promptRequestId: true, warmNoContent: true, warmSchema: true }

async function executionContext(): Promise<ExecutionContext | undefined> {
  if (!guards.executionContext) return undefined
  const workers = await import('cloudflare:workers').catch(() => undefined)
  const schedule = workers?.waitUntil
  return {
    passThroughOnException() {},
    props: {},
    waitUntil(promise: Promise<unknown>) {
      if (schedule) {
        try {
          schedule(promise)
          return
        } catch {
          void promise.catch(() => undefined)
          return
        }
      }
      void promise.catch(() => undefined)
    },
  } as unknown as ExecutionContext
}

async function nanocodeFetch(request: Request, env: Cloudflare.Env) {
  const [{ runtime }, ctx] = await Promise.all([import('./NanocodeApp.ts'), executionContext()])
  return runtime.fetch(request, env as never, ctx)
}

export function app(swarm: string) {
  return 'swarm-' + swarm
}

export function subject(rider: string) {
  return 'rider:' + rider.toLowerCase()
}

function mocked(env: Cloudflare.Env) {
  return (env as unknown as { RUNTIME_FETCH?: { fetch(request: Request): Promise<Response> } }).RUNTIME_FETCH
}

async function dispatch(env: Cloudflare.Env, swarm: string, path: string, init: RequestInit = {}): Promise<Response> {
  const hook = mocked(env)
  const headers = new Headers(init.headers)
  headers.set('x-swarm-scope', app(swarm))
  headers.set('gateway-app', app(swarm))
  try {
    if (hook) return await hook.fetch(new Request('https://runtime.internal' + path, { ...init, headers }))
    return await nanocodeFetch(new Request('https://runtime.internal' + path, { ...init, headers }), env)
  } catch (error) {
    return Response.json({ detail: error instanceof Error ? error.message : String(error) }, { status: Limits.Http.upstream })
  }
}

async function detail(response: Response) {
  const text = await response.text()
  try {
    const parsed = JSON.parse(text) as { detail?: unknown; error?: unknown; message?: unknown }
    if (typeof parsed.detail === 'string') return parsed.detail
    if (typeof parsed.message === 'string') return parsed.message
    if (typeof parsed.error === 'string') return parsed.error
  } catch {
    return text || 'HTTP ' + response.status
  }
  return text || 'HTTP ' + response.status
}

async function readResult<value>(response: Response): Promise<Wallet.Result<value>> {
  if (!response.ok) return { detail: await detail(response), ok: false, status: response.status }
  if (guards.warmNoContent && response.status === Limits.Http.noContent) return { ok: true, value: {} as value }
  const text = await response.text()
  if (guards.warmNoContent && !text.trim()) return { ok: true, value: {} as value }
  try {
    return { ok: true, value: JSON.parse(text) as value }
  } catch {
    return { detail: 'Runtime returned invalid JSON.', ok: false, status: Limits.Http.upstream }
  }
}

async function safe<value>(run: () => Promise<Response>): Promise<Wallet.Result<value>> {
  try {
    return await readResult<value>(await run())
  } catch (error) {
    return { detail: error instanceof Error ? error.message : String(error), ok: false, status: Limits.Http.unavailable }
  }
}

export function prices(env: Cloudflare.Env) {
  const hook = mocked(env)
  if (hook) {
    return hook
      .fetch(new Request('https://runtime.internal/v1/models'))
      .then(async (response) => {
        if (!response.ok) return undefined
        const listed = (await response.json()) as {
          data?: { capabilities?: { tools?: boolean }; id: string; kind?: string; pricing?: { cached?: number; input?: number; output?: number } }[]
        }
        const found = new Map<string, Setup.Price>()
        for (const model of listed.data ?? []) {
          const price = model.pricing
          if (model.kind !== 'generate' || model.capabilities?.tools === false || price?.input === undefined || price.output === undefined) continue
          if (guards.direct && !Setup.boundless(model.id)) continue
          found.set(model.id, { cached: price.cached ?? price.input, id: model.id, input: price.input, output: price.output })
        }
        return found.size ? found : undefined
      })
      .catch(() => undefined)
  }
  return Boundless.prices(env)
}

export function complete(env: Cloudflare.Env, body: { max_tokens: number; messages: { content: string; role: string }[]; model: string }) {
  const hook = mocked(env)
  if (hook) {
    return safe<{ choices?: { message?: { content?: string | null } }[] }>(() =>
      hook.fetch(
        new Request('https://runtime.internal/v1/chat/completions', {
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        }),
      ),
    )
  }
  return Boundless.complete(env, body)
}

export async function me(env: Cloudflare.Env): Promise<Wallet.Result<{ wallet: `0x${string}` }>> {
  const hook = mocked(env)
  if (hook) return safe(() => hook.fetch(new Request('https://runtime.internal/api/keys/me')))
  const addr = await Wallet.address(env)
  if (!addr) return { detail: 'No swarms wallet configured.', ok: false, status: Limits.Http.unavailable }
  return { ok: true, value: { wallet: addr } }
}

export async function wallet(env: Cloudflare.Env): Promise<`0x${string}` | undefined> {
  const found = await me(env)
  return found.ok ? found.value.wallet : undefined
}

export async function swarmWallet(env: Cloudflare.Env, swarm: string): Promise<`0x${string}` | undefined> {
  if (mocked(env)) return undefined
  return await Wallet.address(env, swarm)
}

export function credit(env: Cloudflare.Env, swarm: string) {
  const hook = mocked(env)
  if (hook) return safe<Wallet.Standing>(() => hook.fetch(new Request('https://runtime.internal/api/keys/credit', { headers: { 'gateway-app': app(swarm) } })))
  return Wallet.credit(env, swarm)
}

export function credited(env: Cloudflare.Env, swarm: string, hash: string) {
  const hook = mocked(env)
  if (hook)
    return safe<{ created: boolean; credit: Wallet.Standing; deposits: Wallet.Deposit[] }>(() =>
      hook.fetch(
        new Request('https://runtime.internal/api/keys/credit', {
          body: JSON.stringify({ hash }),
          headers: { 'content-type': 'application/json', 'gateway-app': app(swarm) },
          method: 'POST',
        }),
      ),
    )
  return Wallet.credited(env, swarm, hash)
}

export function deposits(env: Cloudflare.Env, swarm: string) {
  const hook = mocked(env)
  if (hook)
    return safe<{ deposits: Wallet.Credited[] }>(() =>
      hook.fetch(new Request('https://runtime.internal/api/keys/credit/deposits', { headers: { 'gateway-app': app(swarm) } })),
    )
  return Wallet.deposits(env, swarm)
}

export function backings(env: Cloudflare.Env, swarm: string) {
  const hook = mocked(env)
  if (hook)
    return safe<{ backings: Wallet.Backing[]; left: string; spent: string }>(() =>
      hook.fetch(new Request('https://runtime.internal/api/keys/backings', { headers: { 'gateway-app': app(swarm) } })),
    )
  return Wallet.backings(env, swarm)
}

export function team(env: Cloudflare.Env, name: string) {
  const hook = mocked(env)
  if (hook)
    return safe<{ address: `0x${string}` }>(() =>
      hook.fetch(
        new Request('https://runtime.internal/v1/teams/create', {
          body: JSON.stringify({ name }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        }),
      ),
    )
  return Wallet.team(env, name)
}

export function disband(env: Cloudflare.Env, teamId: string) {
  const hook = mocked(env)
  if (hook)
    return safe<unknown>(() =>
      hook.fetch(
        new Request('https://runtime.internal/v1/teams/delete', {
          body: JSON.stringify({ team: teamId }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        }),
      ),
    )
  return Wallet.disband(env, teamId)
}

export function teammates(env: Cloudflare.Env, teamId: string) {
  const hook = mocked(env)
  if (hook)
    return safe<{ memberBudget: number | string | null; members: Wallet.Teammate[] }>(() =>
      hook.fetch(
        new Request('https://runtime.internal/v1/teams/members', {
          body: JSON.stringify({ team: teamId }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        }),
      ),
    )
  return Wallet.teammates(env, teamId)
}

export function enlist(env: Cloudflare.Env, teamId: string, input: { budget?: number | null; member: string; role: 'admin' | 'member' }) {
  const hook = mocked(env)
  if (hook)
    return safe<unknown>(() =>
      hook.fetch(
        new Request('https://runtime.internal/v1/teams/add', {
          body: JSON.stringify({ ...input, team: teamId }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        }),
      ),
    )
  return Wallet.enlist(env, teamId, input)
}

export function dismiss(env: Cloudflare.Env, teamId: string, member: string) {
  const hook = mocked(env)
  if (hook)
    return safe<unknown>(() =>
      hook.fetch(
        new Request('https://runtime.internal/v1/teams/remove', {
          body: JSON.stringify({ member, team: teamId }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        }),
      ),
    )
  return Wallet.dismiss(env, teamId, member)
}

export function allowance(env: Cloudflare.Env, teamId: string, memberBudget: number | null) {
  const hook = mocked(env)
  if (hook)
    return safe<unknown>(() =>
      hook.fetch(
        new Request('https://runtime.internal/v1/teams/update', {
          body: JSON.stringify({ memberBudget, team: teamId }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        }),
      ),
    )
  return Wallet.allowance(env, teamId, memberBudget)
}

export async function agent(
  env: Cloudflare.Env,
  swarm: string,
  input: { instructions: string; name: string; setup?: Setup.Setup | null },
): Promise<Wallet.Result<{ id: string }>> {
  const hook = mocked(env)
  if (hook) {
    return readResult<{ id: string }>(
      await dispatch(env, swarm, '/v1/agents', {
        body: JSON.stringify({
          ...(input.setup
            ? { harness: input.setup.harness, model: input.setup.model, ...(input.setup.subagents ? { subagents: input.setup.subagents } : {}) }
            : {}),
          instructions: input.instructions,
          name: input.name,
          payer: 'backers',
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    )
  }
  const id = 'agt_' + crypto.randomUUID().replace(/-/g, '')
  const warmBody = guards.warmSchema
    ? {
        ...(input.setup ? { model: input.setup.model, provider: input.setup.harness } : {}),
        ...(input.instructions ? { project_instructions: input.instructions } : {}),
        subagents: true,
      }
    : {
        ...(input.setup
          ? { harness: input.setup.harness, model: input.setup.model, ...(input.setup.subagents ? { subagents: input.setup.subagents } : {}) }
          : {}),
        instructions: input.instructions,
        name: input.name,
      }
  const warmed = await readResult<unknown>(
    await dispatch(env, swarm, '/sessions/' + encodeURIComponent(id) + '/warm', {
      body: JSON.stringify(warmBody),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  )
  if (!warmed.ok) return warmed
  return { ok: true, value: { id } }
}

export async function instruct(env: Cloudflare.Env, swarm: string, agentId: string, instructions: string): Promise<Wallet.Result<unknown>> {
  const isMocked = Boolean(mocked(env))
  const path = isMocked ? '/v1/agents/' + agentId : '/sessions/' + encodeURIComponent(agentId) + '/warm'
  const body = isMocked || !guards.warmSchema ? { instructions } : { project_instructions: instructions }
  return readResult(
    await dispatch(env, swarm, path, {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      method: isMocked ? 'PATCH' : 'POST',
    }),
  )
}

export async function fund(env: Cloudflare.Env, swarm: string, agentId: string): Promise<Wallet.Result<{ payer: string }>> {
  if (!mocked(env)) return { ok: true, value: { payer: 'swarms' } }
  return readResult(
    await dispatch(env, swarm, '/v1/agents/' + agentId, {
      body: JSON.stringify({ payer: 'backers' }),
      headers: { 'content-type': 'application/json' },
      method: 'PATCH',
    }),
  )
}

export async function prompt(
  env: Cloudflare.Env,
  swarm: string,
  agentId: string,
  input: {
    credentials?: string
    id?: string
    model?: string
    project_instructions?: string
    prompt: string
    provider?: Setup.Harness
    steer: boolean
    subagents?: boolean
  },
): Promise<Wallet.Result<{ request_id: string; status: string }>> {
  const isMocked = Boolean(mocked(env))
  const path = isMocked ? '/v1/agents/' + agentId + '/turns' : '/sessions/' + encodeURIComponent(agentId) + '/turns'
  const requestId = input.id?.trim() || crypto.randomUUID()
  const body =
    isMocked || !guards.promptRequestId
      ? input
      : {
          ...(input.model ? { model: input.model } : {}),
          ...(input.project_instructions ? { project_instructions: input.project_instructions } : {}),
          ...(input.provider ? { provider: input.provider } : {}),
          ...(input.subagents === undefined ? {} : { subagents: input.subagents }),
          prompt: input.prompt,
          request_id: requestId,
          steer: input.steer,
        }
  return readResult(
    await dispatch(env, swarm, path, {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(input.credentials ? { 'x-plan-subject': input.credentials } : {}) },
      method: 'POST',
    }),
  )
}

function credentials(rider: string) {
  return '/v1/credentials/' + encodeURIComponent(subject(rider))
}

export async function credentialed(env: Cloudflare.Env) {
  const hook = mocked(env)
  if (hook) {
    const res = await hook.fetch(new Request('https://runtime.internal' + credentials('0x0000000000000000000000000000000000000000')))
    if (res.ok) return true
    const text = await res.text().catch(() => '')
    return res.status !== Limits.Http.missing || !/^No route/.test(text)
  }
  return Boolean((env as RuntimeEnv).PLANS)
}

async function planCall(env: Cloudflare.Env, rider: string, path: string, init: RequestInit = {}) {
  const hook = mocked(env)
  const headers = new Headers(init.headers)
  headers.set('x-plan-subject', subject(rider))
  headers.set('x-gateway-subject', subject(rider))
  try {
    if (hook) return await hook.fetch(new Request('https://runtime.internal' + path, { ...init, headers }))
    return await nanocodeFetch(new Request('https://runtime.internal' + path, { ...init, headers }), env)
  } catch (error) {
    return Response.json({ detail: error instanceof Error ? error.message : String(error) }, { status: Limits.Http.upstream })
  }
}

export async function ai(env: Cloudflare.Env, rider: string): Promise<Wallet.Result<OwnAi>> {
  const isMocked = Boolean(mocked(env))
  const path = isMocked ? credentials(rider) : '/plans'
  const answered = await readResult<unknown>(await planCall(env, rider, path))
  if (!answered.ok) return answered
  const wrapped = isMocked ? answered.value : { keys: [], plans: answered.value, subject: subject(rider) }
  return Key.ownAi(wrapped)
}

export async function attach(env: Cloudflare.Env, rider: string, provider: 'anthropic' | 'openai', key: string) {
  return readResult<{ added_at: number; hint: string; provider: string }>(
    await planCall(env, rider, credentials(rider) + '/keys/' + provider, {
      body: JSON.stringify({ key }),
      headers: { 'content-type': 'application/json' },
      method: 'PUT',
    }),
  )
}

export async function unattach(env: Cloudflare.Env, rider: string, provider: 'anthropic' | 'openai') {
  return readResult<{ deleted: boolean }>(await planCall(env, rider, credentials(rider) + '/keys/' + provider, { method: 'DELETE' }))
}

export async function signIn(env: Cloudflare.Env, rider: string, plan: Plan): Promise<Wallet.Result<SignIn>> {
  const path = mocked(env) ? credentials(rider) + '/plans/' + plan : '/plans/' + encodeURIComponent(plan) + '/sign-in'
  const answered = await readResult<unknown>(
    await planCall(env, rider, path, {
      body: JSON.stringify({}),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  )
  return answered.ok ? Key.signIn(answered.value) : answered
}

export async function signedIn(env: Cloudflare.Env, rider: string, plan: Plan, code: string) {
  const path = mocked(env) ? credentials(rider) + '/plans/' + plan + '/complete' : '/plans/' + encodeURIComponent(plan) + '/complete'
  return readResult<{ state: string }>(
    await planCall(env, rider, path, {
      body: JSON.stringify({ code }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  )
}

export async function signOut(env: Cloudflare.Env, rider: string, plan: Plan) {
  const isMocked = Boolean(mocked(env))
  const path = isMocked ? credentials(rider) + '/plans/' + plan : '/plans/' + encodeURIComponent(plan)
  const answered = await readResult<{ deleted?: boolean; ok?: boolean }>(await planCall(env, rider, path, { method: 'DELETE' }))
  if (!answered.ok) return answered
  return { ok: true as const, value: { deleted: answered.value.deleted ?? true } }
}

export async function side(env: Cloudflare.Env, swarm: string, agentId: string, question: string) {
  const path = mocked(env) ? '/v1/agents/' + agentId + '/side_question' : '/sessions/' + encodeURIComponent(agentId) + '/side_question'
  const res = await readResult<{ answer?: string; text?: string; usage?: { estimated_cost?: { total_usd?: number } } }>(
    await dispatch(env, swarm, path, {
      body: JSON.stringify({ question }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  )
  if (!res.ok) return res
  return { ok: true as const, value: { text: res.value.text ?? res.value.answer ?? '', ...(res.value.usage ? { usage: res.value.usage } : {}) } }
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

export async function subagents(env: Cloudflare.Env, swarm: string, agentId: string): Promise<Wallet.Result<Subagent[]>> {
  const path = mocked(env) ? '/v1/agents/' + agentId + '/subagents' : '/sessions/' + encodeURIComponent(agentId) + '/subagents?include_completed=true'
  const found = await readResult<{ agents?: Raw[] }>(await dispatch(env, swarm, path))
  if (!found.ok) return found
  return { ok: true, value: (found.value.agents ?? []).map(subagent) }
}

export async function spawn(env: Cloudflare.Env, swarm: string, agentId: string, input: Keyed): Promise<Wallet.Result<Subagent>> {
  const path = mocked(env) ? '/v1/agents/' + agentId + '/subagents' : '/sessions/' + encodeURIComponent(agentId) + '/subagents'
  const made = await readResult<{ agent?: Raw } & Raw>(
    await dispatch(env, swarm, path, {
      body: JSON.stringify(input),
      headers: { 'content-type': 'application/json', 'idempotency-key': input.key },
      method: 'POST',
    }),
  )
  return made.ok ? { ok: true, value: subagent(made.value.agent ?? made.value) } : made
}

export async function budget(env: Cloudflare.Env, swarm: string, agentId: string, subagentId: number, usd: number | null) {
  const path = mocked(env)
    ? '/v1/agents/' + agentId + '/subagents/' + subagentId + '/budget'
    : '/sessions/' + encodeURIComponent(agentId) + '/subagents/' + subagentId + '/budget'
  return readResult<{ agent: Raw }>(
    await dispatch(env, swarm, path, {
      body: JSON.stringify({ budget_usd: usd }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  )
}

export async function tell(
  env: Cloudflare.Env,
  swarm: string,
  agentId: string,
  subagentId: number,
  message: string,
  priority: 'deferred' | 'urgent' = 'deferred',
) {
  const path = mocked(env)
    ? '/v1/agents/' + agentId + '/subagents/' + subagentId + '/messages'
    : '/sessions/' + encodeURIComponent(agentId) + '/subagents/' + subagentId + '/messages'
  return readResult<{ disposition: string }>(
    await dispatch(env, swarm, path, {
      body: JSON.stringify({ message, priority }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  )
}

export async function close(env: Cloudflare.Env, swarm: string, agentId: string, subagentId: number) {
  const path = mocked(env)
    ? '/v1/agents/' + agentId + '/subagents/' + subagentId + '/close'
    : '/sessions/' + encodeURIComponent(agentId) + '/subagents/' + subagentId + '/close'
  return readResult<{ agents: Raw[] }>(await dispatch(env, swarm, path, { method: 'POST' }))
}

export async function ask(env: Cloudflare.Env, swarm: string, agentId: string, subagentId: number, question: string) {
  const path = mocked(env)
    ? '/v1/agents/' + agentId + '/subagents/' + subagentId + '/side_question'
    : '/sessions/' + encodeURIComponent(agentId) + '/subagents/' + subagentId + '/side_question'
  const res = await readResult<{ answer?: string; text?: string }>(
    await dispatch(env, swarm, path, {
      body: JSON.stringify({ question }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  )
  if (!res.ok) return res
  return { ok: true as const, value: { text: res.value.text ?? res.value.answer ?? '' } }
}

export async function cancel(env: Cloudflare.Env, swarm: string, agentId: string, turnId: string) {
  const path = mocked(env)
    ? '/v1/agents/' + agentId + '/turns/' + turnId + '/cancel'
    : '/sessions/' + encodeURIComponent(agentId) + '/turns/' + encodeURIComponent(turnId) + '/cancel'
  return readResult<Report>(await dispatch(env, swarm, path, { method: 'POST' }))
}

export async function turn(env: Cloudflare.Env, swarm: string, agentId: string, turnId: string) {
  const path = mocked(env) ? '/v1/agents/' + agentId + '/turns/' + turnId : '/sessions/' + encodeURIComponent(agentId) + '/turns/' + encodeURIComponent(turnId)
  return readResult<Report>(await dispatch(env, swarm, path))
}

export async function events(env: Cloudflare.Env, swarm: string, agentId: string, after: number) {
  const path = mocked(env)
    ? '/v1/agents/' + agentId + '/events?after=' + after + '&limit=' + Limits.Gateway.listPage
    : '/sessions/' + encodeURIComponent(agentId) + '/events?after=' + after + '&limit=' + Limits.Gateway.listPage
  return readResult<Page>(await dispatch(env, swarm, path))
}

export async function event(env: Cloudflare.Env, swarm: string, agentId: string, seq: number, limit = 1) {
  const after = Math.max(0, seq - 1)
  const clamped = Math.max(1, Math.min(Limits.Machines.eventSpan, limit))
  const path = mocked(env)
    ? '/v1/agents/' + agentId + '/events?after=' + after + '&limit=' + clamped
    : '/sessions/' + encodeURIComponent(agentId) + '/events?after=' + after + '&limit=' + clamped
  return readResult<Page>(await dispatch(env, swarm, path))
}

export async function stream(env: Cloudflare.Env, swarm: string, agentId: string, after: number, signal: AbortSignal) {
  const path = mocked(env)
    ? '/v1/agents/' + agentId + '/events?after=' + after + '&live=1'
    : '/sessions/' + encodeURIComponent(agentId) + '/events?after=' + after + '&live=1'
  return dispatch(env, swarm, path, { headers: { accept: 'text/event-stream' }, signal })
}

export function values(env: Cloudflare.Env, swarm: string, cursor: string | null) {
  const hook = mocked(env)
  if (hook) {
    return dispatch(env, swarm, '/v1/kv/list', {
      body: JSON.stringify({ limit: Limits.Gateway.listPage, prefix: '', ...(cursor ? { cursor } : {}) }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }).then((r) => readResult<{ cursor: string | null; entries: { key: string; public: boolean }[] }>(r))
  }
  return Shelf.values(env, swarm, cursor)
}

export function objects(env: Cloudflare.Env, swarm: string, cursor: string | null) {
  const hook = mocked(env)
  if (hook) {
    return dispatch(env, swarm, '/v1/bucket/list', {
      body: JSON.stringify({ limit: Limits.Gateway.listPage, prefix: '', ...(cursor ? { cursor } : {}) }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }).then((r) => readResult<{ cursor: string | null; objects: { key: string; public: boolean }[] }>(r))
  }
  return Shelf.objects(env, swarm, cursor)
}

export function repos(env: Cloudflare.Env, swarm: string) {
  const hook = mocked(env)
  if (hook)
    return dispatch(env, swarm, '/v1/git/list', {
      body: JSON.stringify({}),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }).then((r) => readResult<{ repos: { name: string; public: boolean }[] }>(r))
  return Shelf.repos(env, swarm)
}

export function reveal(env: Cloudflare.Env, swarm: string, kind: 'bucket' | 'git' | 'kv', name: string) {
  const hook = mocked(env)
  if (hook)
    return dispatch(env, swarm, '/v1/' + kind + '/visibility', {
      body: JSON.stringify(kind === 'git' ? { name, public: true } : { key: name, public: true }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }).then((r) => readResult<unknown>(r))
  return Shelf.reveal(env, swarm, kind, name)
}

export async function code<value>(env: Cloudflare.Env, owner: string, swarm: string, path: string): Promise<value | undefined> {
  const hook = mocked(env)
  if (hook) {
    const response = await dispatch(env, swarm, '/p/' + owner + '/' + app(swarm) + '/git' + path, { headers: { accept: 'application/json' } })
    return response.ok ? ((await response.json()) as value) : undefined
  }
  const found = await Shelf.code<value>(env, swarm, path)
  return found.ok ? found.value : undefined
}

export function sandboxes(env: Cloudflare.Env, swarm: string) {
  const hook = mocked(env)
  if (hook)
    return dispatch(env, swarm, '/v1/compute/list', {
      body: JSON.stringify({}),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }).then((r) => readResult<{ sandboxes: { hand?: string | null; sandboxId: string; status: string }[] }>(r))
  return E2b.sandboxes(env, swarm)
}

export function output(env: Cloudflare.Env, swarm: string, sandboxId: string, input: { before?: string | undefined; limit: number }) {
  const hook = mocked(env)
  if (hook) {
    return dispatch(env, swarm, '/v1/compute/output', {
      body: JSON.stringify({ limit: input.limit, sandboxId, stream: 'all', ...(input.before ? { before: input.before } : {}) }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }).then((r) => readResult<E2b.Logged>(r))
  }
  return E2b.output(env, swarm, sandboxId, input)
}

export function tail(env: Cloudflare.Env, swarm: string, sandboxId: string, logPath: string, offset: number, signal: AbortSignal) {
  const hook = mocked(env)
  if (hook) {
    return dispatch(env, swarm, '/v1/compute/logs', {
      body: JSON.stringify({ logPath, offset, sandboxId }),
      headers: { accept: 'application/x-ndjson', 'content-type': 'application/json' },
      method: 'POST',
      signal,
    })
  }
  return E2b.tail(env, swarm, sandboxId, logPath, offset, signal)
}

export async function probe(env: Cloudflare.Env, swarm: string, _provider: 'e2b' = 'e2b') {
  const hook = mocked(env)
  if (hook) {
    const seconds = Limits.Provider.probeSeconds
    const made = await readResult<{ sandboxId: string }>(
      await dispatch(env, swarm, '/v1/compute/create', {
        body: JSON.stringify({ image: Limits.Provider.e2bDefaultTemplate, lease: seconds, provider: 'e2b', timeout: seconds }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    )
    if (made.ok) await terminate(env, swarm, made.value.sandboxId)
    return made
  }
  return E2b.probe(env, swarm)
}

export function terminate(env: Cloudflare.Env, swarm: string, sandboxId: string) {
  const hook = mocked(env)
  if (hook)
    return dispatch(env, swarm, '/v1/compute/terminate', {
      body: JSON.stringify({ sandboxId }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }).then((r) => readResult<unknown>(r))
  return E2b.terminate(env, swarm, sandboxId)
}

async function relayLive(env: Cloudflare.Env, swarm: string, name: string): Promise<boolean | null> {
  const relays = (env as { HAND_RELAYS?: DurableObjectNamespace }).HAND_RELAYS
  if (!relays) return null
  try {
    const stub = relays.get(relays.idFromName(swarm + ':' + name))
    const response = await stub.fetch('https://hand-relay.internal/status')
    if (!response.ok) return null
    const body = (await response.json()) as { hands?: unknown[] }
    return Array.isArray(body.hands) && body.hands.length > 0
  } catch {
    return null
  }
}

export async function connectHand(env: Cloudflare.Env, swarm: string, name: string, request: Request): Promise<Response> {
  const url = new URL(request.url)
  const bearer = request.headers
    .get('authorization')
    ?.replace(/^Bearers+/i, '')
    .trim()
  const token = bearer || url.searchParams.get('token') || ''
  if (!token) return Response.json({ error: 'missing hand token' }, { status: Limits.Http.unauthorized })
  const row = await env.DB.prepare('SELECT token FROM swarm_hands WHERE swarm = ? AND name = ?').bind(swarm, name).first<{ token: string }>()
  if (!row || row.token !== token) return Response.json({ error: 'invalid hand token' }, { status: Limits.Http.unauthorized })
  const relays = (env as { HAND_RELAYS?: DurableObjectNamespace }).HAND_RELAYS
  if (!relays) return Response.json({ error: 'hand relay unavailable' }, { status: Limits.Http.unavailable })
  await env.DB.prepare('UPDATE swarm_hands SET connected = 1, updated_at = ? WHERE swarm = ? AND name = ?').bind(Date.now(), swarm, name).run()
  const stub = relays.get(relays.idFromName(swarm + ':' + name))
  const response = await stub.fetch(request)
  if (response.status === Limits.Http.switching) {
    const swarms = (env as { SWARMS?: DurableObjectNamespace }).SWARMS
    if (swarms) {
      const target = swarms.get(swarms.idFromName(swarm)) as unknown as { wake?: (reason: string) => Promise<void> }
      if (typeof target.wake === 'function') void target.wake('money').catch(() => undefined)
    }
  }
  return response
}

export async function hands(env: Cloudflare.Env, swarm: string): Promise<Wallet.Result<Hands>> {
  const hook = mocked(env)
  if (hook) return readResult<Hands>(await dispatch(env, swarm, '/v1/hands'))
  const rows = await env.DB.prepare('SELECT name, connected, cap_usd FROM swarm_hands WHERE swarm = ? ORDER BY updated_at DESC')
    .bind(swarm)
    .all<{ cap_usd: number | null; connected: number; name: string }>()
  const list = rows.results ?? []
  const live = await Promise.all(list.map((row) => relayLive(env, swarm, row.name)))
  return {
    ok: true,
    value: {
      hands: list.map((row, index) => ({
        ...(row.cap_usd !== null ? { cap_usd: row.cap_usd } : {}),
        connected: live[index] !== null ? Boolean(live[index]) : row.connected !== 0,
        name: row.name,
      })),
    },
  }
}

export async function hand(env: Cloudflare.Env, swarm: string, name: string): Promise<Wallet.Result<Minted>> {
  const hook = mocked(env)
  if (hook) return readResult<Minted>(await dispatch(env, swarm, '/v1/hands?name=' + encodeURIComponent(name), { method: 'POST' }))
  const token = 'hnd_' + crypto.randomUUID().replace(/-/g, '')
  await env.DB.prepare('INSERT OR REPLACE INTO swarm_hands (swarm, name, token, cap_usd, connected, updated_at) VALUES (?, ?, ?, NULL, 0, ?)')
    .bind(swarm, name, token, Date.now())
    .run()
  const url = 'https://swarms.new/v1/swarms/' + swarm + '/hands/' + encodeURIComponent(name) + '?token=' + token
  const short = 'nc hand ' + name
  return { ok: true, value: { command: 'nc hand --url ' + url, short, token, url } }
}

export async function cap(env: Cloudflare.Env, swarm: string, name: string, usd: number): Promise<Wallet.Result<unknown>> {
  const hook = mocked(env)
  if (hook)
    return readResult<unknown>(
      await dispatch(env, swarm, '/v1/hands/' + encodeURIComponent(name) + '/cap', {
        body: JSON.stringify({ usd }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    )
  await env.DB.prepare('UPDATE swarm_hands SET cap_usd = ?, updated_at = ? WHERE swarm = ? AND name = ?').bind(usd, Date.now(), swarm, name).run()
  return { ok: true, value: { ok: true } }
}

export async function detach(env: Cloudflare.Env, swarm: string, name: string): Promise<Wallet.Result<{ disconnected: boolean }>> {
  const hook = mocked(env)
  if (hook) return readResult<{ disconnected: boolean }>(await dispatch(env, swarm, '/v1/hands/' + encodeURIComponent(name), { method: 'DELETE' }))
  await env.DB.prepare('DELETE FROM swarm_hands WHERE swarm = ? AND name = ?').bind(swarm, name).run()
  return { ok: true, value: { disconnected: true } }
}

export function feedback(env: Cloudflare.Env, swarm: string | null, body: unknown) {
  return Wallet.feedback(env, swarm, body)
}
