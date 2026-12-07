import { Mppx, tempo } from 'mppx/client'

import * as Clock from './Clock.ts'
import * as Edge from './Edge.ts'
import * as Limits from '../shared/Limits.ts'
import * as Setup from '../shared/Setup.ts'
import * as Wallet from './Wallet.ts'
import type { Result } from './Wallet.ts'

export type PriceMap = Map<string, Setup.Price>

type BoundlessModel = {
  id?: string
  pricing?: {
    cache_read?: number | string
    cached?: number | string
    completion?: number | string
    input?: number | string
    output?: number | string
    prompt?: number | string
  }
}

type ChatMessage = {
  content: unknown
  name?: string
  role: 'assistant' | 'system' | 'tool' | 'user'
  tool_call_id?: string
  tool_calls?: { function: { arguments: string; name: string }; id: string; type: 'function' }[]
}

let pricing: { at: number; value: PriceMap } | undefined

function baseUrl(env: Cloudflare.Env) {
  return ((env as unknown as { BOUNDLESS_URL?: string }).BOUNDLESS_URL ?? Limits.Boundless.baseUrl).replace(/\/+$/, '')
}

function stripPrefix(model: string) {
  return model.startsWith('boundless/') ? model.slice('boundless/'.length) : model
}

function toRate(value: number | string | undefined) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

async function mppFetch(env: Cloudflare.Env, url: string, init: RequestInit) {
  const acc = await Wallet.account(env)
  if (!acc) return fetch(url, init)
  const client = Mppx.create({
    methods: [tempo({ account: acc })],
    polyfill: false,
  })
  return client.fetch(url, init)
}

async function fetchModels(env: Cloudflare.Env): Promise<Setup.Price[] | undefined> {
  const response = await fetch(baseUrl(env) + '/models', { signal: AbortSignal.timeout(Limits.Boundless.pricesWaitMs) })
  if (!response.ok) return undefined
  const listed = (await response.json()) as { data?: BoundlessModel[] }
  const found: Setup.Price[] = []
  for (const model of listed.data ?? []) {
    if (!model.id || !model.pricing) continue
    const input = toRate(model.pricing.input ?? model.pricing.prompt)
    const output = toRate(model.pricing.output ?? model.pricing.completion)
    if (input === undefined || output === undefined) continue
    const cached = toRate(model.pricing.cached ?? model.pricing.cache_read) ?? input
    const id = model.id.startsWith('boundless/') ? model.id : 'boundless/' + model.id
    found.push({ cached, id, input, output })
  }
  return found
}

export async function prices(env: Cloudflare.Env): Promise<PriceMap | undefined> {
  if (pricing && Date.now() - pricing.at < Limits.Boundless.pricesMs) return pricing.value
  const listed = await Edge.cached(
    env,
    'boundless-prices',
    Limits.Boundless.pricesMs,
    async () => {
      const found = await Clock.within(fetchModels(env), Limits.Boundless.pricesWaitMs)
      if (!found?.length) throw new Error('Boundless listed no model prices')
      return found
    },
    Limits.Boundless.pricesStaleSeconds,
  ).catch(() => undefined)
  if (listed?.length) pricing = { at: Date.now(), value: new Map(listed.map((price) => [price.id, price])) }
  return pricing?.value
}

export function resetPricing() {
  pricing = undefined
}

export async function complete(
  env: Cloudflare.Env,
  body: { max_tokens: number; messages: { content: string; role: string }[]; model: string },
): Promise<Result<{ choices?: { message?: { content?: string | null } }[] }>> {
  const model = stripPrefix(body.model)
  const response = await mppFetch(env, baseUrl(env) + '/chat/completions', {
    body: JSON.stringify({
      max_tokens: body.max_tokens,
      messages: body.messages,
      model,
      stream: false,
    }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')) || 'Boundless HTTP ' + response.status
    return { detail, ok: false, status: response.status }
  }
  return { ok: true, value: (await response.json()) as { choices?: { message?: { content?: string | null } }[] } }
}

function anthropicToChat(body: Record<string, unknown>) {
  const messages: ChatMessage[] = []
  const system = body['system']
  if (typeof system === 'string' && system) messages.push({ content: system, role: 'system' })
  else if (Array.isArray(system)) {
    const text = system
      .map((part) => (typeof part === 'object' && part && 'text' in part ? String((part as { text?: unknown }).text ?? '') : ''))
      .filter(Boolean)
      .join('\n\n')
    if (text) messages.push({ content: text, role: 'system' })
  }
  const rawMessages = Array.isArray(body['messages']) ? body['messages'] : []
  for (const raw of rawMessages) {
    if (!raw || typeof raw !== 'object') continue
    const msg = raw as { content?: unknown; role?: string }
    const role = msg.role === 'assistant' ? 'assistant' : 'user'
    if (typeof msg.content === 'string') {
      messages.push({ content: msg.content, role })
      continue
    }
    if (!Array.isArray(msg.content)) continue
    if (role === 'assistant') {
      const texts: string[] = []
      const calls: { function: { arguments: string; name: string }; id: string; type: 'function' }[] = []
      for (const block of msg.content) {
        if (!block || typeof block !== 'object') continue
        const b = block as Record<string, unknown>
        if (b['type'] === 'text' && typeof b['text'] === 'string') texts.push(b['text'])
        if (b['type'] === 'tool_use') {
          calls.push({
            function: { arguments: JSON.stringify(b['input'] ?? {}), name: String(b['name'] ?? '') },
            id: String(b['id'] ?? ''),
            type: 'function',
          })
        }
      }
      messages.push({ content: texts.join('') || null, role: 'assistant', ...(calls.length ? { tool_calls: calls } : {}) })
      continue
    }
    const texts: string[] = []
    for (const block of msg.content) {
      if (!block || typeof block !== 'object') continue
      const b = block as Record<string, unknown>
      if (b['type'] === 'tool_result') {
        const resultContent =
          typeof b['content'] === 'string'
            ? b['content']
            : Array.isArray(b['content'])
              ? b['content']
                  .map((p) => (typeof p === 'object' && p && 'text' in p ? String((p as { text?: unknown }).text ?? '') : JSON.stringify(p)))
                  .join('\n')
              : JSON.stringify(b['content'] ?? '')
        messages.push({ content: resultContent, role: 'tool', tool_call_id: String(b['tool_use_id'] ?? '') })
      } else if (b['type'] === 'text' && typeof b['text'] === 'string') {
        texts.push(b['text'])
      }
    }
    if (texts.length) messages.push({ content: texts.join('\n'), role: 'user' })
  }
  const rawTools = Array.isArray(body['tools']) ? body['tools'] : []
  const tools = rawTools
    .filter((tool): tool is Record<string, unknown> => !!tool && typeof tool === 'object' && typeof (tool as Record<string, unknown>)['name'] === 'string')
    .map((tool) => ({
      function: {
        description: typeof tool['description'] === 'string' ? tool['description'] : '',
        name: String(tool['name']),
        parameters: (tool['input_schema'] as Record<string, unknown>) ?? { properties: {}, type: 'object' },
      },
      type: 'function' as const,
    }))
  const model = stripPrefix(String(body['model'] ?? Setup.fable))
  const maxTokens = typeof body['max_tokens'] === 'number' ? body['max_tokens'] : Limits.Boundless.defaultMaxTokens
  return {
    max_tokens: maxTokens,
    messages,
    model,
    stream: Boolean(body['stream']),
    ...(body['stream'] ? { stream_options: { include_usage: true } } : {}),
    ...(typeof body['temperature'] === 'number' ? { temperature: body['temperature'] } : {}),
    ...(tools.length ? { tools } : {}),
  }
}

function responsesToChat(body: Record<string, unknown>) {
  const messages: ChatMessage[] = []
  if (typeof body['instructions'] === 'string' && body['instructions']) messages.push({ content: body['instructions'], role: 'system' })
  const input = body['input']
  if (typeof input === 'string') messages.push({ content: input, role: 'user' })
  else if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== 'object') continue
      const entry = item as Record<string, unknown>
      if (entry['type'] === 'function_call_output') {
        messages.push({ content: String(entry['output'] ?? ''), role: 'tool', tool_call_id: String(entry['call_id'] ?? '') })
      } else if (entry['type'] === 'function_call') {
        messages.push({
          content: null,
          role: 'assistant',
          tool_calls: [
            {
              function: { arguments: String(entry['arguments'] ?? '{}'), name: String(entry['name'] ?? '') },
              id: String(entry['call_id'] ?? ''),
              type: 'function',
            },
          ],
        })
      } else {
        const role = entry['role'] === 'assistant' ? 'assistant' : entry['role'] === 'system' ? 'system' : 'user'
        const text =
          typeof entry['content'] === 'string'
            ? entry['content']
            : Array.isArray(entry['content'])
              ? entry['content'].map((p) => (typeof p === 'object' && p && 'text' in p ? String((p as { text?: unknown }).text ?? '') : '')).join('')
              : ''
        if (text) messages.push({ content: text, role })
      }
    }
  }
  const rawTools = Array.isArray(body['tools']) ? body['tools'] : []
  const tools = rawTools
    .filter((tool): tool is Record<string, unknown> => !!tool && typeof tool === 'object' && typeof (tool as Record<string, unknown>)['name'] === 'string')
    .map((tool) => ({
      function: {
        description: typeof tool['description'] === 'string' ? tool['description'] : '',
        name: String(tool['name']),
        parameters: (tool['parameters'] as Record<string, unknown>) ?? { properties: {}, type: 'object' },
      },
      type: 'function' as const,
    }))
  const model = stripPrefix(String(body['model'] ?? Setup.sol))
  const maxTokens = typeof body['max_output_tokens'] === 'number' ? body['max_output_tokens'] : Limits.Boundless.defaultMaxTokens
  return {
    max_tokens: maxTokens,
    messages,
    model,
    stream: Boolean(body['stream']),
    ...(body['stream'] ? { stream_options: { include_usage: true } } : {}),
    ...(tools.length ? { tools } : {}),
  }
}

function stopReason(finish: string | null | undefined) {
  if (finish === 'tool_calls') return 'tool_use'
  if (finish === 'length') return 'max_tokens'
  return 'end_turn'
}

function chatToAnthropic(data: Record<string, unknown>, model: string) {
  const choices = Array.isArray(data['choices']) ? data['choices'] : []
  const first = (choices[0] ?? {}) as { finish_reason?: string; message?: ChatMessage }
  const msg = first.message
  const content: Record<string, unknown>[] = []
  if (typeof msg?.content === 'string' && msg.content) content.push({ text: msg.content, type: 'text' })
  for (const tc of msg?.tool_calls ?? []) {
    let input: unknown = {}
    try {
      input = JSON.parse(tc.function.arguments || '{}')
    } catch {
      input = {}
    }
    content.push({ id: tc.id, input, name: tc.function.name, type: 'tool_use' })
  }
  const usage = (data['usage'] ?? {}) as { completion_tokens?: number; prompt_tokens?: number }
  return {
    content,
    id: String(data['id'] ?? 'msg_' + crypto.randomUUID().slice(0, Limits.Boundless.idSlice)),
    model,
    role: 'assistant',
    stop_reason: stopReason(first.finish_reason),
    stop_sequence: null,
    type: 'message',
    usage: { input_tokens: usage.prompt_tokens ?? 0, output_tokens: usage.completion_tokens ?? 0 },
  }
}

function chatToResponses(data: Record<string, unknown>, model: string) {
  const choices = Array.isArray(data['choices']) ? data['choices'] : []
  const first = (choices[0] ?? {}) as { message?: ChatMessage }
  const msg = first.message
  const output: Record<string, unknown>[] = []
  if (typeof msg?.content === 'string' && msg.content) {
    output.push({
      content: [{ text: msg.content, type: 'output_text' }],
      id: 'msg_' + crypto.randomUUID().slice(0, Limits.Boundless.idSlice),
      role: 'assistant',
      status: 'completed',
      type: 'message',
    })
  }
  for (const tc of msg?.tool_calls ?? []) {
    output.push({
      arguments: tc.function.arguments || '{}',
      call_id: tc.id,
      id: 'fc_' + tc.id,
      name: tc.function.name,
      status: 'completed',
      type: 'function_call',
    })
  }
  const usage = (data['usage'] ?? {}) as { completion_tokens?: number; prompt_tokens?: number }
  return {
    id: String(data['id'] ?? 'resp_' + crypto.randomUUID().slice(0, Limits.Boundless.idSlice)),
    model,
    object: 'response',
    output,
    status: 'completed',
    usage: {
      input_tokens: usage.prompt_tokens ?? 0,
      output_tokens: usage.completion_tokens ?? 0,
      total_tokens: (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0),
    },
  }
}

async function recordSpend(env: Cloudflare.Env, swarm: string | undefined, model: string, inputTokens: number, outputTokens: number) {
  if (!swarm || (inputTokens <= 0 && outputTokens <= 0)) return
  const map = await prices(env)
  const key = model.startsWith('boundless/') ? model : 'boundless/' + model
  const price = map?.get(key)
  if (!price) return
  const usd = inputTokens * price.input + outputTokens * price.output
  const micro = BigInt(Math.ceil(usd * Limits.Boundless.microScale))
  if (micro > 0n) await Wallet.spend(env, swarm, micro)
}

function streamChatToAnthropic(upstream: ReadableStream<Uint8Array>, model: string, onUsage: (input: number, output: number) => void) {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  let buffer = ''
  let started = false
  let textIndex = -1
  let nextIndex = 0
  const toolIndices = new Map<number, number>()
  let finish = 'end_turn'
  let inputTokens = 0
  let outputTokens = 0
  const msgId = 'msg_' + crypto.randomUUID().slice(0, Limits.Boundless.idSlice)
  const emit = (controller: TransformStreamDefaultController<Uint8Array>, event: string, data: unknown) => {
    controller.enqueue(encoder.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'))
  }
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    flush(controller) {
      if (!started) {
        emit(controller, 'message_start', {
          message: {
            content: [],
            id: msgId,
            model,
            role: 'assistant',
            stop_reason: null,
            stop_sequence: null,
            type: 'message',
            usage: { input_tokens: inputTokens, output_tokens: 0 },
          },
          type: 'message_start',
        })
      }
      if (textIndex >= 0) emit(controller, 'content_block_stop', { index: textIndex, type: 'content_block_stop' })
      for (const index of toolIndices.values()) emit(controller, 'content_block_stop', { index, type: 'content_block_stop' })
      emit(controller, 'message_delta', { delta: { stop_reason: finish, stop_sequence: null }, type: 'message_delta', usage: { output_tokens: outputTokens } })
      emit(controller, 'message_stop', { type: 'message_stop' })
      onUsage(inputTokens, outputTokens)
    },
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line.startsWith('data:')) continue
        const payload = line.slice('data:'.length).trim()
        if (!payload || payload === '[DONE]') continue
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(payload) as Record<string, unknown>
        } catch {
          continue
        }
        const usage = parsed['usage'] as { completion_tokens?: number; prompt_tokens?: number } | undefined
        if (usage) {
          if (typeof usage.prompt_tokens === 'number') inputTokens = usage.prompt_tokens
          if (typeof usage.completion_tokens === 'number') outputTokens = usage.completion_tokens
        }
        if (!started) {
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
              usage: { input_tokens: inputTokens, output_tokens: 0 },
            },
            type: 'message_start',
          })
        }
        const choice = (Array.isArray(parsed['choices']) ? parsed['choices'][0] : undefined) as
          | {
              delta?: { content?: string; tool_calls?: { function?: { arguments?: string; name?: string }; id?: string; index?: number }[] }
              finish_reason?: string
            }
          | undefined
        if (!choice) continue
        if (choice.finish_reason) finish = stopReason(choice.finish_reason)
        const delta = choice.delta
        if (typeof delta?.content === 'string' && delta.content) {
          if (textIndex < 0) {
            textIndex = nextIndex++
            emit(controller, 'content_block_start', { content_block: { text: '', type: 'text' }, index: textIndex, type: 'content_block_start' })
          }
          emit(controller, 'content_block_delta', { delta: { text: delta.content, type: 'text_delta' }, index: textIndex, type: 'content_block_delta' })
        }
        for (const tc of delta?.tool_calls ?? []) {
          const slot = tc.index ?? 0
          let blockIndex = toolIndices.get(slot)
          if (blockIndex === undefined) {
            if (textIndex >= 0) {
              emit(controller, 'content_block_stop', { index: textIndex, type: 'content_block_stop' })
              textIndex = -1
            }
            blockIndex = nextIndex++
            toolIndices.set(slot, blockIndex)
            emit(controller, 'content_block_start', {
              content_block: { id: tc.id ?? 'toolu_' + slot, input: {}, name: tc.function?.name ?? '', type: 'tool_use' },
              index: blockIndex,
              type: 'content_block_start',
            })
          }
          if (tc.function?.arguments) {
            emit(controller, 'content_block_delta', {
              delta: { partial_json: tc.function.arguments, type: 'input_json_delta' },
              index: blockIndex,
              type: 'content_block_delta',
            })
          }
        }
      }
    },
  })
  return upstream.pipeThrough(transform)
}

function swarmOfAccount(account: string | undefined) {
  if (!account) return undefined
  const match = /^swarm-([a-z0-9]+)$/.exec(account)
  return match?.[1]
}

export function egress(env: Cloudflare.Env) {
  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      if (url.pathname === '/metrics') return Response.json({ ok: true, provider: 'boundless' })
      if (url.pathname !== '/model') return new Response('Not found', { status: Limits.Http.missing })
      let dispatch: { authority?: { account_id?: string }; model?: string; provider?: string } = {}
      try {
        dispatch = JSON.parse(request.headers.get('x-nanocode-model') ?? '{}') as typeof dispatch
      } catch {
        dispatch = {}
      }
      const swarm = swarmOfAccount(dispatch.authority?.account_id)
      const provider = dispatch.provider ?? 'claude'
      const rawBody = (await request.json()) as Record<string, unknown>
      const requestedModel = String(rawBody['model'] ?? dispatch.model ?? Setup.fable)
      const chatPayload = provider === 'codex' ? responsesToChat(rawBody) : anthropicToChat(rawBody)
      const upstream = await mppFetch(env, baseUrl(env) + '/chat/completions', {
        body: JSON.stringify(chatPayload),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
        signal: request.signal,
      })
      if (!upstream.ok) {
        const text = await upstream.text().catch(() => '')
        return new Response(
          JSON.stringify({
            error: {
              message: 'Boundless HTTP ' + upstream.status + ': ' + text.slice(0, Limits.Provider.messageMost),
              type: upstream.status === Limits.Http.paymentRequired ? 'billing_error' : 'api_error',
            },
            type: 'error',
          }),
          { headers: { 'content-type': 'application/json' }, status: upstream.status },
        )
      }
      if (chatPayload.stream && upstream.body && provider !== 'codex') {
        const body = streamChatToAnthropic(upstream.body, requestedModel, (inp, out) => {
          void recordSpend(env, swarm, requestedModel, inp, out)
        })
        return new Response(body, { headers: { 'cache-control': 'no-store', 'content-type': 'text/event-stream; charset=utf-8' }, status: Limits.Http.ok })
      }
      const data = (await upstream.json()) as Record<string, unknown>
      const usage = (data['usage'] ?? {}) as { completion_tokens?: number; prompt_tokens?: number }
      await recordSpend(env, swarm, requestedModel, usage.prompt_tokens ?? 0, usage.completion_tokens ?? 0)
      const translated = provider === 'codex' ? chatToResponses(data, requestedModel) : chatToAnthropic(data, requestedModel)
      return Response.json(translated)
    },
  }
}
