import { Egress as PlanCoreEgress, Pool as UpstreamPool } from 'nanocode-ts/plans'
import { Egress as PlanCfEgress } from 'nanocode-ts/plans/cloudflare'
import type { Plan } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import type * as Setup from '../shared/Setup.ts'
import * as Boundless from './Boundless.ts'
import type * as Pool from './Pool.ts'

export const guards = {
  failoverOnLimit: true,
  forwardDispatchHeaders: true,
  rateLimitWhenResting: true,
  routeLentPlans: true,
  sanitizeCodexHeaders: true,
  shortCircuitExhausted: true,
}

export function sanitizeCodexHeaders(headers: readonly [string, string][]): [string, string][] {
  const out: [string, string][] = []
  let hasAccept = false
  let hasContentType = false
  let hasOriginator = false
  for (const [name, value] of headers) {
    const key = name.toLowerCase()
    if (key.startsWith('anthropic-')) continue
    if (key === 'accept') {
      out.push(['accept', 'text/event-stream'])
      hasAccept = true
      continue
    }
    if (key === 'content-type') hasContentType = true
    if (key === 'originator') hasOriginator = true
    out.push([name, value])
  }
  if (!hasAccept) out.push(['accept', 'text/event-stream'])
  if (!hasContentType) out.push(['content-type', 'application/json'])
  if (!hasOriginator) out.push(['originator', 'codex_cli_rs'])
  return out
}

export type PoolStub = {
  acquireResource?: (swarm: string, input: { exclude?: string[]; harness: Setup.Harness }) => Promise<Pool.Acquired | null>
  lenderRestUntil?: (swarm: string) => Promise<number | null>
  settleResource?: (swarm: string, leaseId: string, outcome: Pool.SettleOutcome) => Promise<void>
}

export type Deps = {
  acquire?: (swarm: string, input: { exclude: string[]; harness: Setup.Harness }) => Promise<Pool.Acquired | null | undefined>
  restUntil?: (swarm: string) => Promise<number | null>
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

function policy(): UpstreamPool.Policy {
  return {
    callTimeoutMs: Limits.Boundless.callTimeoutMs,
    creditConcurrency: Limits.Pool.creditConcurrency,
    creditRestMs: Limits.Pool.creditRestMs,
    defaultCallMicro: Limits.Pool.defaultCallMicro,
    failoverAttempts: guards.failoverOnLimit ? Limits.Pool.failoverAttempts : 1,
    inputMicroPerMillion: Limits.Pool.inputMicroPerMillion,
    leaseTtlMs: Limits.Pool.leaseTtlMs,
    maxLedgerEntries: Limits.Pool.ledgerEntriesMost,
    outputMicroPerMillion: Limits.Pool.outputMicroPerMillion,
    planConcurrency: Limits.Pool.planConcurrency,
    rateLimitFallbackMs: Limits.Drive.limitFirstMs,
    revokedRestMs: Limits.Drive.revokedReadMs,
    usageTailChars: Limits.Provider.messageMost,
  }
}

function swarmStub(env: Cloudflare.Env, swarm: string): PoolStub | null {
  const ns = (env as { SWARMS?: DurableObjectNamespace }).SWARMS
  if (!ns) return null
  return ns.get(ns.idFromName(swarm)) as unknown as PoolStub
}

function defaultSendPlan(env: Cloudflare.Env): NonNullable<Deps['sendPlan']> {
  const plansNs = (env as { PLANS?: PlanCfEgress.Namespace }).PLANS
  const relayNs = (env as { PLAN_RELAY?: DurableObjectNamespace }).PLAN_RELAY
  const planSecret = (env as { PLAN_SECRET?: string }).PLAN_SECRET
  const durable = plansNs ? PlanCfEgress.durable(() => plansNs) : null
  let codexFetchPromise: Promise<((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | undefined> | undefined
  const getCodexFetch = () => {
    if (!relayNs || !planSecret) return Promise.resolve(undefined)
    codexFetchPromise ??= import('nanocode-ts/plans/cloudflare/container').then(({ relay }) => {
      const relayed = relay(relayNs as never, { name: 'codex-relay', secret: planSecret })
      return (input: RequestInfo | URL, init?: RequestInit) => relayed.fetch(new Request(input, init))
    })
    return codexFetchPromise
  }
  return async ({ body, endpoint, headers, provider, rider, signal }) => {
    if (!durable) {
      return new Response(JSON.stringify({ error: { message: 'plan vault not configured', type: 'api_error' }, type: 'error' }), {
        headers: { 'content-type': 'application/json' },
        status: Limits.Http.unavailable,
      })
    }
    const account = durable(env, 'rider:' + rider.toLowerCase())
    const codexFetch = provider === 'codex' ? await getCodexFetch() : undefined
    try {
      const response = await PlanCoreEgress.send(
        account,
        { body, endpoint, headers, method: 'POST', provider },
        { ...(codexFetch ? { fetch: codexFetch } : {}), signal },
      )
      if (!response.ok) {
        const preview = await response
          .clone()
          .text()
          .catch(() => '')
        console.error(
          JSON.stringify({
            egressPlanError: response.status,
            preview: preview.slice(0, Limits.Provider.messageMost),
            provider,
            relayed: Boolean(codexFetch),
            rider: rider.slice(0, Limits.Pool.shortHex),
          }),
        )
      }
      return response
    } catch (error) {
      console.error(
        JSON.stringify({
          egressPlanThrown: error instanceof Error ? error.message : String(error),
          provider,
          relayed: Boolean(codexFetch),
          rider: rider.slice(0, Limits.Pool.shortHex),
        }),
      )
      throw error
    }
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
  const restUntil =
    deps.restUntil ??
    (async (swarm: string) => {
      const stub = swarmStub(env, swarm)
      if (!stub || typeof stub.lenderRestUntil !== 'function') return null
      try {
        return await stub.lenderRestUntil(swarm)
      } catch {
        return null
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
      let activeSwarm = ''
      let acquiredNull = false
      const rawHeaders: [string, string][] = []
      request.headers.forEach((value, key) => {
        rawHeaders.push([key, value])
      })
      return UpstreamPool.route(request, {
        acquire: async (input) => {
          const swarm = Boundless.swarmOfAccount(input.accountId)
          if (!swarm) return undefined
          activeSwarm = swarm
          const got = await acquire(swarm, { exclude: [...input.exclude], harness: input.provider })
          acquiredNull = got === null
          if (got === undefined || got === null) return got
          if (got.resource.kind === 'plan' && !guards.routeLentPlans) {
            return { lease: { ...got.lease, resource: { kind: 'credit' } }, resource: { kind: 'credit' } }
          }
          const resource: UpstreamPool.Resource =
            got.resource.kind === 'plan' ? { kind: 'plan', plan: got.resource.plan, subject: got.resource.rider } : { kind: 'credit' }
          return { lease: { ...got.lease, resource }, resource }
        },
        policy: policy(),
        sendCredit: async (creditReq) => {
          if (acquiredNull && guards.shortCircuitExhausted) {
            if (activeSwarm && guards.rateLimitWhenResting) {
              const until = await restUntil(activeSwarm)
              const now = Date.now()
              if (until !== null && until > now) {
                const retryAfter = String(Math.max(1, Math.ceil((until - now) / Limits.Runner.followBackoffMs)))
                return new Response(
                  JSON.stringify({
                    error: { message: 'All lent accounts are resting until usage limits reset.', type: 'rate_limit_error' },
                    type: 'error',
                  }),
                  {
                    headers: { 'content-type': 'application/json', 'retry-after': retryAfter },
                    status: Limits.Http.tooMany,
                  },
                )
              }
            }
            return new Response(
              JSON.stringify({
                error: { message: 'No lent account or spendable swarm credit available for this request.', type: 'billing_error' },
                type: 'error',
              }),
              { headers: { 'content-type': 'application/json' }, status: Limits.Http.paymentRequired },
            )
          }
          return sendCredit(creditReq)
        },
        sendPlan: async (input) =>
          sendPlan({
            body: input.body,
            endpoint: input.endpoint,
            headers: (() => {
              const forwarded = guards.forwardDispatchHeaders ? input.headers.map((entry): [string, string] => [entry[0], entry[1]]) : rawHeaders
              return input.provider === 'codex' && guards.sanitizeCodexHeaders ? sanitizeCodexHeaders(forwarded) : forwarded
            })(),
            provider: input.provider,
            rider: input.subject as `0x${string}`,
            signal: input.signal,
          }),
        settle: async (leaseId, outcome) => {
          if (!activeSwarm) return
          await settle(activeSwarm, leaseId, outcome)
        },
      })
    },
  }
}
