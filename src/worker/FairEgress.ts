import { Egress as PlanCoreEgress } from 'nanocode-ts/plans'
import { Egress as PlanCfEgress } from 'nanocode-ts/plans/cloudflare'
import type { Plan } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import * as Setup from '../shared/Setup.ts'
import * as Boundless from './Boundless.ts'
import * as Pool from './Pool.ts'

export const guards = {
  failoverOnLimit: true,
  forwardDispatchHeaders: true,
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
  endpoint?: string
  headers?: [string, string][]
  model?: string
  provider?: string
}

function planHeaders(dispatch: Dispatch, request: Request, targetPlan: Plan): [string, string][] {
  if (!guards.forwardDispatchHeaders) {
    const raw: [string, string][] = []
    request.headers.forEach((value, key) => {
      raw.push([key, value])
    })
    return raw
  }
  const entries: [string, string][] = Array.isArray(dispatch.headers) ? [...dispatch.headers] : []
  const has = (name: string) => entries.some(([k]) => k.toLowerCase() === name)
  if (!has('content-type')) entries.push(['content-type', 'application/json'])
  if (targetPlan === 'claude' && !has('anthropic-version')) entries.push(['anthropic-version', '2023-06-01'])
  return entries
}

function anthropicToResponses(parsed: Record<string, unknown>, model: string): Record<string, unknown> {
  const sys = parsed['system']
  const instructions =
    typeof sys === 'string'
      ? sys
      : Array.isArray(sys)
        ? sys
            .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text ?? '') : ''))
            .filter(Boolean)
            .join('\n')
        : 'You are a helpful coding assistant.'
  const messages = Array.isArray(parsed['messages']) ? (parsed['messages'] as Record<string, unknown>[]) : []
  const input: unknown[] = []
  for (const msg of messages) {
    const role = msg['role'] === 'assistant' ? 'assistant' : 'user'
    const content = msg['content']
    if (typeof content === 'string') {
      input.push({ content: [{ text: content, type: role === 'assistant' ? 'output_text' : 'input_text' }], role, type: 'message' })
    } else if (Array.isArray(content)) {
      const parts: unknown[] = []
      for (const block of content as Record<string, unknown>[]) {
        if (block['type'] === 'text' && typeof block['text'] === 'string') {
          parts.push({ text: block['text'], type: role === 'assistant' ? 'output_text' : 'input_text' })
        } else if (block['type'] === 'tool_use') {
          input.push({
            arguments: JSON.stringify(block['input'] ?? {}),
            call_id: String(block['id'] ?? ''),
            name: String(block['name'] ?? ''),
            type: 'function_call',
          })
        } else if (block['type'] === 'tool_result') {
          const out = typeof block['content'] === 'string' ? block['content'] : JSON.stringify(block['content'] ?? '')
          input.push({ call_id: String(block['tool_use_id'] ?? ''), output: out, type: 'function_call_output' })
        }
      }
      if (parts.length) input.push({ content: parts, role, type: 'message' })
    }
  }
  const tools = Array.isArray(parsed['tools'])
    ? (parsed['tools'] as Record<string, unknown>[]).map((tool) => ({
        description: typeof tool['description'] === 'string' ? tool['description'] : '',
        name: String(tool['name'] ?? ''),
        parameters: (tool['input_schema'] as Record<string, unknown>) ?? { properties: {}, type: 'object' },
        type: 'function',
      }))
    : undefined
  return {
    input,
    instructions,
    model,
    store: false,
    stream: true,
    ...(tools && tools.length ? { tools } : {}),
  }
}

function responsesStreamToAnthropic(upstream: Response, model: string): Response {
  const body = upstream.body
  if (!body) return upstream
  const enc = new TextEncoder()
  const dec = new TextDecoder()
  const msgId = 'msg_' + crypto.randomUUID().replace(/-/g, '').slice(0, Limits.Boundless.idSlice)
  let buf = ''
  let started = false
  let textOpen = false
  let blockIndex = 0
  let inTokens = 0
  let outTokens = 0
  let stopReason = 'end_turn'
  const emit = (controller: TransformStreamDefaultController<Uint8Array>, event: string, data: unknown) => {
    controller.enqueue(enc.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'))
  }
  const ensureStart = (controller: TransformStreamDefaultController<Uint8Array>) => {
    if (started) return
    started = true
    emit(controller, 'message_start', {
      message: {
        content: [],
        id: msgId,
        model,
        role: 'assistant',
        stop_reason: null,
        stop_sequence: null,
        type: 'message',
        usage: { input_tokens: 0, output_tokens: 0 },
      },
      type: 'message_start',
    })
  }
  const closeText = (controller: TransformStreamDefaultController<Uint8Array>) => {
    if (!textOpen) return
    textOpen = false
    emit(controller, 'content_block_stop', { index: blockIndex, type: 'content_block_stop' })
    blockIndex += 1
  }
  const handleEvent = (controller: TransformStreamDefaultController<Uint8Array>, raw: string) => {
    let ev: Record<string, unknown>
    try {
      ev = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return
    }
    const kind = String(ev['type'] ?? '')
    if (kind === 'response.output_text.delta' && typeof ev['delta'] === 'string') {
      ensureStart(controller)
      if (!textOpen) {
        textOpen = true
        emit(controller, 'content_block_start', { content_block: { text: '', type: 'text' }, index: blockIndex, type: 'content_block_start' })
      }
      emit(controller, 'content_block_delta', { delta: { text: ev['delta'], type: 'text_delta' }, index: blockIndex, type: 'content_block_delta' })
    } else if (kind === 'response.output_item.done') {
      const item = ev['item'] as Record<string, unknown> | undefined
      if (item && item['type'] === 'function_call') {
        ensureStart(controller)
        closeText(controller)
        stopReason = 'tool_use'
        const idx = blockIndex
        blockIndex += 1
        emit(controller, 'content_block_start', {
          content_block: { id: String(item['call_id'] ?? 'call_' + idx), input: {}, name: String(item['name'] ?? ''), type: 'tool_use' },
          index: idx,
          type: 'content_block_start',
        })
        emit(controller, 'content_block_delta', {
          delta: { partial_json: String(item['arguments'] ?? '{}'), type: 'input_json_delta' },
          index: idx,
          type: 'content_block_delta',
        })
        emit(controller, 'content_block_stop', { index: idx, type: 'content_block_stop' })
      }
    } else if (kind === 'response.completed') {
      const resp = ev['response'] as { usage?: { input_tokens?: number; output_tokens?: number } } | undefined
      if (resp?.usage?.input_tokens) inTokens = resp.usage.input_tokens
      if (resp?.usage?.output_tokens) outTokens = resp.usage.output_tokens
    }
  }
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    flush(controller) {
      ensureStart(controller)
      closeText(controller)
      emit(controller, 'message_delta', {
        delta: { stop_reason: stopReason, stop_sequence: null },
        type: 'message_delta',
        usage: { input_tokens: inTokens, output_tokens: outTokens },
      })
      emit(controller, 'message_stop', { type: 'message_stop' })
    },
    transform(chunk, controller) {
      buf += dec.decode(chunk, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (trimmed.startsWith('data:')) {
          const data = trimmed.slice('data:'.length).trim()
          if (data && data !== '[DONE]') handleEvent(controller, data)
        }
      }
    },
  })
  return new Response(body.pipeThrough(transform), {
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    status: Limits.Http.ok,
  })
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
      const forwardFor = (targetPlan: Plan) => planHeaders(dispatch, request, targetPlan)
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
          const crossToCodex = provider === 'claude' && resource.plan === 'codex'
          let payloadBytes: Uint8Array<ArrayBuffer> = rawBytes
          let modelName = Boundless.planModel(resource.plan, String(dispatch.model ?? Setup.fable))
          try {
            const parsed = JSON.parse(new TextDecoder().decode(rawBytes)) as Record<string, unknown>
            modelName = Boundless.planModel(resource.plan, String(parsed['model'] ?? dispatch.model ?? Setup.fable))
            const nextBody = crossToCodex ? anthropicToResponses(parsed, modelName) : { ...parsed, model: modelName }
            payloadBytes = new Uint8Array(new TextEncoder().encode(JSON.stringify(nextBody)))
          } catch {
            payloadBytes = rawBytes
          }
          let response: Response
          try {
            response = await sendPlan({
              body: payloadBytes,
              endpoint: endpointOf(resource.plan),
              headers: forwardFor(resource.plan),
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
            const shaped = crossToCodex ? responsesStreamToAnthropic(response, modelName) : response
            return meteredResponse(shaped, (costMicro) => settle(swarm, lease.id, { costMicro, now: Date.now(), ok: true }))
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
