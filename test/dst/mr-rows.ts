import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { AgentRuntime, type Contracts } from 'nanocode-ts'
import { Sql } from 'nanocode-ts/node'
import { recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = {
  promptMost: 200000,
  reopenChance: 0.05,
  replyMost: 2048,
  scopeMost: 200,
  turnsLeast: 60,
  turnsMost: 120,
  valueLimits: [1 << 14, 1 << 15, 1 << 16],
}

const encoder = new TextEncoder()

let unreported = false

let compiled: Promise<WebAssembly.Module> | undefined

function wasm() {
  return (compiled ??= (WebAssembly as unknown as { compile(bytes: Uint8Array): Promise<WebAssembly.Module> }).compile(
    readFileSync(createRequire(import.meta.url).resolve('nanocode-ts/nanocode_wasm.wasm')),
  ))
}

function bound(values: readonly Contracts.SqlValue[]) {
  let bytes = 0
  for (const value of values) {
    if (typeof value === 'string') bytes += encoder.encode(value).length
    else if (value instanceof ArrayBuffer) bytes += value.byteLength
    else if (typeof value === 'number') bytes += BigInt64Array.BYTES_PER_ELEMENT
  }
  return bytes
}

function words(random: ReturnType<typeof rng>, length: number) {
  let text = ''
  while (text.length < length) text += Math.floor(random.next() * 2 ** 32).toString(36) + ' '
  return text
}

function reply(text: string, step: number) {
  const events: [string, unknown][] = [
    [
      'message_start',
      {
        message: {
          content: [],
          id: 'm' + step,
          model: 'claude-haiku-5-5',
          role: 'assistant',
          stop_reason: null,
          stop_sequence: null,
          type: 'message',
          usage: { input_tokens: 8, output_tokens: 0 },
        },
        type: 'message_start',
      },
    ],
    ['content_block_start', { content_block: { text: '', type: 'text' }, index: 0, type: 'content_block_start' }],
    ['content_block_delta', { delta: { text, type: 'text_delta' }, index: 0, type: 'content_block_delta' }],
    ['content_block_stop', { index: 0, type: 'content_block_stop' }],
    ['message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, type: 'message_delta', usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }],
  ]
  const body = events.map(([name, data]) => 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n').join('')
  return new Response(encoder.encode(body), { headers: { 'content-type': 'text/event-stream' } })
}

async function rows(seed: string): Promise<Outcome> {
  const random = rng(seed, 'rows')
  const { fail, violations } = recorder()
  const valueLimit = random.pick(limits.valueLimits)
  const scope = 's' + 'x'.repeat(random.int(0, limits.scopeMost))
  const host = Sql.open(':memory:', { valueLimit })
  const sql: Contracts.SqlHost = {
    ...(host.dialect === undefined ? {} : { dialect: host.dialect }),
    ...(unreported ? {} : { value_limit: valueLimit }),
    transaction(kind, operation, statements, access) {
      for (const [query, ...values] of statements) {
        const bytes = bound(values)
        if (bytes > valueLimit) fail('row over limit', 'a statement bound ' + bytes + ' bytes over the ' + valueLimit + '-byte limit: ' + query.slice(0, 80))
      }
      return host.transaction(kind, operation, statements, access)
    },
  }
  const module = await wasm()
  let step = 0
  const open = async () => {
    const runtime = await AgentRuntime.instantiate(module, sql, { published() {} })
    await runtime.open(
      {
        code_mode: false,
        endpoint: 'https://api.anthropic.com/v1/messages',
        hands: false,
        model: 'claude-haiku-5-5',
        provider: 'claude',
        scope,
        session_id: '01a22500-0000-7000-8000-00000000000' + (seed.length % 10),
        subscription: false,
        tools: [],
      },
      { dispatch: async () => reply(words(random, random.int(1, limits.replyMost)), step++) },
    )
    return runtime
  }
  let runtime = await open()
  const turns = random.int(limits.turnsLeast, limits.turnsMost)
  let done = 0
  try {
    for (; done < turns && !violations.length; done++) {
      const id = 't' + done
      await runtime.submit(scope, { metadata: {}, prompt: words(random, random.int(1, limits.promptMost)), request_id: id })
      for (let next = (await runtime.pending(scope))[0]; next; next = (await runtime.pending(scope))[0]) await runtime.drive(next.report.request_id)
      const report = (await runtime.turn(scope, id))?.report
      if (report?.status !== 'completed') fail('session stopped', 'turn ' + done + ' ended ' + JSON.stringify(report).slice(0, 300))
      if (random.chance(limits.reopenChance)) {
        await runtime.dispose()
        runtime = await open()
      }
    }
  } catch (error) {
    fail('session stopped', 'turn ' + done + ' threw ' + String((error as Error)?.message ?? error).slice(0, 300))
  } finally {
    await runtime.dispose().catch(() => undefined)
    host.close()
  }
  return { steps: done, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { rows }

export const canaries: Canary[] = [
  {
    flip: () => {
      unreported = true
      return () => {
        unreported = false
      }
    },
    invariant: 'row over limit',
    name: 'rows.unreported',
    scenario: 'rows',
    seeds: ['1', '2', '3'],
  },
]
