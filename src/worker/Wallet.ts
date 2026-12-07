import { privateKeyToAccount } from 'viem/accounts'
import { keccak256, toBytes } from 'viem'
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

export type Teammate = { budget: number | string | null; limit: number | string | null; member: `0x${string}`; role: 'admin' | 'member' }

const transferTopic = keccak256(toBytes('Transfer(address,address,uint256)'))
const transferWithMemoTopic = keccak256(toBytes('TransferWithMemo(address,address,uint256,bytes32)'))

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

export async function privateKey(env: Cloudflare.Env): Promise<`0x${string}` | undefined> {
  const raw = await Filled.secret(env, 'SWARMS_WALLET_KEY')
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  return (trimmed.startsWith('0x') ? trimmed : '0x' + trimmed) as `0x${string}`
}

export async function account(env: Cloudflare.Env) {
  const key = await privateKey(env)
  return key ? privateKeyToAccount(key) : undefined
}

export async function address(env: Cloudflare.Env): Promise<`0x${string}` | undefined> {
  const acc = await account(env)
  return acc?.address
}

function toDollars(micro: string) {
  return Memo.decimal(BigInt(micro || '0'))
}

export async function credit(env: Cloudflare.Env, swarm: string): Promise<Result<Standing>> {
  const row = await env.DB.prepare('SELECT balance, spent FROM swarms WHERE id = ?').bind(swarm).first<{ balance: string; spent: string }>()
  if (!row) return { detail: 'Swarm not found.', ok: false, status: Limits.Http.missing }
  const deposited = BigInt(row.balance || '0')
  const spent = BigInt(row.spent || '0')
  const left = deposited > spent ? deposited - spent : 0n
  return { ok: true, value: { deposited: toDollars(String(deposited)), left: toDollars(String(left)), spent: toDollars(String(spent)) } }
}

export async function spend(env: Cloudflare.Env, swarm: string, micro: bigint) {
  if (micro <= 0n) return
  const row = await env.DB.prepare('SELECT spent FROM swarms WHERE id = ?').bind(swarm).first<{ spent: string }>()
  if (!row) return
  const next = BigInt(row.spent || '0') + micro
  await env.DB.prepare('UPDATE swarms SET spent = ? WHERE id = ?').bind(String(next), swarm).run()
}

type RpcLog = { address?: string; data?: string; logIndex?: string; topics?: string[] }

export async function credited(env: Cloudflare.Env, swarm: string, hash: string): Promise<Result<{ created: boolean; credit: Standing; deposits: Deposit[] }>> {
  const rpcUrl = (env as unknown as { TEMPO_RPC?: string }).TEMPO_RPC ?? 'https://rpc.tempo.xyz'
  const op = await address(env)
  const recipients = new Set([Chain.recipient.toLowerCase(), ...(op ? [op.toLowerCase()] : [])])
  const expectedTag = op ? Credit.memo(op, swarm).toLowerCase() : undefined
  const rpcRes = await fetch(rpcUrl, {
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'eth_getTransactionReceipt', params: [hash] }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(Limits.Wallet.rpcTimeoutMs),
  })
  if (!rpcRes.ok) return { detail: 'Tempo RPC returned HTTP ' + rpcRes.status, ok: false, status: Limits.Http.upstream }
  const parsed = (await rpcRes.json()) as { result?: { logs?: RpcLog[]; status?: string } | null }
  const receipt = parsed.result
  if (!receipt || receipt.status !== '0x1') return { detail: 'Transaction receipt not found or reverted.', ok: false, status: Limits.Http.invalid }
  const matched: Deposit[] = []
  for (const log of receipt.logs ?? []) {
    const topic0 = log.topics?.[0]?.toLowerCase()
    if (topic0 !== transferTopic && topic0 !== transferWithMemoTopic) continue
    const token = log.address ? tokenOf(log.address) : undefined
    if (!token || !log.topics?.[1] || !log.topics?.[2]) continue
    const to = unpadAddress(log.topics[2])
    if (!recipients.has(to)) continue
    const memoTopic = log.topics[Limits.Wallet.memoTopicIndex]
    const tag = (
      topic0 === transferWithMemoTopic && memoTopic ? memoTopic : (expectedTag ?? '0x' + '0'.repeat(Limits.Wallet.padTopic))
    ).toLowerCase() as `0x${string}`
    if (expectedTag && topic0 === transferWithMemoTopic && tag !== expectedTag) continue
    const rawAmount = log.data ? BigInt(log.data) : 0n
    if (rawAmount <= 0n) continue
    const logIdx = log.logIndex ? Number.parseInt(log.logIndex, Limits.Wallet.hexRadix) : 0
    matched.push({ amount: toDollars(String(rawAmount)), from: unpadAddress(log.topics[1]), log: logIdx, tag, token })
  }
  if (!matched.length) return { detail: 'No matching Tempo deposit log found in transaction.', ok: false, status: Limits.Http.invalid }
  const now = Date.now()
  const existing = await env.DB.prepare('SELECT log_idx FROM swarm_deposits WHERE hash = ?').bind(hash.toLowerCase()).all<{ log_idx: number }>()
  const seen = new Set((existing.results ?? []).map((r) => r.log_idx))
  const fresh = matched.filter((d) => !seen.has(d.log))
  if (fresh.length) {
    const addedMicro = fresh.reduce((sum, d) => sum + Memo.units(d.amount), 0n)
    const stmts = fresh.map((d) =>
      env.DB.prepare(
        'INSERT OR IGNORE INTO swarm_deposits (hash, log_idx, swarm, sender, token, amount_micro, tag, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(hash.toLowerCase(), d.log, swarm, d.from, d.token, String(Memo.units(d.amount)), d.tag, now),
    )
    const row = await env.DB.prepare('SELECT balance FROM swarms WHERE id = ?').bind(swarm).first<{ balance: string }>()
    if (row) stmts.push(env.DB.prepare('UPDATE swarms SET balance = ? WHERE id = ?').bind(String(BigInt(row.balance || '0') + addedMicro), swarm))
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

export async function team(env: Cloudflare.Env, name: string): Promise<Result<{ address: `0x${string}` }>> {
  const raw = keccak256(toBytes(name + ':' + crypto.randomUUID()))
  const teamAddress = ('0x' + raw.slice(Limits.Wallet.addressSlice)).toLowerCase() as `0x${string}`
  await env.DB.prepare('INSERT INTO teams (id, name, created_at) VALUES (?, ?, ?)').bind(teamAddress, name, Date.now()).run()
  return { ok: true, value: { address: teamAddress } }
}

export async function disband(env: Cloudflare.Env, teamId: string): Promise<Result<unknown>> {
  await env.DB.batch([env.DB.prepare('DELETE FROM team_members WHERE team = ?').bind(teamId), env.DB.prepare('DELETE FROM teams WHERE id = ?').bind(teamId)])
  return { ok: true, value: { ok: true } }
}

export async function teammates(env: Cloudflare.Env, teamId: string): Promise<Result<{ memberBudget: number | string | null; members: Teammate[] }>> {
  const t = await env.DB.prepare('SELECT member_budget FROM teams WHERE id = ?').bind(teamId).first<{ member_budget: number | null }>()
  const rows = await env.DB.prepare('SELECT member, role, budget FROM team_members WHERE team = ? ORDER BY created_at ASC')
    .bind(teamId)
    .all<{ budget: number | null; member: string; role: 'admin' | 'member' }>()
  return {
    ok: true,
    value: {
      memberBudget: t?.member_budget ?? null,
      members: (rows.results ?? []).map((row) => ({
        budget: row.budget,
        limit: row.budget ?? t?.member_budget ?? null,
        member: row.member as `0x${string}`,
        role: row.role,
      })),
    },
  }
}

export async function enlist(
  env: Cloudflare.Env,
  teamId: string,
  input: { budget?: number | null; member: string; role: 'admin' | 'member' },
): Promise<Result<unknown>> {
  await env.DB.prepare('INSERT OR REPLACE INTO team_members (team, member, role, budget, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(teamId, input.member.toLowerCase(), input.role, input.budget ?? null, Date.now())
    .run()
  return { ok: true, value: { ok: true } }
}

export async function dismiss(env: Cloudflare.Env, teamId: string, member: string): Promise<Result<unknown>> {
  await env.DB.prepare('DELETE FROM team_members WHERE team = ? AND member = ?').bind(teamId, member.toLowerCase()).run()
  return { ok: true, value: { ok: true } }
}

export async function allowance(env: Cloudflare.Env, teamId: string, memberBudget: number | null): Promise<Result<unknown>> {
  await env.DB.prepare('UPDATE teams SET member_budget = ? WHERE id = ?').bind(memberBudget, teamId).run()
  return { ok: true, value: { ok: true } }
}

export async function feedback(env: Cloudflare.Env, swarm: string | null, body: unknown): Promise<Result<{ id: string }>> {
  const id = 'fb_' + crypto.randomUUID().replace(/-/g, '').slice(0, Limits.Wallet.teamIdBytes)
  await env.DB.prepare('INSERT INTO feedback (id, swarm, body, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, swarm, typeof body === 'string' ? body : JSON.stringify(body), Date.now())
    .run()
  return { ok: true, value: { id } }
}
