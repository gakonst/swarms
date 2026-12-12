import { registerHooks } from 'node:module'
import type * as FollowModule from '../../src/worker/Follow.ts'
import type * as LeadModule from '../../src/worker/machines/Lead.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

async function follow(seed: string): Promise<Outcome> {
  const random = rng('follow', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  const afters: (() => unknown)[] = []
  await load('test/host.ts')

  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'cloudflare:workers'
        ? { shortCircuit: true, url: 'data:text/javascript,export const waitUntil = () => {}; export class DurableObject {}' }
        : next(specifier, context),
  })

  const { world } = await load<typeof import('../run.ts')>('test/run.ts')
  const Follow = await load<typeof FollowModule>('src/worker/Follow.ts')
  const Lead = await load<typeof LeadModule>('src/worker/machines/Lead.ts')

  const self = { kv: { get: () => undefined } } as never

  const sub = (type: string, payload: Record<string, unknown>) =>
    ({ event: { root_session_id: 'agt_1', source: 'subagent', update: { event: { payload, type }, id: 2, type: 'event' } }, seq: 1 }) as never

  function shown(frames: ReturnType<typeof Follow.deltas>) {
    let text = ''
    for (const frame of frames) if (frame.type === 'delta') text = frame.offset === null ? text + frame.delta : text.slice(0, frame.offset) + frame.delta
    return text
  }

  applied()
  const dstCases: [string, (t: { after: (fn: () => unknown) => void }) => Promise<void> | void][] = [
    [
      "a retired agent's cursor or brief never lands on the agent that replaced it",
      async (_t) => {
        const kept = new Map<string, unknown>()
        const kv = {
          delete: (key: string) => kept.delete(key),
          get: (key: string) => kept.get(key),
          put: (key: string, value: unknown) => kept.set(key, value),
        }
        Lead.made(kv as never, { at: 1, briefed: false, cursor: 0, id: 'agt_old', instructed: true, url: 'backers' })
        a.equal(Lead.patch(kv as never, 'agt_old', { cursor: 40 })?.cursor, 40)
        a.ok(Lead.retire(kv as never, 'agt_old'))
        a.equal(Lead.patch(kv as never, 'agt_old', { briefed: true }), undefined)
        a.equal(kept.has('agent'), false)
        Lead.made(kv as never, { at: 2, briefed: false, cursor: 0, id: 'agt_new', instructed: true, url: 'backers' })
        a.equal(Lead.patch(kv as never, 'agt_old', { briefed: true, cursor: 90 }), undefined)
        a.equal(Lead.retire(kv as never, 'agt_old'), false)
        const now = Lead.read(kv as never)
        a.deepEqual([now?.id, now?.cursor, now?.briefed], ['agt_new', 0, false])
      },
    ],

    [
      'a reconnect drains sparse root events and the child log exactly once, without sharing a live cursor',
      async (t) => {
        const base = 4_398_046_511_104
        const turn = 'agt_1:1'
        const message = (seq: number, text: string) => ({
          event: { event: { payload: { text }, type: 'assistant.message' }, source: 'agent' },
          request_id: turn,
          seq,
        })
        const child = {
          event: {
            root_session_id: 'runtime-uuid',
            source: 'subagent',
            update: { event: { payload: { text: 'child' }, type: 'assistant.message' }, id: 2, type: 'event' },
          },
          request_id: turn,
          seq: base + 1,
        }
        const requests: number[] = []
        const stream: number[] = []
        const root = [{ ...message(32768, 'previous turn'), request_id: 'agt_1:0' }, message(65536, 'first')]
        let retired = false
        const w = world((_, url) => {
          const after = Number(url.searchParams.get('after'))
          if (url.searchParams.has('live')) {
            stream.push(after)
            return new Response('data: ' + JSON.stringify(message(6, 'first')) + '\n\n')
          }
          requests.push(after)
          if (retired) Lead.retire(w.swarm.kv, 'agt_1')
          const available = [...root, child, { ...child, seq: base + 2 }].filter((event) => event.seq > after)
          const events = available.slice(0, 2)
          return Response.json({ events, has_more: available.length > events.length, next_cursor: events.at(-1)?.seq ?? after })
        })
        t.after(w.restore)
        const run = { from: 0, n: 1, since: Date.now(), started: Date.now(), state: 'working', turn } as const
        w.swarm.kv.put('run', run)
        w.swarm.kv.put('agent', { briefed: true, cursor: base, id: 'agt_1', url: '' })
        w.swarm.kv.put('subagents', { agent: 'agt_1', list: [{ agent_id: 2, role: 'worker' }] })
        const listen = () => Follow.listen(w.swarm, { id: 'test' } as never, w.swarm.agent()!, run)
        const replay = () => Follow.replay(w.swarm, 'test', w.swarm.agent()!, run)
        await listen()
        await replay()
        Lead.patch(w.swarm.kv, 'agt_1', { cursor: base + 2 })
        root.push(message(131072, 'second'))
        await listen()
        await replay()
        await replay()
        a.deepEqual(stream, [0, 6])
        a.deepEqual(requests, [0, 65536, 65536, base + 2, 131072])
        root.push(message(262144, 'retired'))
        retired = true
        await replay()
        a.deepEqual(
          w.swarm.feed(0).map((entry) => [entry.who, entry.event, entry.text]),
          [
            [null, 65536, 'first'],
            ['worker', base + 1, 'child'],
            ['worker', base + 2, 'child'],
            [null, 131072, 'second'],
          ],
        )
      },
    ],
    [
      'duplicate roles keep distinct lanes across session rotation and runtime UUIDs',
      async (t) => {
        const w = world(() => undefined)
        t.after(w.restore)
        const swarm = w.swarm
        swarm.kv.put('agent', { briefed: true, cursor: 0, id: 'agt_1', url: '' })
        swarm.kv.put('subagents', {
          agent: 'agt_1',
          list: [
            { agent_id: 2, role: 'solver' },
            { agent_id: 1, role: 'solver' },
          ],
        })
        swarm.log('status', 'old', null, { who: 'solver' })
        swarm.feed(0, { who: 'solver' })
        a.equal(swarm.kv.get('sessionSince'), 0)
        swarm.log('status', 'Started a fresh agent session: reset')
        const floor = swarm.last()
        a.equal(swarm.kv.get('sessionSince'), floor)
        swarm.log('status', 'first', null, { who: 'solver' })
        swarm.log('status', 'Started a fresh agent session: branch', null, { who: 'other' })
        a.equal(swarm.kv.get('sessionSince'), floor)
        swarm.kv.delete('sessionSince')
        swarm.log('status', 'unnamed', null, { who: 'subagent 2' })
        const update = { event: { payload: { text: 'second' }, type: 'assistant.message' }, id: 2, type: 'event' }
        const event = { event: { root_session_id: 'runtime-uuid', source: 'subagent', update }, seq: 8 }
        Follow.digest(swarm, event, 'turn')
        update.event.type = 'assistant.delta'
        const delta = Follow.deltas(swarm, event, 'agt_1')[0]
        a.equal(delta?.type === 'delta' && delta.who, 'solver #2')
        const { lanes } = swarm.lanes(['solver', 'solver #2'], 10)
        a.equal(swarm.kv.get('sessionSince'), floor)
        a.deepEqual(
          lanes['solver']?.map((entry) => entry.text),
          ['first'],
        )
        a.deepEqual(
          lanes['solver #2']?.map((entry) => entry.text),
          ['unnamed', 'second'],
        )
        a.deepEqual(
          swarm.feed(0, { who: 'solver #2' }).map((entry) => entry.text),
          ['unnamed', 'second'],
        )
        swarm.kv.put('crew', { ended: {}, names: { 'agt_1:1': 'solver' } })
        swarm.kv.put('agent', { briefed: true, cursor: 0, id: 'agt_2', url: '' })
        const added = { agent: { id: 1, role: 'solver' }, type: 'added' }
        Follow.digest(swarm, { event: { source: 'subagent', update: added }, seq: 1 }, 'turn')
        a.equal(swarm.feed(0).at(-1)?.who, 'solver')
      },
    ],
    [
      'a malformed stream frame is skipped instead of failing the step',
      async (_t) => {
        a.equal(Follow.parsed('{"seq": 3'), undefined)
        a.equal(Follow.parsed('[1]'), undefined)
        a.deepEqual(Follow.parsed('{"seq":3}'), { seq: 3 })
      },
    ],
    [
      'a subagent thinking or tool input stream resent from an offset after a reconnect shows its text once',
      async (_t) => {
        const thinking = [
          sub('reasoning.summary.delta', { item_id: 'rs_1', model_call_index: 3, offset: 0, text: 'Checking the ' }),
          sub('reasoning.summary.delta', { item_id: 'rs_1', model_call_index: 3, offset: 13, text: 'primes' }),
        ]
        const resent = sub('reasoning.summary.delta', { item_id: 'rs_1', model_call_index: 3, offset: 0, text: 'Checking the primes' })
        const frames = [...thinking, resent].flatMap((event) => Follow.deltas(self, event, 'agt_1'))
        a.equal(shown(frames), 'Checking the primes')
        a.deepEqual(
          frames.map((frame) => frame.type === 'delta' && [frame.channel, frame.item, frame.who]),
          [
            ['thinking', 'reasoning:rs_1', 'subagent 2'],
            ['thinking', 'reasoning:rs_1', 'subagent 2'],
            ['thinking', 'reasoning:rs_1', 'subagent 2'],
          ],
        )
        const input = [
          sub('tool.input.delta', { call_id: 'c1', offset: 0, text: '{"code":' }),
          sub('tool.input.delta', { call_id: 'c1', offset: 0, text: '{"code":"x"}' }),
        ].flatMap((event) => Follow.deltas(self, event, 'agt_1'))
        a.equal(shown(input), '{"code":"x"}')
      },
    ],
    [
      'thinking that arrives only as live frames is kept by offset and taken as one thought when its model call ends',
      async (_t) => {
        const kept = new Map<string, unknown>()
        const object = {
          kv: {
            delete: (key: string) => kept.delete(key),
            get: (key: string) => kept.get(key),
            put: (key: string, value: unknown) => kept.set(key, structuredClone(value)),
          },
        } as never
        const frames = [
          sub('reasoning.summary.delta', { item_id: 'rs_1', offset: 0, text: 'Weighing ' }),
          sub('reasoning.summary.delta', { item_id: 'rs_1', offset: 9, text: 'two plans.' }),
          sub('reasoning.summary.delta', { item_id: 'rs_1', offset: 0, text: 'Weighing two plans.' }),
          sub('reasoning.summary.delta', { item_id: 'rs_2', offset: 0, text: ' Picking one.' }),
        ]
        for (const frame of frames.flatMap((event) => Follow.deltas(object, event, 'agt_1')))
          if (frame.type === 'delta') Follow.pondered(object, frame.who, frame.item, frame.offset, frame.delta)
        a.equal(Follow.buffers(object).take('subagent 2'), 'Weighing two plans. Picking one.')
        a.equal(kept.size, 0)
        kept.set('thinking', 'an older ')
        Follow.pondered(object, null, 'reasoning:3', 0, 'thought')
        a.equal(Follow.buffers(object).take(null), 'an older thought')
      },
    ],
    [
      'a working agent with no model or tool call for twenty minutes is noted stalled once in the logs and never in the feed, and progress renews its lease and clears it',
      async (_t) => {
        const Work = await import('../../src/worker/Work.ts')
        const Turns = await import('../../src/worker/Turns.ts')
        const { fresh } = await import('../board.ts')
        const kept = new Map<string, unknown>()
        const logged: string[] = []
        const board = fresh('swarm:abc')
        const started = Date.now() - 30 * 60_000
        await Work.ensure(board, { id: 'turn:1', spec: 'turn 1', terms: { retry: Turns.retry } })
        const claimed = await board.claim('turn:1', { leaseMs: 1_000 })
        a.ok(claimed.ok)
        kept.set('lease', { task: 'turn:1', untilMs: claimed.untilMs })
        const run = { claim: claimed.claim, from: 0, n: 1, since: started, started, state: 'working', task: 'turn:1', turn: 'agt_1:1' } as const
        const object: never = {
          board,
          kv: { get: (key: string) => kept.get(key), put: (key: string, value: unknown) => kept.set(key, value) },
          log: (_kind: string, text: string) => logged.push(text),
          run: () => run,
          working: () => ({ ...Turns.progress(object, run), since: started }),
        } as never
        Follow.advanced(object, 'subagent.added', Date.now())
        await Turns.progressed(object)
        Follow.stalled(object, Date.now())
        Follow.stalled(object, Date.now())
        a.equal(logged.length, 0)
        const noted = kept.get('stallNoted')
        a.equal(typeof noted, 'number')
        Follow.advanced(object, 'model.call.completed', Date.now())
        await Turns.progressed(object)
        a.ok(((await board.task('turn:1'))?.untilMs ?? 0) >= Date.now() + Turns.leaseMs - 1_000)
        Follow.stalled(object, Date.now())
        a.deepEqual([logged.length, kept.get('stallNoted')], [0, noted])
      },
    ],
    [
      'eight model calls in a row that nothing could pay for starve the turn, and one that went through clears the count',
      async (_t) => {
        const kept = new Map<string, unknown>()
        const object = {
          kv: { delete: (key: string) => kept.delete(key), get: (key: string) => kept.get(key), put: (key: string, value: unknown) => kept.set(key, value) },
        } as never
        const failed = {
          error: 'Messages stream error api_error: Boundless was not paid: No method found for challenges: tempo.session. Available: tempo.session',
        }
        for (let count = 0; count < 7; count++) Follow.refused(object, 'model.call.failed', failed)
        Follow.refused(object, 'run.failed', { status: 'failed' })
        Follow.refused(object, 'model.call.failed', { error: 'HTTP 529 overloaded' })
        a.equal(Follow.starved(object), undefined)
        Follow.refused(object, 'model.call.completed', {})
        a.equal(kept.has('unpaid'), false)
        for (let count = 0; count < 8; count++) Follow.refused(object, 'model.call.failed', failed)
        a.match(Follow.starved(object) ?? '', /Boundless was not paid/)
      },
    ],
    [
      'the last model call the gateway failed is kept with its route, status, code and message, and a cancelled call does not replace it',
      async (_t) => {
        const kept = new Map<string, unknown>()
        const object = {
          kv: { delete: (key: string) => kept.delete(key), get: (key: string) => kept.get(key), put: (key: string, value: unknown) => kept.set(key, value) },
        } as never
        const error =
          'Messages HTTP 503: {"error":{"message":"Tempo Agents cannot pay the network fee to open your key\'s channel right now: its fee sponsor is out of funds.","type":"api_error"},"type":"error"}'
        Follow.refused(object, 'model.call.failed', { error }, 1_000)
        Follow.refused(object, 'model.call.failed', { error: 'the turn was cancelled' }, 2_000)
        a.deepEqual(kept.get('failure'), {
          at: 1_000,
          code: 'api_error',
          message: "Tempo Agents cannot pay the network fee to open your key's channel right now: its fee sponsor is out of funds.",
          route: 'Messages',
          status: 503,
        })
        a.match(Follow.starved(object) ?? 'none', /fee sponsor is out of funds/)
        a.deepEqual(Follow.failure('Messages stream error api_error: Boundless was not paid: fetch failed', 3), {
          at: 3,
          code: 'api_error',
          message: 'Boundless was not paid: fetch failed',
          route: 'Messages',
          status: null,
        })
        a.deepEqual(Follow.failure('Responses HTTPS request was rejected with HTTP 402: {"title":"x","code":"payment_failed","detail":"No money."}', 4), {
          at: 4,
          code: 'payment_failed',
          message: 'No money.',
          route: 'Responses',
          status: 402,
        })
      },
    ],
  ]
  for (const [dstName, dstRun] of [...dstCases].sort(() => random.next() - 0.5)) {
    a.as(dstName)
    try {
      await dstRun({ after: (fn) => void afters.push(fn) })
    } catch (error) {
      fail(dstName, String((error as Error)?.stack ?? error).slice(0, 400))
    } finally {
      for (const fn of afters.splice(0).reverse()) await fn()
    }
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { follow }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('follow.child-cursor', 'src/worker/Follow.ts', 'if (event.seq <= child) continue', 'if (event.seq < child) continue'),
    invariant: 'a reconnect drains sparse root events and the child log exactly once, without sharing a live cursor',
    name: 'follow.child-cursor',
    scenario: 'follow',
    seeds: ['1'],
  },
  {
    flip: mutant('follow.lanes', 'src/worker/Swarm.ts', '...match, since()', '...match, 0'),
    invariant: 'duplicate roles keep distinct lanes across session rotation and runtime UUIDs',
    name: 'follow.lanes',
    scenario: 'follow',
    seeds: ['1'],
  },
  {
    flip: mutant(
      'follow.follow',
      'src/worker/Follow.ts',
      "const text = typeof payload['text'] === 'string' ? redact(payload['text']) : ''",
      "const text = typeof payload['text'] !== 'string' ? redact(payload['text']) : ''",
    ),
    invariant: 'thinking that arrives only as live frames is kept by offset and taken as one thought when its model call ends',
    name: 'follow.follow',
    scenario: 'follow',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('follow.lead.same', 'src/worker/machines/Lead.ts', 'if (!now || now.id !== id) return undefined', 'if (!now) return undefined'),
    invariant: "a retired agent's cursor or brief never lands on the agent that replaced it",
    name: 'follow.lead.same',
    scenario: 'follow',
    seeds: ['1', '2', '3'],
  },
]
