import { privateKeyToAccount } from 'viem/accounts'
import { decodeAbiParameters, keccak256, parseAbiParameters, slice, toBytes } from 'viem'
import * as Chain from './Chain.ts'
import * as Credit from '../shared/Credit.ts'
import * as Filled from './Filled.ts'
import * as Limits from '../shared/Limits.ts'
import * as Memo from '../shared/Memo.ts'

export type Result<value> = { ok: true; value: value } | { detail: string; ok: false; status: number }

export type Standing = { deposited: string; left: string; spent: string }

export type Deposit = { amount: string; from: `0x${string}`; log: number; tag: `0x${string}`; token: 'mach' | 'ousd' | 'pathusd' | 'usdce' }

export type Credited = Deposit & { created_at: number; hash: `0x${string}` }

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

const transferTopic = keccak256(toBytes('Transfer(address,address,uint256)'))
const transferWithMemoTopic = keccak256(toBytes('TransferWithMemo(address,address,uint256,bytes32)'))
const channelOpenedTopic = keccak256(toBytes('ChannelOpened(bytes32,address,address,address,address,address,bytes32,bytes32,uint96)'))
const channelOpenedParams = parseAbiParameters(
  'address operator, address token, address authorizedSigner, bytes32 salt, bytes32 expiringNonceHash, uint96 deposit',
)
const balanceOfSelector = '0x70a08231'
const secp256k1Order = Limits.Wallet.secp256k1Order
const stablecoins: readonly `0x${string}`[] = [Chain.tokens.usdce.address, Chain.tokens.ousd.address, Chain.tokens.pathusd.address, Chain.mach.address]

function tokenOf(address: string): Deposit['token'] | undefined {
  const lower = address.toLowerCase()
  if (lower === Chain.tokens.usdce.address.toLowerCase()) return 'usdce'
  if (lower === Chain.tokens.ousd.address.toLowerCase()) return 'ousd'
  if (lower === Chain.tokens.pathusd.address.toLowerCase()) return 'pathusd'
  if (lower === Chain.mach.address.toLowerCase()) return 'mach'
  return undefined
}

function unpadAddress(topic: string): `0x${string}` {
  return ('0x' + topic.slice(Limits.Wallet.addressSlice)).toLowerCase() as `0x${string}`
}

function toHex(bytes: Uint8Array): `0x${string}` {
  return ('0x' + [...bytes].map((byte) => byte.toString(Limits.Wallet.hexRadix).padStart(2, '0')).join('')) as `0x${string}`
}

export const guards = { machChannelAuth: true, swarmIsolation: true }

export async function deriveKey(seed: string, scope: string): Promise<`0x${string}`> {
  const isolated = guards.swarmIsolation ? scope : 'shared'
  const encoder = new TextEncoder()
  const hmacKey = await crypto.subtle.importKey('raw', encoder.encode(seed), { hash: 'SHA-256', name: 'HMAC' }, false, ['sign'])
  const first = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, encoder.encode('swarms:wallet:v1:' + isolated)))
  const hex = toHex(first)
  const scalar = BigInt(hex)
  if (scalar > 0n && scalar < secp256k1Order) return hex
  const second = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, encoder.encode('swarms:wallet:v1:' + isolated + ':1')))
  return toHex(second)
}

export async function seed(env: Cloudflare.Env): Promise<string | undefined> {
  const raw = await Filled.secret(env, 'SWARMS_WALLET_SEED')
  const trimmed = raw?.trim()
  return trimmed || undefined
}

export async function account(env: Cloudflare.Env, swarm = 'operator') {
  const master = await seed(env)
  if (!master) return undefined
  const key = await deriveKey(master, swarm)
  return privateKeyToAccount(key)
}

export async function address(env: Cloudflare.Env, swarm = 'operator'): Promise<`0x${string}` | undefined> {
  const acc = await account(env, swarm)
  return acc?.address
}

function toDollars(micro: string) {
  return Memo.decimal(BigInt(micro || '0'))
}

export async function onChainBalance(env: Cloudflare.Env, walletAddress: `0x${string}`): Promise<Result<bigint>> {
  const rpcUrl = (env as unknown as { TEMPO_RPC?: string }).TEMPO_RPC ?? 'https://rpc.tempo.xyz'
  const callData = balanceOfSelector + walletAddress.slice(2).toLowerCase().padStart(Limits.Wallet.padTopic, '0')
  const payload = stablecoins.map((token, idx) => ({
    id: idx + 1,
    jsonrpc: '2.0',
    method: 'eth_call',
    params: [{ data: callData, to: token }, 'latest'],
  }))
  const rpcRes = await fetch(rpcUrl, {
    body: JSON.stringify(payload),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(Limits.Wallet.rpcTimeoutMs),
  })
  if (!rpcRes.ok) return { detail: 'Tempo RPC returned HTTP ' + rpcRes.status, ok: false, status: Limits.Http.upstream }
  const replies = (await rpcRes.json()) as { error?: { message?: string }; result?: string }[]
  if (!Array.isArray(replies)) return { detail: 'Tempo RPC returned an unexpected balance batch.', ok: false, status: Limits.Http.upstream }
  let total = 0n
  for (const reply of replies) {
    if (reply.error || !reply.result || reply.result === '0x') continue
    total += BigInt(reply.result)
  }
  return { ok: true, value: total }
}

async function recordedDeposits(env: Cloudflare.Env, swarm: string): Promise<bigint> {
  const direct = await env.DB.prepare('SELECT amount_micro FROM swarm_deposits WHERE swarm = ?')
    .bind(swarm)
    .all<{ amount_micro: string }>()
    .catch(() => ({ results: [] as { amount_micro: string }[] }))
  let sum = 0n
  for (const row of direct.results ?? []) sum += BigInt(row.amount_micro || '0')
  return sum
}

type ChannelRecord = { cumulativeAmount?: string; deposit?: string; opened?: boolean }

function parseMicro(raw: string | undefined) {
  if (!raw) return 0n
  try {
    const value = BigInt(raw)
    return value > 0n ? value : 0n
  } catch {
    return 0n
  }
}

export async function channelSummary(env: Cloudflare.Env, scope: string, token?: `0x${string}`): Promise<{ deposit: bigint; headroom: bigint }> {
  const ns = (
    env as unknown as {
      CHANNELS?: {
        get(id: unknown): { list?: () => Promise<string[]> }
        idFromName(name: string): unknown
      }
    }
  ).CHANNELS
  if (!ns) return { deposit: 0n, headroom: 0n }
  const stub = ns.get(ns.idFromName(scope))
  if (typeof stub.list !== 'function') return { deposit: 0n, headroom: 0n }
  const rawEntries = await Promise.resolve(stub.list()).catch(() => [] as string[])
  let deposit = 0n
  let headroom = 0n
  const wantToken = token?.toLowerCase()
  for (const raw of rawEntries) {
    try {
      const parsed = JSON.parse(raw) as ChannelRecord & { descriptor?: { token?: string } }
      if (parsed.opened === false) continue
      if (wantToken && parsed.descriptor?.token && parsed.descriptor.token.toLowerCase() !== wantToken) continue
      const dep = parseMicro(parsed.deposit)
      const cum = parseMicro(parsed.cumulativeAmount)
      deposit += dep
      if (dep > cum) headroom += dep - cum
    } catch {
      continue
    }
  }
  return { deposit, headroom }
}

export async function tokenBalance(env: Cloudflare.Env, walletAddress: `0x${string}`, token: `0x${string}`): Promise<Result<bigint>> {
  const rpcUrl = (env as unknown as { TEMPO_RPC?: string }).TEMPO_RPC ?? 'https://rpc.tempo.xyz'
  const callData = balanceOfSelector + walletAddress.slice(2).toLowerCase().padStart(Limits.Wallet.padTopic, '0')
  try {
    const response = await fetch(rpcUrl, {
      body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'eth_call', params: [{ data: callData, to: token }, 'latest'] }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
      signal: AbortSignal.timeout(Limits.Wallet.rpcTimeoutMs),
    })
    if (!response.ok) return { detail: 'Tempo RPC returned HTTP ' + response.status, ok: false, status: Limits.Http.upstream }
    const parsed = (await response.json()) as { result?: string }
    const hex = parsed.result
    return { ok: true, value: hex && hex.startsWith('0x') && hex.length > 2 ? BigInt(hex) : 0n }
  } catch (error) {
    return { detail: error instanceof Error ? error.message : String(error), ok: false, status: Limits.Http.upstream }
  }
}

export async function maxDepositFor(env: Cloudflare.Env, scope: string, walletAddress: `0x${string}`, token: `0x${string}`): Promise<string | undefined> {
  const [live, channel] = await Promise.all([tokenBalance(env, walletAddress, token), channelSummary(env, scope, token)])
  if (!live.ok) return undefined
  const spendable = live.value > Limits.Wallet.feeReserveMicro ? live.value - Limits.Wallet.feeReserveMicro : 0n
  const cap = channel.deposit + spendable
  return cap > 0n ? toDollars(String(cap)) : undefined
}

export type MachChannelDescriptor = {
  authorizedSigner: `0x${string}`
  expiringNonceHash: `0x${string}`
  operator: `0x${string}`
  payee: `0x${string}`
  payer: `0x${string}`
  salt: `0x${string}`
  token: `0x${string}`
}

export type StoredChannel = {
  chainId: number
  channelId: `0x${string}`
  cumulativeAmount: string
  deposit: string
  descriptor: MachChannelDescriptor
  escrow: `0x${string}`
  opened: boolean
  origin: string
}

function boundlessOrigin(env: Cloudflare.Env) {
  const base = (env as unknown as { BOUNDLESS_URL?: string }).BOUNDLESS_URL ?? Limits.Boundless.baseUrl
  return new URL(base).origin
}

export function machChannelKey() {
  return 'chan:' + Chain.boundlessPayee.toLowerCase() + ':' + Chain.mach.address.toLowerCase() + ':' + Chain.escrow.toLowerCase() + ':' + Chain.chain.id
}

type ChannelsNamespace = {
  get(id: unknown): {
    del?(key: string): Promise<void>
    get?(key: string): Promise<string | null>
    list?(): Promise<string[]>
    put?(key: string, value: string): Promise<void>
  }
  idFromName(name: string): unknown
}

function channelsStub(env: Cloudflare.Env, scope: string) {
  const ns = (env as unknown as { CHANNELS?: ChannelsNamespace }).CHANNELS
  return ns ? ns.get(ns.idFromName(scope)) : undefined
}

async function storeMachChannel(env: Cloudflare.Env, swarm: string, entry: StoredChannel) {
  const stub = channelsStub(env, swarm + ':boundless')
  if (!stub || typeof stub.put !== 'function') return
  const key = machChannelKey()
  const extraKey = 'chan-extra:' + entry.channelId.toLowerCase()
  const [existing, existingExtra] =
    typeof stub.get === 'function'
      ? await Promise.all([Promise.resolve(stub.get(key)).catch(() => null), Promise.resolve(stub.get(extraKey)).catch(() => null)])
      : [null, null]
  if (existingExtra) return
  let hasHeadroom = false
  if (existing) {
    try {
      const parsed = JSON.parse(existing) as StoredChannel
      if (parsed.channelId?.toLowerCase() === entry.channelId.toLowerCase()) return
      hasHeadroom = parsed.opened !== false && parseMicro(parsed.deposit) > parseMicro(parsed.cumulativeAmount)
    } catch {
      hasHeadroom = false
    }
  }
  await stub.put(hasHeadroom ? extraKey : key, JSON.stringify(entry))
}

export async function activeMachChannel(env: Cloudflare.Env, swarm: string): Promise<(StoredChannel & { headroom: bigint }) | undefined> {
  const stub = channelsStub(env, swarm + ':boundless')
  if (!stub || typeof stub.get !== 'function') return undefined
  const key = machChannelKey()
  const raw = await Promise.resolve(stub.get(key)).catch(() => null)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as StoredChannel
      const dep = parseMicro(parsed.deposit)
      const cum = parseMicro(parsed.cumulativeAmount)
      if (parsed.opened !== false && dep > cum && parsed.descriptor?.payer) return { ...parsed, headroom: dep - cum }
    } catch {
      undefined
    }
  }
  if (typeof stub.list !== 'function' || typeof stub.put !== 'function') return undefined
  const all = await Promise.resolve(stub.list()).catch(() => [] as string[])
  let best: { ch: StoredChannel; headroom: bigint } | undefined
  for (const item of all) {
    try {
      const parsed = JSON.parse(item) as StoredChannel
      if (!parsed || parsed.opened === false || !parsed.descriptor?.payer) continue
      if (parsed.descriptor.token?.toLowerCase() !== Chain.mach.address.toLowerCase()) continue
      const headroom = parseMicro(parsed.deposit) - parseMicro(parsed.cumulativeAmount)
      if (headroom > 0n && (!best || headroom > best.headroom)) best = { ch: parsed, headroom }
    } catch {
      undefined
    }
  }
  if (!best) return undefined
  await stub.put(key, JSON.stringify(best.ch))
  if (typeof stub.del === 'function') await Promise.resolve(stub.del('chan-extra:' + best.ch.channelId.toLowerCase())).catch(() => undefined)
  return { ...best.ch, headroom: best.headroom }
}

export async function rotateMachChannel(
  env: Cloudflare.Env,
  swarm: string,
  excludeChannelId: `0x${string}`,
): Promise<(StoredChannel & { headroom: bigint }) | undefined> {
  const stub = channelsStub(env, swarm + ':boundless')
  if (!stub || typeof stub.list !== 'function' || typeof stub.put !== 'function') return undefined
  const key = machChannelKey()
  const exclude = excludeChannelId.toLowerCase()
  const rawCurrent = typeof stub.get === 'function' ? await Promise.resolve(stub.get(key)).catch(() => null) : null
  let current: StoredChannel | undefined
  if (rawCurrent) {
    try {
      current = JSON.parse(rawCurrent) as StoredChannel
    } catch {
      current = undefined
    }
  }
  const all = await Promise.resolve(stub.list()).catch(() => [] as string[])
  let best: { ch: StoredChannel; headroom: bigint } | undefined
  for (const item of all) {
    try {
      const parsed = JSON.parse(item) as StoredChannel
      if (!parsed || parsed.opened === false || !parsed.descriptor?.payer) continue
      if (parsed.descriptor.token?.toLowerCase() !== Chain.mach.address.toLowerCase()) continue
      if (parsed.channelId?.toLowerCase() === exclude) continue
      const headroom = parseMicro(parsed.deposit) - parseMicro(parsed.cumulativeAmount)
      if (headroom > 0n && (!best || headroom > best.headroom)) best = { ch: parsed, headroom }
    } catch {
      undefined
    }
  }
  if (!best) return undefined
  if (current && current.channelId?.toLowerCase() === exclude && current.opened !== false) {
    const headroom = parseMicro(current.deposit) - parseMicro(current.cumulativeAmount)
    if (headroom > 0n) await stub.put('chan-extra:' + current.channelId.toLowerCase(), JSON.stringify(current))
  }
  await stub.put(key, JSON.stringify(best.ch))
  if (typeof stub.del === 'function') await Promise.resolve(stub.del('chan-extra:' + best.ch.channelId.toLowerCase())).catch(() => undefined)
  return { ...best.ch, headroom: best.headroom }
}

export async function credit(env: Cloudflare.Env, swarm: string): Promise<Result<Standing>> {
  const walletAddress = await address(env, swarm)
  if (!walletAddress) return { detail: 'Swarms wallet seed is not configured.', ok: false, status: Limits.Http.unavailable }
  const [live, recorded, boundless, e2b] = await Promise.all([
    onChainBalance(env, walletAddress),
    recordedDeposits(env, swarm),
    channelSummary(env, swarm + ':boundless'),
    channelSummary(env, swarm + ':e2b'),
  ])
  if (!live.ok) return live
  const left = live.value + boundless.headroom + e2b.headroom
  const deposited = recorded > left ? recorded : left
  const spent = deposited > left ? deposited - left : 0n
  return { ok: true, value: { deposited: toDollars(String(deposited)), left: toDollars(String(left)), spent: toDollars(String(spent)) } }
}

type RpcLog = { address?: string; data?: string; logIndex?: string; topics?: string[] }

export async function credited(env: Cloudflare.Env, swarm: string, hash: string): Promise<Result<{ created: boolean; credit: Standing; deposits: Deposit[] }>> {
  const rpcUrl = (env as unknown as { TEMPO_RPC?: string }).TEMPO_RPC ?? 'https://rpc.tempo.xyz'
  const [swarmAddr, op] = await Promise.all([address(env, swarm), address(env, 'operator')])
  if (!swarmAddr) return { detail: 'Swarms wallet seed is not configured.', ok: false, status: Limits.Http.unavailable }
  const recipients = new Set([swarmAddr.toLowerCase(), Chain.recipient.toLowerCase()])
  const expectedMemo = (op ? Credit.memo(op, swarm) : Credit.memo(swarmAddr, swarm)).toLowerCase() as `0x${string}`
  const expectedPrefix = slice(expectedMemo, 0, Limits.SharedCredit.tagBytes).toLowerCase()
  const rpcRes = await fetch(rpcUrl, {
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'eth_getTransactionReceipt', params: [hash] }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(Limits.Wallet.rpcTimeoutMs),
  })
  if (!rpcRes.ok) return { detail: 'Tempo RPC returned HTTP ' + rpcRes.status, ok: false, status: Limits.Http.upstream }
  const parsed = (await rpcRes.json()) as { result?: { logs?: RpcLog[]; status?: string } | null }
  const receipt = parsed.result
  if (!receipt) return { detail: 'Transaction receipt not found yet.', ok: false, status: Limits.Http.missing }
  if (receipt.status !== '0x1') return { detail: 'Transaction reverted.', ok: false, status: Limits.Http.invalid }
  const matched: Deposit[] = []
  const openedChannels: { entry: StoredChannel; log: number }[] = []
  const origin = boundlessOrigin(env)
  for (const log of receipt.logs ?? []) {
    const [rawTopic0, topic1, topic2, topic3] = log.topics ?? []
    const topic0 = rawTopic0?.toLowerCase()
    if (topic0 === channelOpenedTopic && log.address?.toLowerCase() === Chain.escrow.toLowerCase() && topic1 && topic2 && topic3 && log.data) {
      try {
        const channelId = topic1.toLowerCase() as `0x${string}`
        const payer = unpadAddress(topic2)
        const payee = unpadAddress(topic3)
        const [operator, tokenAddr, authorizedSigner, salt, expiringNonceHash, deposit] = decodeAbiParameters(channelOpenedParams, log.data as `0x${string}`)
        const token = tokenOf(tokenAddr)
        const signerOk = !guards.machChannelAuth || authorizedSigner.toLowerCase() === swarmAddr.toLowerCase()
        const payeeOk = !guards.machChannelAuth || payee.toLowerCase() === Chain.boundlessPayee.toLowerCase()
        const operatorOk = !guards.machChannelAuth || operator.toLowerCase() === Chain.boundlessOperator.toLowerCase()
        if (token === 'mach' && signerOk && payeeOk && operatorOk && deposit > 0n) {
          const logIdx = log.logIndex ? Number.parseInt(log.logIndex, Limits.Wallet.hexRadix) : 0
          matched.push({ amount: toDollars(String(deposit)), from: payer, log: logIdx, tag: Credit.tagFrom(salt.toLowerCase() as `0x${string}`), token })
          openedChannels.push({
            entry: {
              chainId: Chain.chain.id,
              channelId,
              cumulativeAmount: '0',
              deposit: String(deposit),
              descriptor: {
                authorizedSigner: authorizedSigner.toLowerCase() as `0x${string}`,
                expiringNonceHash: expiringNonceHash.toLowerCase() as `0x${string}`,
                operator: operator.toLowerCase() as `0x${string}`,
                payee,
                payer,
                salt: salt.toLowerCase() as `0x${string}`,
                token: tokenAddr.toLowerCase() as `0x${string}`,
              },
              escrow: Chain.escrow,
              opened: true,
              origin,
            },
            log: logIdx,
          })
        }
      } catch {
        continue
      }
      continue
    }
    if (topic0 !== transferTopic && topic0 !== transferWithMemoTopic) continue
    const token = log.address ? tokenOf(log.address) : undefined
    if (!token || !log.topics?.[1] || !log.topics?.[2]) continue
    const to = unpadAddress(log.topics[2])
    if (!recipients.has(to)) continue
    const memoTopic = log.topics[Limits.Wallet.memoTopicIndex]
    if (
      to === Chain.recipient.toLowerCase() &&
      topic0 === transferWithMemoTopic &&
      memoTopic &&
      slice(memoTopic as `0x${string}`, 0, Limits.SharedCredit.tagBytes).toLowerCase() !== expectedPrefix
    )
      continue
    const tag = (topic0 === transferWithMemoTopic && memoTopic ? Credit.tagFrom(memoTopic as `0x${string}`) : Credit.tag(swarm)).toLowerCase() as `0x${string}`
    const rawAmount = log.data ? BigInt(log.data) : 0n
    if (rawAmount <= 0n) continue
    const logIdx = log.logIndex ? Number.parseInt(log.logIndex, Limits.Wallet.hexRadix) : 0
    matched.push({ amount: toDollars(String(rawAmount)), from: unpadAddress(log.topics[1]), log: logIdx, tag, token })
  }
  if (!matched.length) return { detail: 'No matching Tempo deposit log found for this swarm wallet.', ok: false, status: Limits.Http.invalid }
  const now = Date.now()
  const existing = await env.DB.prepare('SELECT log_idx FROM swarm_deposits WHERE hash = ?').bind(hash.toLowerCase()).all<{ log_idx: number }>()
  const seen = new Set((existing.results ?? []).map((r) => r.log_idx))
  const fresh = matched.filter((d) => !seen.has(d.log))
  const freshChannels = openedChannels.filter((item) => !seen.has(item.log))
  if (freshChannels.length) await Promise.all(freshChannels.map((item) => storeMachChannel(env, swarm, item.entry)))
  if (fresh.length) {
    const stmts = fresh.map((d) =>
      env.DB.prepare(
        'INSERT OR IGNORE INTO swarm_deposits (hash, log_idx, swarm, sender, token, amount_micro, tag, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(hash.toLowerCase(), d.log, swarm, d.from, d.token, String(Memo.units(d.amount)), d.tag, now),
    )
    await env.DB.batch(stmts)
  }
  const standing = await credit(env, swarm)
  if (!standing.ok) return standing
  return { ok: true, value: { created: fresh.length > 0, credit: standing.value, deposits: matched } }
}

export async function deposits(env: Cloudflare.Env, swarm: string): Promise<Result<{ deposits: Credited[] }>> {
  const rows = await env.DB.prepare(
    'SELECT hash, log_idx, sender, token, amount_micro, tag, created_at FROM swarm_deposits WHERE swarm = ? ORDER BY created_at DESC',
  )
    .bind(swarm)
    .all<{ amount_micro: string; created_at: number; hash: string; log_idx: number; sender: string; tag: string; token: Deposit['token'] }>()
  return {
    ok: true,
    value: {
      deposits: (rows.results ?? []).map((row) => ({
        amount: toDollars(row.amount_micro),
        created_at: row.created_at,
        from: row.sender as `0x${string}`,
        hash: row.hash as `0x${string}`,
        log: row.log_idx,
        tag: row.tag as `0x${string}`,
        token: row.token,
      })),
    },
  }
}

export async function backings(env: Cloudflare.Env, swarm: string): Promise<Result<{ backings: Backing[]; left: string; spent: string }>> {
  const rows = await env.DB.prepare(
    'SELECT backer, key_addr, limit_micro, spent_micro, expires_at, ended, created_at FROM swarm_backings WHERE swarm = ? ORDER BY created_at DESC',
  )
    .bind(swarm)
    .all<{ backer: string; created_at: number; ended: number; expires_at: number | null; key_addr: string; limit_micro: string; spent_micro: string }>()
  let totalRemaining = 0n
  let totalSpent = 0n
  const list: Backing[] = (rows.results ?? []).map((row) => {
    const limit = BigInt(row.limit_micro || '0')
    const spentVal = BigInt(row.spent_micro || '0')
    const rem = row.ended ? 0n : limit > spentVal ? limit - spentVal : 0n
    totalRemaining += rem
    totalSpent += spentVal
    return {
      backer: row.backer as `0x${string}`,
      createdAt: row.created_at,
      ended: row.ended !== 0,
      expiresAt: row.expires_at,
      key: row.key_addr as `0x${string}`,
      left: toDollars(String(rem)),
      limit: toDollars(String(limit)),
      spent: toDollars(String(spentVal)),
      tag: null,
      token: null,
    }
  })
  return { ok: true, value: { backings: list, left: toDollars(String(totalRemaining)), spent: toDollars(String(totalSpent)) } }
}

export async function feedback(env: Cloudflare.Env, swarm: string | null, body: unknown): Promise<Result<{ id: string }>> {
  const id = 'fb_' + crypto.randomUUID().replace(/-/g, '').slice(0, Limits.Wallet.feedbackIdBytes)
  await env.DB.prepare('INSERT INTO feedback (id, swarm, body, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, swarm, typeof body === 'string' ? body : JSON.stringify(body), Date.now())
    .run()
  return { ok: true, value: { id } }
}
