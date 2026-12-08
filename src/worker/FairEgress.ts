import { Egress as PlanCoreEgress } from 'nanocode-ts/plans'
import { Egress as PlanCfEgress } from 'nanocode-ts/plans/cloudflare'
import type { Plan } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import * as Setup from '../shared/Setup.ts'
import * as Boundless from './Boundless.ts'
import * as Pool from './Pool.ts'

export const guards = {
  failoverOnLimit: true,
  routeLentPlans: true,
}

export type PoolStub = {
  acquireResource?: (swarm: string, input: { exclude?: string[]; harness: Setup.Harness }) => Promise<Pool.Acquired | null>
  settleResource?: (swarm: string, leaseId: string, outcome: Pool.SettleOutcome) => Promise<void>
}

export type Deps = {
  acquire?: (swarm: string, input: { exclude: string[]; harness: Setup.Harness }) => Promise<Pool.Acquired | null | undefined>
  sendCredit?: (request: Request) => Promise<Response>
  sendPlan?: (input: {
    body: Uint8Array
    endpoint: string
    headers: [string, string][]
    provider: Plan
    rider: `0x${string}`
    signal?: AbortSignal | undefined
  }) => Promise<Response>
  settle?: (swarm: string, leaseId: string, outcome: Pool.SettleOutcome) => Promise<void>
}

type Dispatch = {
  authority?: { account_id?: string }
  model?: string
  provider?: string
}

function harnessOf(provider: string): Setup.Harness {
  if (provider === 'codex') return 'codex'
  if (provider === 'antigravity') return 'antigravity'
  return 'claude'
}

function endpointOf(provider: Plan): string {
  if (provider === 'codex') return PlanCoreEgress.codexResponses
  if (provider === 'antigravity') return 'https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse'
  return 'https://api.anthropic.com/v1/messages?beta=true'
}

function parseDispatch(request: Request): Dispatch {
  try {
    return JSON.parse(request.headers.get('x-nanocode-model') ?? '{}') as Dispatch
  } catch {
    return {}
  }
}

function parseRetryUntil(response: Response, detail: string, now: number): number {
  const retryAfter = response.headers.get('retry-after')
  if (retryAfter) {
    const secs = Number(retryAfter)
    if (Number.isFinite(secs) && secs > 0) return now + Math.round(secs * 1000)
    const at = Date.parse(retryAfter)
    if (Number.isFinite(at) && at > now) return at
  }
  const reset = response.headers.get('anthropic-ratelimit-unified-reset') ?? response.headers.get('x-ratelimit-reset')
  if (reset) {
    const num = Number(reset)
    if (Number.isFinite(num) && num > 0) {
      const ms = num > Limits.Clock.hourMs ? num * 1000 : now + num * 1000
      if (ms > now) return ms
    }
  }
  const iso = /resets?_at["':\s]+([0-9T:.Z+-]+)/i.exec(detail)?.[1]
  if (iso) {
    const at = Date.parse(iso)
    if (Number.isFinite(at) && at > now) return at
  }
  return now + Limits.Drive.limitFirstMs
}

function parseUsageFromText(text: string): { input_tokens?: number; output_tokens?: number } | undefined {
  let input = 0
  let output = 0
  const inMatches = text.matchAll(/"(?:input_tokens|prompt_tokens)"s*:s*(d+)/g)
  for (const match of inMatches) {
    const val = Number(match[1])
    if (val > input) input = val
  }
  const outMatches = text.matchAll(/"(?:output_tokens|completion_tokens)"s*:s*(d+)/g)
  for (const match of outMatches) {
    const val = Number(match[1])
    if (val > output) output = val
  }
  if (input <= 0 && output <= 0) return undefined
  return { input_tokens: input, output_tokens: output }
}

function meteredResponse(response: Response, onDone: (costMicro: number) => Promise<void>): Response {
  const contentType = response.headers.get('content-type') ?? ''
  if (!response.body) {
    void onDone(Limits.Pool.defaultCallMicro).catch(() => undefined)
    return response
  }
  if (!contentType.includes('text/event-stream')) {
    const clone = response.clone()
    void clone
      .text()
      .then((text) => onDone(Pool.estimateCostMicro(parseUsageFromText(text))))
      .catch(() => onDone(Limits.Pool.defaultCallMicro))
      .catch(() => undefined)
    return response
  }
  const decoder = new TextDecoder()
  let settled = false
  let tail = ''
  const finish = async (text: string) => {
    if (settled) return
    settled = true
    await onDone(Pool.estimateCostMicro(parseUsageFromText(text))).catch(() => undefined)
  }
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    flush() {
      return finish(tail)
    },
    transform(chunk, controller) {
      const decoded = decoder.decode(chunk, { stream: true })
      const combined = tail + decoded
      tail = combined.length > Limits.Provider.messageMost ? combined.slice(-Limits.Provider.messageMost) : combined
      controller.enqueue(chunk)
    },
  })
  const reader = response.body.getReader()
  const readable = new ReadableStream<Uint8Array>({
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined)
      await finish(tail)
    },
    async pull(controller) {
      const step = await reader.read()
      if (step.done) {
        controller.close()
        return
      }
      controller.enqueue(step.value)
    },
  })
  return new Response(readable.pipeThrough(transform), {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  })
}

function swarmStub(env: Cloudflare.Env, swarm: string): PoolStub | null {
  const ns = (env as { SWARMS?: DurableObjectNamespace }).SWARMS
  if (!ns) return null
  return ns.get(ns.idFromName(swarm)) as unknown as PoolStub
}

function defaultSendPlan(env: Cloudflare.Env): NonNullable<Deps['sendPlan']> {
  const plansNs = (env as { PLANS?: PlanCfEgress.Namespace }).PLANS
  const durable = plansNs ? PlanCfEgress.durable(() => plansNs) : null
  return async ({ body, endpoint, headers, provider, rider, signal }) => {
    if (!durable) {
      return new Response(JSON.stringify({ error: { message: 'plan vault not configured', type: 'api_error' }, type: 'error' }), {
        headers: { 'content-type': 'application/json' },
        status: Limits.Http.unavailable,
      })
    }
    const account = durable(env, 'rider:' + rider.toLowerCase())
    return PlanCoreEgress.send(
      account,
      {
        body,
        endpoint,
        headers,
        method: 'POST',
        provider,
      },
      { signal },
    )
  }
}

export function binding(env: Cloudflare.Env, deps: Deps = {}) {
  const creditEgress = Boundless.egress(env)
  const sendCredit = deps.sendCredit ?? ((request: Request) => creditEgress.fetch(request))
  const sendPlan = deps.sendPlan ?? defaultSendPlan(env)
  const acquire =
    deps.acquire ??
    (async (swarm: string, input: { exclude: string[]; harness: Setup.Harness }) => {
      const stub = swarmStub(env, swarm)
      if (!stub || typeof stub.acquireResource !== 'function') return undefined
      try {
        return await stub.acquireResource(swarm, input)
      } catch (error) {
        if (error instanceof TypeError && error.message.includes('does not implement')) return undefined
        throw error
      }
    })
  const settle =
    deps.settle ??
    (async (swarm: string, leaseId: string, outcome: Pool.SettleOutcome) => {
      const stub = swarmStub(env, swarm)
      if (!stub || typeof stub.settleResource !== 'function') return
      try {
        await stub.settleResource(swarm, leaseId, outcome)
      } catch {
        return
      }
    })

  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      if (url.pathname !== '/model') return sendCredit(request)
      const dispatch = parseDispatch(request)
      const swarm = Boundless.swarmOfAccount(dispatch.authority?.account_id)
      if (!swarm) return sendCredit(request)
      const provider = dispatch.provider ?? 'claude'
      const harness = harnessOf(provider)
      const rawBuffer = await request.arrayBuffer()
      const rawBytes = new Uint8Array(rawBuffer)
      const forwardHeaders: [string, string][] = []
      request.headers.forEach((value, key) => {
        forwardHeaders.push([key, value])
      })
      const makeCreditRequest = () =>
        new Request(request.url, {
          body: rawBuffer.slice(0),
          headers: request.headers,
          method: request.method,
          signal: request.signal,
        })

      const excluded = new Set<string>()
      const runAttempt = async (depth: number, lastFailure: Response | null): Promise<Response> => {
        const acquired = await acquire(swarm, { exclude: [...excluded], harness })
        if (acquired === undefined) return sendCredit(makeCreditRequest())
        if (acquired === null) return lastFailure ?? sendCredit(makeCreditRequest())
        const { lease, resource } = acquired

        if (resource.kind === 'plan' && guards.routeLentPlans) {
          let payloadBytes: Uint8Array<ArrayBuffer> = rawBytes
          try {
            const parsed = JSON.parse(new TextDecoder().decode(rawBytes)) as Record<string, unknown>
            const model = Boundless.planModel(provider, String(parsed['model'] ?? dispatch.model ?? Setup.fable))
            payloadBytes = new Uint8Array(new TextEncoder().encode(JSON.stringify({ ...parsed, model })))
          } catch {
            payloadBytes = rawBytes
          }
          let response: Response
          try {
            response = await sendPlan({
              body: payloadBytes,
              endpoint: endpointOf(resource.plan),
              headers: forwardHeaders,
              provider: resource.plan,
              rider: resource.rider,
              signal: AbortSignal.any([request.signal, AbortSignal.timeout(Limits.Boundless.callTimeoutMs)]),
            })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            await settle(swarm, lease.id, { now: Date.now(), ok: false, revoked: true })
            excluded.add(lease.key)
            const failed = new Response(JSON.stringify({ error: { message, type: 'api_error' }, type: 'error' }), {
              headers: { 'content-type': 'application/json' },
              status: Limits.Http.unavailable,
            })
            if (guards.failoverOnLimit && depth + 1 < Limits.Pool.failoverAttempts) {
              return runAttempt(depth + 1, failed)
            }
            return failed
          }
          if (response.ok) {
            return meteredResponse(response, (costMicro) => settle(swarm, lease.id, { costMicro, now: Date.now(), ok: true }))
          }
          const detail = await response
            .clone()
            .text()
            .catch(() => '')
          const now = Date.now()
          const limited = response.status === Limits.Http.tooMany
          const authFailed = response.status === Limits.Http.unauthorized || response.status === Limits.Http.forbidden
          const unavailable = response.status === Limits.Http.unavailable || response.status >= Limits.Http.failed
          await settle(swarm, lease.id, {
            now,
            ok: false,
            ...(limited ? { rateLimitedUntil: parseRetryUntil(response, detail, now) } : {}),
            ...(authFailed ? { revoked: true } : {}),
          })
          excluded.add(lease.key)
          if (guards.failoverOnLimit && (limited || authFailed || unavailable) && depth + 1 < Limits.Pool.failoverAttempts) {
            return runAttempt(depth + 1, response)
          }
          return response
        }

        const response = await sendCredit(makeCreditRequest())
        if (response.ok) {
          return meteredResponse(response, (costMicro) => settle(swarm, lease.id, { costMicro, now: Date.now(), ok: true }))
        }
        const now = Date.now()
        const unpaid = response.status === Limits.Http.paymentRequired
        await settle(swarm, lease.id, {
          ...(unpaid ? { creditExhausted: true } : {}),
          now,
          ok: false,
        })
        excluded.add(lease.key)
        if (guards.failoverOnLimit && unpaid && depth + 1 < Limits.Pool.failoverAttempts) {
          return runAttempt(depth + 1, response)
        }
        return response
      }

      return runAttempt(0, null)
    },
  }
}
