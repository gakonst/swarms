import { registerHooks } from 'node:module'
import type * as Phase from '../../src/worker/Phase.ts'
import type * as TurnsModule from '../../src/worker/Turns.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

async function turns(seed: string): Promise<Outcome> {
  const random = rng('turns', seed)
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

  const Turns = await load<typeof TurnsModule>('src/worker/Turns.ts')

  function left(usd: string) {
    return BigInt(Math.round(Number(usd) * 1_000_000))
  }

  applied()
  const dstCases: [string, (t: { after: (fn: () => unknown) => void }) => Promise<void> | void][] = [
    [
      "failed turns never stop the swarm: the board opens each again after its retry's backoff, doubling from 15 s, eight times before the agent is replaced",
      async (_t) => {
        const Work = await import('../../src/worker/Work.ts')
        a.deepEqual(
          [1, 2, 3, 4, 8].map((attempts) => Work.delay(Turns.retry, attempts)),
          [15_000, 30_000, 60_000, 120_000, 1_920_000],
        )
        a.equal(Turns.retry.maxAttempts, 8)
      },
    ],
    [
      'two failed turns in a row from restarts, host crashes or stalls, with a crash among them, make the session unusable, counted again after a rotation',
      async (_t) => {
        const said = 'the turn restarted 4 times without progress'
        const stalled = 'The agent made no model call or tool call for 30 minutes, so the swarm stopped the turn to start another.'
        a.ok(Turns.crashed(said))
        a.ok(Turns.crashed('The session was reset after its host crashed four times in a row while running a code cell.'))
        a.ok(Turns.crashed('Tool execution interrupted by a host crash; outcome unknown.'))
        a.ok(Turns.unusable(stalled))
        a.ok(!Turns.crashed(stalled))
        a.ok(!Turns.unusable('vercel failed upstream'))
        a.ok(!Turns.unusable(null))
        const kv = new Map<string, unknown>()
        let turns = [
          { message: said, started_at: 20, status: 'failed' },
          { message: stalled, started_at: 10, status: 'failed' },
          { message: null, started_at: 5, status: 'completed' },
        ]
        const self = {
          ctx: {
            storage: {
              sql: {
                exec: (_query: string, since: number, limit: number) => ({ toArray: () => turns.filter((turn) => turn.started_at >= since).slice(0, limit) }),
              },
            },
          },
          agent: () => undefined,
          kv: { get: (key: string) => kv.get(key) },
        } as never
        a.equal(Turns.unusables(self), 2)
        kv.set('renewedAt', 15)
        a.equal(Turns.unusables(self), 1)
        kv.delete('renewedAt')
        turns = [turns[1]!, turns[1]!, turns[2]!]
        a.equal(Turns.unusables(self), 0)
      },
    ],
    [
      "a turn the gateway refused because the swarm's credit ran out counts as out of money",
      async (_t) => {
        a.ok(
          Turns.broke(
            'Responses HTTPS request was rejected with HTTP 402: {"error":{"message":"This app\'s credit has $0 left and this request holds $0.002325. Send MACH"}}',
          ),
        )
        a.ok(Turns.broke('vercel/openai/gpt-6-luna failed upstream at vercel with HTTP 402'))
        a.ok(Turns.broke('Messages HTTP 402: billing_error: The gateway cannot verify the active session for this agent call, so nothing pays for it.'))
        a.equal(
          Turns.classify('the turn restarted 4 times without progress', [
            'A model call failed: vercel/anthropic/claude-fable-5.2 failed upstream with HTTP 402: AI Gateway requires a positive credit balance',
          ]),
          'billing',
        )
        a.equal(
          Turns.classify('the turn restarted 4 times without progress', [
            "A model call failed: Messages HTTP 429: This request would exceed your account's monthly spend limit.",
          ]),
          'plan_limit',
        )
        a.equal(Turns.classify('the turn restarted 4 times without progress', ['A model call failed: HTTP 503 service unavailable']), 'provider')
        a.equal(Turns.classify('the turn restarted 4 times without progress', []), 'crash')
        const Wallet = await import('../../src/worker/Wallet.ts')
        const k1 = await Wallet.deriveKey('0x' + '11'.repeat(32), '15b9068e09f8')
        const k2 = await Wallet.deriveKey('0x' + '11'.repeat(32), '3b5af5c04c6c')
        const k1Again = await Wallet.deriveKey('0x' + '11'.repeat(32), '15b9068e09f8')
        a.equal(k1, k1Again)
        a.notEqual(k1, k2)
        a.ok(Turns.broke('Boundless was not paid: fetch failed'))
        a.ok(!Turns.broke(null))
        a.ok(Turns.broke('Messages stream error api_error: Boundless was not paid: No method found for challenges: tempo.session'))
        a.ok(
          Turns.broke(
            'Messages HTTP 503: {"error":{"message":"Tempo Agents cannot pay the network fee to open your key\'s channel right now: its fee sponsor is out of funds.","type":"api_error"},"type":"error"}',
          ),
        )
        a.ok(
          Turns.sponsorless(
            "Messages HTTP 503: Tempo Agents cannot pay the network fee to open your key's channel right now: its fee sponsor is out of funds.",
          ),
        )
        a.ok(!Turns.sponsorless('Boundless was not paid: fetch failed'))
      },
    ],
    [
      "a refused payment's wake doubles from 10 minutes, but a fee-sponsor outage retries every 15 minutes at most",
      async (_t) => {
        a.deepEqual(
          [1, 2, 3, 8].map((attempts) => Turns.wakeIn(attempts, false) / 60_000),
          [10, 20, 40, 1280],
        )
        a.deepEqual(
          [1, 2, 3, 8, 50].map((attempts) => Turns.wakeIn(attempts, true) / 60_000),
          [10, 15, 15, 15, 15],
        )
      },
    ],
    [
      'a swarm paused for money reads its credit once its calls are over, and goes on when enough came back',
      async (_t) => {
        const now = Date.now()
        const swarm = (left: string, pause: Phase.Pause, at = now - 60_000, settled?: number) => {
          let run: Phase.Run = { at, pause, settled, state: 'paused' }
          const requests: string[] = []
          const self = {
            agent: () => undefined,
            beacon: () => undefined,
            env: {
              DB: { prepare: () => ({ bind: () => ({ run: async () => ({}) }) }) },
              RUNTIME_FETCH: {
                fetch: async (request: Request) => {
                  requests.push(new URL(request.url).pathname)
                  const path = new URL(request.url).pathname
                  if (path === '/api/keys/backings') return Response.json({ backings: [], left: '0', spent: '0' })
                  if (path === '/api/keys/credit/deposits') return Response.json({ deposits: [] })
                  return Response.json(path === '/api/keys/credit' ? { deposited: '1', left, spent: '0' } : { hands: [] })
                },
              },
              GATEWAY_URL: 'https://gateway.test',
              SWARMS_WALLET_SEED: 'test',
            },
            kv: { get: () => undefined, put: () => undefined },
            remember: () => undefined,
            run: () => run,
            set: (next: Phase.Run) => void (run = next),
          }
          return { requests, run: () => run, settle: () => Turns.settle(self as never, row, run as Phase.Paused) }
        }
        const row = {
          balance: 10_000_000,
          id: 'abc123abc123',
          machines: 0,
          pool_left: Number(left('0.03')),
          pool_spent: 0,
          setup: null,
          sponsor_left: 0,
          sponsor_spent: 0,
          spent: 0,
        } as never
        const pause = { left: '30000', wake: null, why: 'money' } as const

        const early = swarm('0.03', pause, now - 5_000)
        const waited = await early.settle()
        a.ok(waited !== null && waited >= now + 9_000 && waited <= now + 11_000)
        a.equal(early.requests.length, 0)

        const short = swarm('0.03', pause)
        a.equal(await short.settle(), null)
        a.ok(short.requests.includes('/api/keys/credit'))
        const settled = short.run()
        a.ok(settled.state === 'paused' && settled.settled !== undefined && settled.settled >= now)
        a.equal(await short.settle(), null)
        a.equal(short.requests.filter((path) => path === '/api/keys/credit').length, 1)

        const back = swarm('0.40', pause)
        a.equal(await back.settle(), null)
        a.equal(back.run().state, 'waiting')

        for (const balance of [undefined, '10000000']) {
          const refused = swarm('9.76', { balance, left: '9760000', needs: '440960', wake: null, why: 'money' })
          a.equal(await refused.settle(), now - 60_000 + 600_000)
          a.equal(refused.run().state, 'paused')
          const old = swarm('9.76', { balance, left: '9760000', needs: '440960', wake: null, why: 'money' }, now - 600_000)
          a.equal(await old.settle(), null)
          a.equal(old.run().state, 'waiting')
        }

        const ridden = swarm('9.76', { balance: '9000000', left: '9760000', needs: '440960', wake: null, why: 'money' })
        a.equal(await ridden.settle(), null)
        a.equal(ridden.run().state, 'waiting')

        const unfunded = swarm('5', { why: 'unfunded' }, now - 60_000, now - 60_000)
        a.equal(await unfunded.settle(), null)
        a.equal(unfunded.requests.length, 0)

        const later = swarm('0.03', pause, now - 3_600_000, now - 660_000)
        a.equal(await later.settle(), null)
        a.deepEqual(later.requests.sort(), ['/api/keys/backings', '/api/keys/credit', '/api/keys/credit/deposits'])
        const read = later.run()
        a.ok(read.state === 'paused' && read.settled !== undefined && read.settled >= now)

        const found = swarm('5', { why: 'unfunded' }, now - 3_600_000, now - 660_000)
        a.equal(await found.settle(), null)
        a.equal(found.run().state, 'waiting')
      },
    ],
    [
      'a pause written after its machine sweep is refused when another write moved the run during the sweep',
      async (_t) => {
        const Run = await import('../../src/worker/machines/Run.ts')
        const kept = new Map<string, unknown>()
        const kv = {
          delete: (key: string) => kept.delete(key),
          get: (key: string) => kept.get(key),
          put: (key: string, value: unknown) => kept.set(key, value),
        }
        const store = Run.kv(kv as never)
        Run.write(store, { since: 1, state: 'waiting', until: 0 }, 0)
        let moved = false
        const self = {
          ctx: {
            storage: { getAlarm: async () => null, setAlarm: async () => undefined, sql: { exec: () => ({ one: () => ({ n: 1 }), toArray: () => [] }) } },
          },
          env: {
            RUNTIME_FETCH: {
              fetch: async () => {
                if (!moved) Run.write(store, { since: 1, state: 'waiting', until: 5 }, Run.rev(Run.read(store)))
                moved = true
                return Response.json({ sandboxes: [] })
              },
            },
            GATEWAY_URL: 'https://gateway.test',
            SWARMS_WALLET_SEED: 'test',
          },
          kv,
          last: () => 0,
          run: () => Run.read(store),
          set: (next: Phase.Run, expect: number) => Run.write(store, next, expect),
        }
        let refused = ''
        try {
          await Turns.hold(self as never, { id: 'abc123abc123' } as never, { failures: 3, why: 'rest' }, Run.rev(Run.read(store)))
        } catch (error) {
          refused = error instanceof Run.Refused ? error.kind : String(error)
        }
        a.ok(moved)
        a.equal(refused, 'Stale')
        a.deepEqual([Run.read(store).state, Run.rev(Run.read(store))], ['waiting', 2])
      },
    ],
    [
      'a money pause has one cause: an outage at the end of a turn never also waits on the fee sponsor, and hold refuses a pause with two',
      async (_t) => {
        const Phase = await import('../../src/worker/Phase.ts')
        const now = Date.now()
        const provider = { message: 'HTTP 402: spend limit', name: 'e2b' as const, spent: true, tries: 1 }
        const facts = { balance: '1', commits: [], left: '0', needs: '5', pushed: '', refused: true, short: false, spent: '0', sponsor: true }
        const down = Turns.owed({ ...facts, provider }, now)
        a.ok(Phase.single(down))
        a.ok(down.why === 'money' && down.provider !== undefined && down.sponsor === undefined)
        const sponsor = Turns.owed(facts, now)
        a.ok(sponsor.why === 'money' && sponsor.sponsor === true && sponsor.provider === undefined)
        let threw = ''
        try {
          await Turns.hold({} as never, {} as never, { left: '0', provider, sponsor: true, wake: null, why: 'money' }, 0)
        } catch (error) {
          threw = String(error)
        }
        a.match(threw, /one cause/)
      },
    ],
    [
      'a paused swarm funded while it reads its money keeps its reread due instead of writing the old read over it',
      async (_t) => {
        const Run = await import('../../src/worker/machines/Run.ts')
        const now = Date.now()
        const kept = new Map<string, unknown>()
        const store = Run.kv({
          delete: (key: string) => kept.delete(key),
          get: (key: string) => kept.get(key),
          put: (key: string, value: unknown) => kept.set(key, value),
        } as never)
        Run.write(store, { at: now - 3_600_000, pause: { left: '30000', wake: null, why: 'money' }, settled: now - 660_000, state: 'paused' }, 0)
        let funded = false
        const self = {
          agent: () => undefined,
          beacon: () => undefined,
          env: {
            DB: { prepare: () => ({ bind: () => ({ run: async () => ({}) }) }) },
            RUNTIME_FETCH: {
              fetch: async (request: Request) => {
                const path = new URL(request.url).pathname
                const run = Run.read(store)
                if (!funded && run.state === 'paused') Run.write(store, { at: run.at, pause: run.pause, state: 'paused' }, Run.rev(run))
                funded = true
                if (path === '/api/keys/backings') return Response.json({ backings: [], left: '0', spent: '0' })
                if (path === '/api/keys/credit/deposits') return Response.json({ deposits: [] })
                return Response.json(path === '/api/keys/credit' ? { deposited: '1', left: '0.03', spent: '0' } : { hands: [] })
              },
            },
            GATEWAY_URL: 'https://gateway.test',
            SWARMS_WALLET_SEED: 'test',
          },
          kv: { get: () => undefined, put: () => undefined },
          remember: () => undefined,
          run: () => Run.read(store),
          set: (next: Phase.Run, expect: number) => Run.write(store, next, expect),
        }
        const row = {
          balance: 10_000_000,
          id: 'abc123abc123',
          machines: 0,
          pool_left: 30_000,
          pool_spent: 0,
          setup: null,
          sponsor_left: 0,
          sponsor_spent: 0,
          spent: 0,
        }
        const read = Run.read(store)
        a.equal(await Turns.settle(self as never, row as never, read as never), null)
        a.ok(funded)
        const after = Run.read(store)
        a.ok(after.state === 'paused' && after.settled === undefined, 'the reread the money asked for was overwritten: ' + JSON.stringify(after))
      },
    ],
    [
      "settledUsd reads the turn's settled spend from the gateway's turn report",
      async (_t) => {
        a.equal(Turns.settledUsd({ request_id: 'agt_1:10', spent_usd: 0.092138, status: 'completed' }), 92138n)
        a.equal(Turns.settledUsd({ request_id: 'agt_1:10', spent_usd: 0, status: 'completed' }), 0n)
        a.equal(Turns.settledUsd({ request_id: 'agt_1:10', status: 'completed' }), undefined)
        a.equal(Turns.settledUsd({ request_id: 'agt_1:10', spent_usd: -1, status: 'completed' }), undefined)
        a.equal(Turns.settledUsd(undefined), undefined)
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

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { turns }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant(
      'turns.turns',
      'src/worker/Turns.ts',
      "return typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 ? Memo.units(usd.toFixed(Limits.SharedMemo.decimals)) : undefined",
      "return typeof usd !== 'number' && Number.isFinite(usd) && usd >= 0 ? Memo.units(usd.toFixed(Limits.SharedMemo.decimals)) : undefined",
    ),
    invariant: "settledUsd reads the turn's settled spend from the gateway's turn report",
    name: 'turns.turns',
    scenario: 'turns',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant(
      'turns.hold.fence',
      'src/worker/Turns.ts',
      "self.set({ at, pause, ...(pause.why === 'unfunded' ? { settled: at } : {}), state: 'paused' }, expect)",
      "self.set({ at, pause, ...(pause.why === 'unfunded' ? { settled: at } : {}), state: 'paused' }, Run.rev(self.run()))",
    ),
    invariant: 'a pause written after its machine sweep is refused when another write moved the run during the sweep',
    name: 'turns.hold.fence',
    scenario: 'turns',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant(
      'turns.pause.single',
      'src/worker/Turns.ts',
      '...(provider ? { provider } : sponsor ? { sponsor: true } : {}),',
      '...(provider ? { provider } : {}), ...(sponsor ? { sponsor: true } : {}),',
    ),
    invariant: 'a money pause has one cause: an outage at the end of a turn never also waits on the fee sponsor, and hold refuses a pause with two',
    name: 'turns.pause.single',
    scenario: 'turns',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant(
      'turns.settle.fence',
      'src/worker/Turns.ts',
      "if (paused.state !== 'paused' || Run.rev(paused) !== Run.rev(run)) return null",
      "if (paused.state !== 'paused' || paused.at !== run.at) return null",
    ),
    invariant: 'a paused swarm funded while it reads its money keeps its reread due instead of writing the old read over it',
    name: 'turns.settle.fence',
    scenario: 'turns',
    seeds: ['1', '2', '3'],
  },
]
