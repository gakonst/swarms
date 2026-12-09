import { registerHooks } from 'node:module'
import { Permissions } from 'accounts'

function hookCf() {
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'cloudflare:workers'
        ? { shortCircuit: true, url: 'data:text/javascript,export const waitUntil = () => {}; export class DurableObject {}; export class WorkerEntrypoint {}' }
        : next(specifier, context),
  })
}
import { Credential } from 'mppx'
import { createJsonChannelStore, Mppx, tempo } from 'mppx/client'
import { open as openD1 } from '../d1.ts'
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, keccak256, pad, parseAbiParameters, toBytes, toHex } from 'viem'
import { Abis } from 'viem/tempo'
import type * as CreditModule from '../../src/shared/Credit.ts'
import type * as LimitsModule from '../../src/shared/Limits.ts'
import type * as LendModule from '../../src/web/lend.ts'
import type * as TrayModule from '../../src/web/tray.ts'
type WebWalletApi = {
  machChannelPlan(
    config: unknown,
    input: { amount: bigint; to: `0x${string}` },
    channel: { escrow: `0x${string}`; feeToken: `0x${string}`; operator: `0x${string}`; payee: `0x${string}`; token: `0x${string}` },
    balances: Partial<Record<'mach' | 'ousd' | 'pathusd' | 'usdce', bigint>>,
    openData: `0x${string}`,
  ): {
    calls: { data: `0x${string}`; to: `0x${string}` }[]
    feeToken: `0x${string}`
    limits: { limit: bigint | `${number}`; token: `0x${string}` }[]
  }
}
import type * as BoundlessModule from '../../src/worker/Boundless.ts'
import type * as ChainModule from '../../src/worker/Chain.ts'
import type * as FairEgressModule from '../../src/worker/FairEgress.ts'
import type * as OperationsModule from '../../src/worker/Operations.ts'
import type * as PoolModule from '../../src/worker/Pool.ts'
import type * as WalletModule from '../../src/worker/Wallet.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const named = {
  chain: 'MACH channel open passes Tempo AccountKeychain spending limits, call scopes, TIP-1035 single deduction, and TIP-403 policy',
  createWallet: 'Operations.create returns the swarm wallet so brand-new swarms can be backed with MACH without locking funds to Chain.recipient',
  doBeforeDb: 'Wallet.credited stores MACH channels in Channels DO before D1 insert so transient DO failures never orphan a channel',
  lendChatgpt: 'Lend your account uses a connected ChatGPT account on a Claude swarm immediately via Pool and cross-provider FairEgress translation',
  prepareOpen: 'Operations.transfer prepares TIP20ChannelReserve.open on Chain.escrow for MACH instead of TIP-403-forbidden transferWithMemo',
  receipt404: 'Wallet.credited returns 404 when receipt is not indexed yet (so pay.ts retries) and 400 when reverted',
  rejectRecipient: 'machChannelPlan refuses missing wallet or Chain.recipient as authorizedSigner',
  rotateChannel: 'Boundless and Wallet rotate to a backup MACH channel with headroom when the active channel cannot cover a request',
  saltTag: 'MACH salt embeds the 16-byte Credit.tag so backing notes and tree node rides match after Wallet.credited',
  vaultSeed: 'Boundless.selectPayment resolves SWARMS_WALLET_SEED through Wallet.seed Vault fallback',
}

const channelOpenedTopic = keccak256(toBytes('ChannelOpened(bytes32,address,address,address,address,address,bytes32,bytes32,uint96)'))
const channelOpenedParams = parseAbiParameters('address, address, address, bytes32, bytes32, uint96')
const transferWithMemoTopic = keccak256(toBytes('TransferWithMemo(address,address,uint256,bytes32)'))

type SimCall = { data: `0x${string}`; to: `0x${string}` }

function simulateTempoKeychainTx(input: {
  balances: Record<string, bigint>
  calls: readonly SimCall[]
  chainId: number
  escrow: `0x${string}`
  feeToken: `0x${string}`
  gasFeeMicro: bigint
  limits: readonly { limit: bigint | `${number}`; token: `0x${string}` }[]
  mach: `0x${string}`
  payer: `0x${string}`
}): {
  error?: string
  ok: boolean
  opened?: { authorizedSigner: `0x${string}`; deposit: bigint; operator: `0x${string}`; payee: `0x${string}`; salt: `0x${string}`; token: `0x${string}` }
} {
  const resolved = Permissions.resolve({ expiry: '10m', limits: [...input.limits] }, { chainId: input.chainId })
  const remaining = new Map<string, bigint>()
  for (const entry of resolved.limits ?? []) {
    const key = entry.token.toLowerCase()
    remaining.set(key, (remaining.get(key) ?? 0n) + entry.limit)
  }
  const spend = (token: string, amount: bigint) => {
    const key = token.toLowerCase()
    const left = remaining.get(key) ?? 0n
    if (amount > left) return false
    remaining.set(key, left - amount)
    return true
  }
  const feeKey = input.feeToken.toLowerCase()
  if ((input.balances[feeKey] ?? 0n) < input.gasFeeMicro) return { error: 'InsufficientFeeTokenBalance', ok: false }
  if (!spend(feeKey, input.gasFeeMicro)) return { error: 'SpendingLimitExceeded(fee)', ok: false }

  let opened:
    { authorizedSigner: `0x${string}`; deposit: bigint; operator: `0x${string}`; payee: `0x${string}`; salt: `0x${string}`; token: `0x${string}` } | undefined
  for (const call of input.calls) {
    const selector = call.data.slice(0, 10).toLowerCase()
    const allowed = (resolved.scopes ?? []).some((s) => s.address.toLowerCase() === call.to.toLowerCase() && s.selector?.toLowerCase() === selector)
    if (!allowed) return { error: 'CallNotAllowed(' + call.to + ':' + selector + ')', ok: false }

    if (call.to.toLowerCase() === input.mach.toLowerCase()) {
      const decoded = decodeFunctionData({ abi: Abis.tip20, data: call.data })
      if (decoded.functionName === 'approve') {
        const amount = decoded.args[1] as bigint
        if (!spend(input.mach, amount)) return { error: 'SpendingLimitExceeded(approve)', ok: false }
      } else if (decoded.functionName === 'transfer' || decoded.functionName === 'transferWithMemo') {
        return { error: 'PolicyForbids(TIP-403)', ok: false }
      }
      continue
    }
    if (call.to.toLowerCase() === input.escrow.toLowerCase()) {
      const decoded = decodeFunctionData({ abi: Abis.tip20ChannelReserve, data: call.data })
      if (decoded.functionName === 'open') {
        const [payee, operator, token, deposit, salt, authorizedSigner] = decoded.args as [
          `0x${string}`,
          `0x${string}`,
          `0x${string}`,
          bigint,
          `0x${string}`,
          `0x${string}`,
        ]
        if ((input.balances[token.toLowerCase()] ?? 0n) < deposit) return { error: 'InsufficientBalance', ok: false }
        if (!spend(token, deposit)) return { error: 'SpendingLimitExceeded(open)', ok: false }
        opened = { authorizedSigner, deposit, operator, payee, salt, token }
      }
    }
  }
  return { ok: true, ...(opened ? { opened } : {}) }
}

function makeMemoryChannels(failPutOnce = false) {
  const store = new Map<string, string>()
  let failed = false
  const stub = {
    async del(k: string) {
      store.delete(k)
    },
    async get(k: string) {
      return store.get(k) ?? null
    },
    async list() {
      return [...store.values()]
    },
    async put(k: string, v: string) {
      if (failPutOnce && !failed) {
        failed = true
        throw new Error('simulated Channels DO failure')
      }
      store.set(k, v)
    },
  }
  return {
    ns: {
      get: () => stub,
      idFromName: (name: string) => name,
    },
    store,
    stub,
  }
}

function makeMockD1() {
  const deposits: { amount_micro: string; created_at: number; hash: string; log_idx: number; sender: string; swarm: string; tag: string; token: string }[] = []
  const swarms = new Map<string, Record<string, unknown>>()
  return {
    db: {
      async batch(stmts: { run: () => Promise<unknown> }[]) {
        for (const s of stmts) await s.run()
        return []
      },
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async all<T>() {
                if (sql.includes('FROM swarm_deposits WHERE hash = ?')) {
                  const h = String(args[0])
                  return { results: deposits.filter((d) => d.hash === h).map((d) => ({ log_idx: d.log_idx })) as T[] }
                }
                if (sql.includes('FROM swarm_deposits WHERE swarm = ?')) {
                  const sw = String(args[0])
                  return { results: deposits.filter((d) => d.swarm === sw) as T[] }
                }
                return { results: [] as T[] }
              },
              async first<T>() {
                if (sql.includes('SUM(CAST(amount_micro')) {
                  const sw = String(args[0])
                  const sum = deposits.filter((d) => d.swarm === sw).reduce((a, d) => a + BigInt(d.amount_micro), 0n)
                  return { total: String(sum) } as T
                }
                if (sql.includes('FROM swarms WHERE id = ?')) {
                  return (swarms.get(String(args[0])) ?? null) as T
                }
                if (sql.includes('FROM swarms WHERE')) {
                  return null as T
                }
                return null as T
              },
              async run() {
                if (sql.includes('INSERT OR IGNORE INTO swarm_deposits')) {
                  const [hash, log_idx, swarm, sender, token, amount_micro, tag, created_at] = args as [
                    string,
                    number,
                    string,
                    string,
                    string,
                    string,
                    string,
                    number,
                  ]
                  if (!deposits.some((d) => d.hash === hash && d.log_idx === log_idx)) {
                    deposits.push({ amount_micro, created_at, hash, log_idx, sender, swarm, tag, token })
                  }
                }
                if (sql.includes('INSERT INTO swarms')) {
                  const id = String(args[0])
                  swarms.set(id, { id })
                }
                return { meta: { changes: 1 }, success: true }
              },
            }
          },
        }
      },
    },
    deposits,
    swarms,
  }
}

async function machE2e(seed: string): Promise<Outcome> {
  hookCf()
  Object.assign(globalThis, { caches: { default: { match: async () => undefined, put: async () => undefined } } })
  const random = rng('mach-backing', 'e2e', seed)
  const { fail, violations } = recorder()
  const [Credit, Limits, WebWallet, Wallet, Chain, Boundless, Operations] = await Promise.all([
    load<typeof CreditModule>('src/shared/Credit.ts'),
    load<typeof LimitsModule>('src/shared/Limits.ts'),
    load<WebWalletApi>('src/web/wallet.ts'),
    load<typeof WalletModule>('src/worker/Wallet.ts'),
    load<typeof ChainModule>('src/worker/Chain.ts'),
    load<typeof BoundlessModule>('src/worker/Boundless.ts'),
    load<typeof OperationsModule>('src/worker/Operations.ts'),
  ])
  applied()
  let steps = 0

  const walletSeed = 'dst-mach-seed-' + seed
  const swarmId = 'swm_' + seed.replace(/[^a-z0-9]/gi, '').slice(0, 6) + 'a'
  const vaultEnv = {
    TEMPO_RPC: 'https://rpc.dst.test',
    VAULT: {
      async secrets() {
        return { SWARMS_WALLET_SEED: walletSeed }
      },
    },
  } as unknown as Cloudflare.Env

  const swarmWallet = (await Wallet.address(vaultEnv, swarmId))!
  const opAddr = (await Wallet.address(vaultEnv, 'operator'))!
  const payer = ('0x' + '22'.repeat(20)) as `0x${string}`
  const channel = {
    escrow: Chain.escrow,
    feeToken: Chain.tokens.usdce.address,
    operator: Chain.boundlessOperator,
    payee: Chain.boundlessPayee,
    token: Chain.mach.address,
  }
  const webConfig = {
    chainId: Chain.chain.id,
    credit: { owner: opAddr, recipient: Chain.recipient },
    machChannel: channel,
    rpc: 'https://rpc.dst.test',
    tokens: [
      { address: Chain.tokens.usdce.address, id: 'usdce' as const },
      { address: Chain.tokens.ousd.address, id: 'ousd' as const },
      { address: Chain.tokens.pathusd.address, id: 'pathusd' as const },
      { address: Chain.mach.address, id: 'mach' as const },
    ],
  } as never

  steps++
  let threwRecipient = false
  try {
    WebWallet.machChannelPlan(webConfig, { amount: 1_000_000n, to: Chain.recipient }, channel, { mach: 5_000_000n, ousd: 5_000_000n }, '0xedc53b00')
  } catch {
    threwRecipient = true
  }
  if (!threwRecipient) fail(named.rejectRecipient, 'machChannelPlan accepted Chain.recipient as authorizedSigner')

  const note = 'focus on lemma ' + random.int(1, 99)
  const amount = BigInt(random.int(1, 5)) * 1_000_000n
  const fullMemo = Credit.memo(opAddr, swarmId, note)
  const randBytes = new Uint8Array(Limits.SharedCredit.tagBytes)
  for (let i = 0; i < randBytes.length; i++) randBytes[i] = random.int(0, 255)
  const salt = Credit.salt(toHex(randBytes), fullMemo)
  const openData = encodeFunctionData({
    abi: Abis.tip20ChannelReserve,
    args: [channel.payee, channel.operator, channel.token, amount, salt, swarmWallet],
    functionName: 'open',
  })
  const plan = WebWallet.machChannelPlan(webConfig, { amount, to: swarmWallet }, channel, { mach: amount * 2n, ousd: 5_000_000n, usdce: 1n }, openData)
  steps++
  const sim = simulateTempoKeychainTx({
    balances: {
      [Chain.mach.address.toLowerCase()]: amount * 2n,
      [Chain.tokens.ousd.address.toLowerCase()]: 5_000_000n,
      [Chain.tokens.usdce.address.toLowerCase()]: 1n,
    },
    calls: plan.calls,
    chainId: Chain.chain.id,
    escrow: Chain.escrow,
    feeToken: plan.feeToken,
    gasFeeMicro: 1_000n,
    limits: plan.limits,
    mach: Chain.mach.address,
    payer,
  })
  if (!sim.ok || !sim.opened) fail(named.chain, 'Tempo keychain simulation failed: ' + (sim.error ?? 'missing opened'))

  const origFetch = globalThis.fetch
  const { computeId } = (await import('../../node_modules/mppx/dist/tempo/session/precompile/Channel.js')) as unknown as {
    computeId: (d: Record<string, unknown>) => `0x${string}`
  }
  const channelId1 = computeId({
    authorizedSigner: swarmWallet.toLowerCase(),
    chainId: Chain.chain.id,
    escrow: Chain.escrow,
    expiringNonceHash: '0x' + 'ee'.repeat(32),
    operator: Chain.boundlessOperator.toLowerCase(),
    payee: Chain.boundlessPayee.toLowerCase(),
    payer: payer.toLowerCase(),
    salt: salt.toLowerCase(),
    token: Chain.mach.address.toLowerCase(),
  })
  const nodeSalt = Credit.salt(toHex(new Uint8Array(16).fill(7)), Credit.memo(opAddr, swarmId, 'n:node42'))
  const channelId2 = computeId({
    authorizedSigner: swarmWallet.toLowerCase(),
    chainId: Chain.chain.id,
    escrow: Chain.escrow,
    expiringNonceHash: '0x' + 'ee'.repeat(32),
    operator: Chain.boundlessOperator.toLowerCase(),
    payee: Chain.boundlessPayee.toLowerCase(),
    payer: payer.toLowerCase(),
    salt: nodeSalt.toLowerCase(),
    token: Chain.mach.address.toLowerCase(),
  })
  const expiringNonce = ('0x' + 'ee'.repeat(32)) as `0x${string}`
  const openLogData1 = encodeAbiParameters(channelOpenedParams, [Chain.boundlessOperator, Chain.mach.address, swarmWallet, salt, expiringNonce, 10_000n])
  const openLogData2 = encodeAbiParameters(channelOpenedParams, [Chain.boundlessOperator, Chain.mach.address, swarmWallet, nodeSalt, expiringNonce, 2_000_000n])
  const directMemo = Credit.memo(opAddr, swarmId, note)
  let rpcMode: 'null' | 'reverted' | 'open1' | 'open2' | 'direct' = 'null'
  const mockChannels = makeMemoryChannels(true)
  const mockD1 = makeMockD1()
  const workerEnv = {
    ...vaultEnv,
    CHANNELS: mockChannels.ns,
    DB: mockD1.db,
  } as unknown as Cloudflare.Env

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url === 'https://rpc.dst.test') {
      const raw = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string } | { id?: number; method?: string }[]
      if (Array.isArray(raw)) return Response.json(raw.map((item) => ({ id: item.id ?? 1, jsonrpc: '2.0', result: '0x' + '0'.repeat(64) })))
      const body = raw
      if (body.method === 'eth_call') return Response.json({ id: body.id ?? 1, jsonrpc: '2.0', result: '0x' + '0'.repeat(64) })
      if (body.method === 'eth_getTransactionReceipt') {
        if (rpcMode === 'null') return Response.json({ id: 1, jsonrpc: '2.0', result: null })
        if (rpcMode === 'reverted') return Response.json({ id: 1, jsonrpc: '2.0', result: { logs: [], status: '0x0' } })
        if (rpcMode === 'open1') {
          return Response.json({
            id: 1,
            jsonrpc: '2.0',
            result: {
              logs: [
                {
                  address: Chain.escrow,
                  data: openLogData1,
                  logIndex: '0x0',
                  topics: [channelOpenedTopic, channelId1, pad(payer, { size: 32 }), pad(Chain.boundlessPayee, { size: 32 })],
                },
              ],
              status: '0x1',
            },
          })
        }
        if (rpcMode === 'open2') {
          return Response.json({
            id: 1,
            jsonrpc: '2.0',
            result: {
              logs: [
                {
                  address: Chain.escrow,
                  data: openLogData2,
                  logIndex: '0x0',
                  topics: [channelOpenedTopic, channelId2, pad(payer, { size: 32 }), pad(Chain.boundlessPayee, { size: 32 })],
                },
              ],
              status: '0x1',
            },
          })
        }
        if (rpcMode === 'direct') {
          return Response.json({
            id: 1,
            jsonrpc: '2.0',
            result: {
              logs: [
                {
                  address: Chain.tokens.usdce.address,
                  data: pad('0x0f4240', { size: 32 }),
                  logIndex: '0x0',
                  topics: [transferWithMemoTopic, pad(payer, { size: 32 }), pad(Chain.recipient, { size: 32 }), directMemo],
                },
              ],
              status: '0x1',
            },
          })
        }
      }
    }
    if (url.includes('/models')) {
      return Response.json({
        data: [
          { capabilities: { tools: true }, id: 'boundless/anthropic/claude-fable-5.2', kind: 'generate', pricing: { cached: 1, input: 1, output: 1 } },
          { capabilities: { tools: true }, id: 'boundless/anthropic/claude-opus-5.5', kind: 'generate', pricing: { cached: 1, input: 1, output: 1 } },
          { capabilities: { tools: true }, id: 'boundless/moonshotai/kimi-k3.1-pro', kind: 'generate', pricing: { cached: 1, input: 1, output: 1 } },
          { capabilities: { tools: true }, id: 'boundless/z-ai/glm-5.3-flash', kind: 'generate', pricing: { cached: 1, input: 1, output: 1 } },
          { capabilities: { tools: true }, id: 'boundless/deepseek/deepseek-v4.1-flash-1017', kind: 'generate', pricing: { cached: 1, input: 1, output: 1 } },
          { capabilities: { tools: true }, id: 'boundless/openai/gpt-6.2-sol', kind: 'generate', pricing: { cached: 1, input: 1, output: 1 } },
          { capabilities: { tools: true }, id: 'boundless/openai/gpt-6.2-astra', kind: 'generate', pricing: { cached: 1, input: 1, output: 1 } },
        ],
      })
    }
    return origFetch(input, init)
  }) as typeof fetch

  try {
    steps++
    rpcMode = 'null'
    const missingRes = await Wallet.credited(workerEnv, swarmId, '0x' + '11'.repeat(32))
    if (missingRes.ok || missingRes.status !== Limits.Http.missing) {
      fail(named.receipt404, 'expected 404 for null receipt, got ' + (missingRes.ok ? 'ok' : missingRes.status))
    }

    steps++
    rpcMode = 'reverted'
    const revertedRes = await Wallet.credited(workerEnv, swarmId, '0x' + '11'.repeat(32))
    if (revertedRes.ok || revertedRes.status !== Limits.Http.invalid) {
      fail(named.receipt404, 'expected 400 for reverted receipt, got ' + (revertedRes.ok ? 'ok' : revertedRes.status))
    }

    steps++
    rpcMode = 'open1'
    let threwDo = false
    try {
      await Wallet.credited(workerEnv, swarmId, '0x' + '21'.repeat(32))
    } catch {
      threwDo = true
    }
    if (!threwDo) fail(named.doBeforeDb, 'expected simulated DO failure to throw')
    if (mockD1.deposits.length !== 0) fail(named.doBeforeDb, 'D1 committed deposit before Channels DO stored the channel')

    const credited1 = await Wallet.credited(workerEnv, swarmId, '0x' + '21'.repeat(32))
    if (!credited1.ok) {
      fail(named.doBeforeDb, 'retry after DO failure failed: ' + credited1.detail)
    } else {
      if (!mockChannels.store.get(Wallet.machChannelKey())) fail(named.doBeforeDb, 'Channel 1 missing from Channels DO after retry')
      if (!Credit.matchesTag(credited1.value.deposits[0]?.tag ?? '', swarmId, note)) {
        fail(named.saltTag, 'MACH channel deposit tag did not match note: ' + credited1.value.deposits[0]?.tag)
      }
    }

    steps++
    rpcMode = 'open2'
    const credited2 = await Wallet.credited(workerEnv, swarmId, '0x' + '22'.repeat(32))
    if (!credited2.ok) {
      fail(named.saltTag, 'Channel 2 credit failed: ' + credited2.detail)
    } else if (!Credit.matchesTag(credited2.value.deposits[0]?.tag ?? '', swarmId, 'n:node42')) {
      fail(named.saltTag, 'MACH tree node ride tag did not match: ' + credited2.value.deposits[0]?.tag)
    }

    steps++
    rpcMode = 'direct'
    const directRes = await Wallet.credited(workerEnv, swarmId, '0x' + '23'.repeat(32))
    if (!directRes.ok || !Credit.matchesTag(directRes.value.deposits[0]?.tag ?? '', swarmId, note)) {
      fail(named.saltTag, 'direct TransferWithMemo note tag failed to match')
    }

    steps++
    const selected = await Boundless.selectPayment(workerEnv, swarmId)
    if (!selected || !selected.mach || selected.channelId?.toLowerCase() !== channelId1.toLowerCase()) {
      fail(named.vaultSeed, 'selectPayment failed to select MACH channel from VAULT seed')
    }

    steps++
    const key = Wallet.machChannelKey()
    const rawCh1 = mockChannels.store.get(key)
    if (rawCh1) {
      const ch1 = JSON.parse(rawCh1) as Record<string, unknown>
      ch1['cumulativeAmount'] = '7000'
      mockChannels.store.set(key, JSON.stringify(ch1))
    }

    const rotated = await Wallet.rotateMachChannel(workerEnv, swarmId, channelId1)
    if (!rotated || rotated.channelId.toLowerCase() !== channelId2.toLowerCase()) {
      fail(named.rotateChannel, 'rotateMachChannel did not promote Channel 2 over dust Channel 1')
    }
    if (!mockChannels.store.get('chan-extra:' + channelId1.toLowerCase())) {
      fail(named.rotateChannel, 'Channel 1 residual headroom was dropped during rotation')
    }

    const plan2 = await Boundless.selectPayment(workerEnv, swarmId)
    if (!plan2?.mach || plan2.channelId?.toLowerCase() !== channelId2.toLowerCase()) {
      fail(named.rotateChannel, 'selectPayment after rotation did not return Channel 2')
    } else {
      const channelStore = createJsonChannelStore({
        delete: async (k) => mockChannels.stub.del(k),
        get: async (k) => (await mockChannels.stub.get(k)) ?? undefined,
        set: async (k, v) => mockChannels.stub.put(k, v),
      })
      const reqObj = {
        amount: '8000',
        currency: Chain.mach.address,
        methodDetails: {
          chainId: Chain.chain.id,
          escrowContract: Chain.escrow,
          feeToken: Chain.tokens.usdce.address,
          operator: Chain.boundlessOperator,
          sessionProtocol: 'v2',
        },
        recipient: Chain.boundlessPayee,
        suggestedDeposit: '2000000',
        unitType: 'request',
      }
      let gotAuth = ''
      const b64 = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url')
      const mppxClient = Mppx.create({
        fetch: async (input, init) => {
          const auth = (input instanceof Request ? input.headers : new Headers(init?.headers)).get('authorization')
          if (!auth) {
            return new Response('402', {
              headers: {
                'www-authenticate':
                  'Payment id="chal-rot", realm="api.inference.boundless.network", method="tempo", intent="session", request="' +
                  b64(reqObj) +
                  '", expires="2099-01-01T00:00:00.000Z"',
              },
              status: 402,
            })
          }
          gotAuth = auth
          return Response.json({ ok: true })
        },
        methods: [tempo({ account: plan2.account, channelStore, currencies: plan2.currencies, ...(plan2.maxDeposit ? { maxDeposit: plan2.maxDeposit } : {}) })],
        polyfill: false,
      })
      const paidRes = await mppxClient.fetch('https://api.inference.boundless.network/mpp/v1/chat/completions', {
        body: '{}',
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      })
      const cred = gotAuth ? (Credential.deserialize(gotAuth) as { payload?: { channelId?: string; cumulativeAmount?: string } }) : undefined
      if (paidRes.status !== 200 || cred?.payload?.channelId?.toLowerCase() !== channelId2.toLowerCase() || cred?.payload?.cumulativeAmount !== '8000') {
        fail(named.rotateChannel, 'mppx voucher spend on promoted Channel 2 failed: ' + JSON.stringify(cred?.payload))
      }
    }

    steps++
    const realD1 = openD1()
    const opsEnv = {
      ...vaultEnv,
      DB: realD1.env.DB,
      SWARMS_URL: 'https://swarms.new',
      SWARMS: {
        get: () => ({ peerCrew: async () => undefined }),
        idFromName: (n: string) => n,
      },
    } as unknown as Cloudflare.Env
    const created = await Operations.create(opsEnv, { goal: 'Prove the bound', title: 'New MACH swarm' })
    if (!created.ok) {
      fail(named.createWallet, 'Operations.create failed: ' + created.detail)
    } else {
      const expectedWallet = await Wallet.address(opsEnv, created.value.id)
      if (!created.value.wallet || created.value.wallet.toLowerCase() !== expectedWallet?.toLowerCase()) {
        fail(named.createWallet, 'Operations.create omitted wallet: ' + String(created.value.wallet))
      }
      steps++
      const prepared = await Operations.transfer(opsEnv, { amount: '2', note, swarm: created.value.id, token: 'mach' }, 'https://swarms.new')
      if (!prepared.ok) {
        fail(named.prepareOpen, 'Operations.transfer failed for MACH: ' + prepared.detail)
      } else if (!prepared.value.call || prepared.value.call.to.toLowerCase() !== Chain.escrow.toLowerCase()) {
        fail(named.prepareOpen, 'Operations.transfer for MACH did not target Chain.escrow: ' + prepared.value.call?.to)
      } else {
        const prepSim = simulateTempoKeychainTx({
          balances: {
            [Chain.mach.address.toLowerCase()]: 5_000_000n,
            [Chain.tokens.usdce.address.toLowerCase()]: 5_000_000n,
          },
          calls: [prepared.value.call],
          chainId: Chain.chain.id,
          escrow: Chain.escrow,
          feeToken: Chain.tokens.usdce.address,
          gasFeeMicro: 1_000n,
          limits: [
            { limit: 2_000_000n, token: Chain.mach.address },
            { limit: '0.1', token: Chain.tokens.usdce.address },
          ],
          mach: Chain.mach.address,
          payer,
        })
        if (!prepSim.ok || !prepSim.opened || !Credit.matchesTag(prepSim.opened.salt, created.value.id, note)) {
          fail(named.prepareOpen, 'prepared MACH call failed Tempo simulation: ' + (prepSim.error ?? 'tag mismatch'))
        }
      }
    }
  } finally {
    globalThis.fetch = origFetch
  }

  return { steps, violations }
}

async function lendChatgpt(seed: string): Promise<Outcome> {
  hookCf()
  const _random = rng('mach-backing', 'lend-chatgpt', seed)
  void _random
  const { fail, violations } = recorder()
  const [Pool, FairEgress, Tray, Lend] = await Promise.all([
    load<typeof PoolModule>('src/worker/Pool.ts'),
    load<typeof FairEgressModule>('src/worker/FairEgress.ts'),
    load<typeof TrayModule>('src/web/tray.ts'),
    load<typeof LendModule>('src/web/lend.ts'),
  ])
  applied()
  let steps = 0

  steps++
  if (Tray.chipped('Claude').lend !== 'Lend your account') fail(named.lendChatgpt, 'chip says: ' + Tray.chipped('Claude').lend)
  const said = Tray.said({ left: 0, lenders: 0, plan: 'Claude', repo: 3, short: true })
  if (said.lend.title !== 'Lend your account') fail(named.lendChatgpt, 'tray title says: ' + said.lend.title)
  const lendView = Lend.view({ at: 'lent' }, 'claude')
  if (lendView.eyebrow !== 'Lend your account' || /Claude/.test(lendView.title)) {
    fail(named.lendChatgpt, 'Lend.view still mentions Claude: ' + lendView.eyebrow + ' / ' + lendView.title)
  }

  steps++
  const kvMap = new Map<string, unknown>()
  const kv = {
    delete(k: string) {
      return kvMap.delete(k)
    },
    get<T>(k: string) {
      return kvMap.get(k) as T | undefined
    },
    put(k: string, v: unknown) {
      kvMap.set(k, v)
    },
  }
  const rider = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as `0x${string}`
  const other = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as `0x${string}`
  const now = 1_700_000_000_000
  kv.put('pool:read:' + rider, { at: now, runs: [] })

  const changed = Pool.lend(kv, rider, true, now)
  if (!changed) fail(named.lendChatgpt, 'Pool.lend returned false for new lender')
  if (kv.get('pool:read:' + rider) !== undefined) fail(named.lendChatgpt, 'Pool.lend did not clear stale pool:read cache')

  const plansEnv = {
    RUNTIME_FETCH: {
      async fetch() {
        return Response.json({
          keys: [],
          plans: {
            antigravity: { state: 'signed_out' },
            claude: { state: 'signed_out' },
            codex: { state: 'authenticated' },
          },
          subject: 'rider:' + rider,
        })
      },
    },
  } as unknown as Cloudflare.Env

  const row = { ai: null, creator: null }
  const ready = await Pool.readyPlanRiders(kv, plansEnv, row, 'claude', now)
  if (ready.length !== 1 || ready[0]?.plan !== 'codex' || ready[0]?.rider !== rider) {
    fail(named.lendChatgpt, 'readyPlanRiders did not pick ChatGPT (codex) on Claude swarm: ' + JSON.stringify(ready))
  }

  steps++
  if (!Pool.spare(kv, row, other, 'claude', now)) {
    fail(named.lendChatgpt, 'Pool.spare returned false when lent ChatGPT rider is available for Claude swarm')
  }

  steps++
  let captured: { body: Record<string, unknown>; endpoint: string; headers: [string, string][]; provider: string; rider: string } | undefined
  const egress = FairEgress.binding(plansEnv, {
    acquire: async () => ({
      lease: { at: now, id: 'lease-1', key: 'plan:' + rider, resource: { kind: 'plan', plan: 'codex', rider } },
      resource: { kind: 'plan', plan: 'codex', rider },
    }),
    sendPlan: async ({ body, endpoint, headers, provider, rider: r }) => {
      captured = { body: JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>, endpoint, headers, provider, rider: r }
      const sse =
        'data: ' +
        JSON.stringify({ delta: 'Hello from ChatGPT!', type: 'response.output_text.delta' }) +
        '\n\n' +
        'data: ' +
        JSON.stringify({ response: { usage: { input_tokens: 12, output_tokens: 5 } }, type: 'response.completed' }) +
        '\n\n'
      return new Response(sse, { headers: { 'content-type': 'text/event-stream' }, status: 200 })
    },
    settle: async () => undefined,
  })

  const req = new Request('https://egress.internal/model', {
    body: JSON.stringify({
      max_tokens: 64,
      messages: [{ content: 'Say hi', role: 'user' }],
      model: 'boundless/anthropic/claude-opus-5.5',
      stream: true,
    }),
    headers: {
      'content-type': 'application/json',
      'x-nanocode-model': JSON.stringify({
        authority: { account_id: 'swarm-test1' },
        endpoint: 'https://api.anthropic.com/v1/messages?beta=true',
        headers: [
          ['content-type', 'application/json'],
          ['anthropic-version', '2023-06-01'],
          ['anthropic-beta', 'oauth-2025-04-20'],
          ['accept', 'application/json'],
        ],
        model: 'boundless/anthropic/claude-opus-5.5',
        provider: 'claude',
      }),
    },
    method: 'POST',
  })
  const resp = await egress.fetch(req)
  const text = await resp.text()
  const headerMap = new Map((captured?.headers ?? []).map(([k, v]) => [k.toLowerCase(), v]))
  const leakedAnthropic = [...headerMap.keys()].some((k) => k.startsWith('anthropic-'))
  if (
    !resp.ok ||
    captured?.provider !== 'codex' ||
    captured?.endpoint !== 'https://chatgpt.com/backend-api/codex/responses' ||
    captured?.rider !== rider ||
    leakedAnthropic ||
    headerMap.get('accept') !== 'text/event-stream' ||
    headerMap.get('originator') !== 'codex_cli_rs' ||
    !text.includes('Hello from ChatGPT!') ||
    !text.includes('event: message_stop')
  ) {
    fail(named.lendChatgpt, 'FairEgress cross-provider ChatGPT routing failed: ' + JSON.stringify({ captured, status: resp.status, text }))
  }

  steps++
  Pool.rest(kv, rider, now + 60_000)
  if (Pool.soonestRest(kv, now) !== now + 60_000 || Pool.hasReadyLender(kv, now)) {
    fail(named.lendChatgpt, 'resting lender was not tracked by soonestRest/hasReadyLender')
  }
  if (!Pool.hasReadyLender(kv, now + 60_001)) {
    fail(named.lendChatgpt, 'lender whose rest expired was not reported ready')
  }
  kv.put('pool:read:' + rider, { at: now, runs: [] })
  Pool.lend(kv, rider, true, now + 1)
  if (kv.get('pool:read:' + rider) !== undefined) {
    fail(named.lendChatgpt, 're-lending an already-lent rider did not clear stale pool:read cache')
  }

  steps++
  const Turns = await load<typeof import('../../src/worker/Turns.ts')>('src/worker/Turns.ts')
  const rawSteer = Turns.said({ atMs: now, body: 'Board #105 plain text note', by: 'lead', seq: 1, to: null })
  const jsonSteer = Turns.said({ atMs: now, body: JSON.stringify({ note: 'n1', weight: '100' }), by: 'lead', seq: 2, to: null })
  if (rawSteer[0] !== 'Board #105 plain text note' || jsonSteer[0] !== 'n1' || jsonSteer[1] !== '100') {
    fail(named.lendChatgpt, 'Turns.said failed on plain or JSON steer: ' + JSON.stringify({ jsonSteer, rawSteer }))
  }

  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = {
  lend_chatgpt: lendChatgpt,
  mach_e2e: machE2e,
}

const seeds = ['1', '2']

export const canaries: Canary[] = [
  {
    flip: mutant(
      'mach.receipt-404',
      'src/worker/Wallet.ts',
      "if (!receipt) return { detail: 'Transaction receipt not found yet.', ok: false, status: Limits.Http.missing }",
      "if (!receipt) return { detail: 'Transaction receipt not found yet.', ok: false, status: Limits.Http.invalid }",
    ),
    invariant: named.receipt404,
    name: 'mach.receipt-404',
    scenario: 'mach_e2e',
    seeds,
  },
  {
    flip: mutant('mach.salt-tag', 'src/worker/Wallet.ts', 'tag: Credit.tagFrom(salt.toLowerCase() as `0x${string}`)', 'tag: expectedMemo'),
    invariant: named.saltTag,
    name: 'mach.salt-tag',
    scenario: 'mach_e2e',
    seeds,
  },
  {
    flip: mutant(
      'mach.do-before-db',
      'src/worker/Wallet.ts',
      "  const freshChannels = openedChannels.filter((item) => !seen.has(item.log))\n  if (freshChannels.length) await Promise.all(freshChannels.map((item) => storeMachChannel(env, swarm, item.entry)))\n  if (fresh.length) {\n    const stmts = fresh.map((d) =>\n      env.DB.prepare(\n        'INSERT OR IGNORE INTO swarm_deposits (hash, log_idx, swarm, sender, token, amount_micro, tag, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',\n      ).bind(hash.toLowerCase(), d.log, swarm, d.from, d.token, String(Memo.units(d.amount)), d.tag, now),\n    )\n    await env.DB.batch(stmts)\n  }",
      "  if (fresh.length) {\n    const stmts = fresh.map((d) =>\n      env.DB.prepare(\n        'INSERT OR IGNORE INTO swarm_deposits (hash, log_idx, swarm, sender, token, amount_micro, tag, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',\n      ).bind(hash.toLowerCase(), d.log, swarm, d.from, d.token, String(Memo.units(d.amount)), d.tag, now),\n    )\n    await env.DB.batch(stmts)\n  }\n  const freshChannels = openedChannels.filter((item) => !seen.has(item.log))\n  if (freshChannels.length) await Promise.all(freshChannels.map((item) => storeMachChannel(env, swarm, item.entry)))",
    ),
    invariant: named.doBeforeDb,
    name: 'mach.do-before-db',
    scenario: 'mach_e2e',
    seeds,
  },
  {
    flip: mutant(
      'mach.vault-seed',
      'src/worker/Boundless.ts',
      'const seed = await Wallet.seed(env)',
      'const seed = (env as unknown as { SWARMS_WALLET_SEED?: string }).SWARMS_WALLET_SEED',
    ),
    invariant: named.vaultSeed,
    name: 'mach.vault-seed',
    scenario: 'mach_e2e',
    seeds,
  },
  {
    flip: mutant(
      'mach.rotate-channel',
      'src/worker/Wallet.ts',
      '  if (!best) return undefined\n  if (current && current.channelId?.toLowerCase() === exclude',
      '  return undefined\n  if (current && current.channelId?.toLowerCase() === exclude',
    ),
    invariant: named.rotateChannel,
    name: 'mach.rotate-channel',
    scenario: 'mach_e2e',
    seeds,
  },
  {
    flip: mutant(
      'mach.reject-recipient',
      'src/web/wallet.ts',
      "  if (!input.to || (config.credit && input.to.toLowerCase() === config.credit.recipient.toLowerCase()))\n    throw new Error('Nothing was sent or charged: this swarm wallet is unavailable.')",
      '  if (!input.to) throw new Error("missing")',
    ),
    invariant: named.rejectRecipient,
    name: 'mach.reject-recipient',
    scenario: 'mach_e2e',
    seeds,
  },
  {
    flip: mutant(
      'mach.create-wallet',
      'src/worker/Operations.ts',
      'return Problem.ok({ ...Store.summary(row), ...(wallet ? { wallet } : {}) })',
      'return Problem.ok(Store.summary(row))',
    ),
    invariant: named.createWallet,
    name: 'mach.create-wallet',
    scenario: 'mach_e2e',
    seeds,
  },
  {
    flip: mutant('mach.prepare-open', 'src/worker/Operations.ts', "        : request.token === 'mach' && channelSalt", '        : false && channelSalt'),
    invariant: named.prepareOpen,
    name: 'mach.prepare-open',
    scenario: 'mach_e2e',
    seeds,
  },
  {
    flip: mutant(
      'lend.chatgpt-pool-clear',
      'src/worker/Pool.ts',
      "  kv.delete('pool:read:' + lower(rider))\n  return true",
      "  if (!on) kv.delete('pool:read:' + lower(rider))\n  return true",
    ),
    invariant: named.lendChatgpt,
    name: 'lend.chatgpt-pool-clear',
    scenario: 'lend_chatgpt',
    seeds,
  },
  {
    flip: mutant(
      'lend.chatgpt-spare',
      'src/worker/Pool.ts',
      '    return list.includes(harness) || (alt !== null && list.includes(alt))',
      '    return list.includes(harness)',
    ),
    invariant: named.lendChatgpt,
    name: 'lend.chatgpt-spare',
    scenario: 'lend_chatgpt',
    seeds,
  },
  {
    flip: mutant('lend.codex-headers', 'src/worker/FairEgress.ts', '  sanitizeCodexHeaders: true,', '  sanitizeCodexHeaders: false,'),
    invariant: named.lendChatgpt,
    name: 'lend.codex-headers',
    scenario: 'lend_chatgpt',
    seeds,
  },
]
