import { DurableObject } from 'cloudflare:workers'

export class Channels extends DurableObject<Cloudflare.Env> {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env)
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS mpp_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)')
  }

  get(key: string): string | null {
    const row = this.ctx.storage.sql.exec<{ value: string }>('SELECT value FROM mpp_store WHERE key = ?', key).toArray()[0]
    return row ? row.value : null
  }

  put(key: string, value: string): void {
    const merged = guards.monotonicChannel ? mergeChannel(this.get(key), value) : value
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO mpp_store (key, value, updated_at) VALUES (?, ?, ?)', key, merged, Date.now())
  }

  del(key: string): void {
    if (!guards.deleteClears) return
    this.ctx.storage.sql.exec('DELETE FROM mpp_store WHERE key = ?', key)
  }

  list(): string[] {
    return this.ctx.storage.sql
      .exec<{ value: string }>('SELECT value FROM mpp_store')
      .toArray()
      .map((row) => row.value)
  }
}

export const guards = { deleteClears: true, monotonicChannel: true }

function parseBig(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || !raw) return null
  try {
    return BigInt(raw)
  } catch {
    return null
  }
}

export function mergeChannel(existing: string | null, incoming: string): string {
  if (!existing) return incoming
  try {
    const prev = JSON.parse(existing) as Record<string, unknown>
    const next = JSON.parse(incoming) as Record<string, unknown>
    if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return incoming
    if (typeof prev['channelId'] !== 'string' || prev['channelId'] !== next['channelId']) return incoming
    const prevCum = parseBig(prev['cumulativeAmount'])
    const nextCum = parseBig(next['cumulativeAmount'])
    const prevDep = parseBig(prev['deposit'])
    const nextDep = parseBig(next['deposit'])
    const bestCum = prevCum !== null && nextCum !== null ? (prevCum > nextCum ? prevCum : nextCum) : (nextCum ?? prevCum)
    const bestDep = prevDep !== null && nextDep !== null ? (prevDep > nextDep ? prevDep : nextDep) : (nextDep ?? prevDep)
    return JSON.stringify({
      ...next,
      ...(bestCum !== null ? { cumulativeAmount: String(bestCum) } : {}),
      ...(bestDep !== null ? { deposit: String(bestDep) } : {}),
    })
  } catch {
    return incoming
  }
}

export type StoreHandle = {
  delete(key: string): Promise<void>
  get<value = unknown>(key: string): Promise<value | null>
  put(key: string, value: unknown): Promise<void>
}

export function store(env: Cloudflare.Env, scope = 'swarms'): StoreHandle {
  const ns = (env as unknown as { CHANNELS?: DurableObjectNamespace<Channels> }).CHANNELS
  if (!ns) {
    const local = new Map<string, string>()
    return {
      async delete(key) {
        if (!guards.deleteClears) return
        local.delete(key)
      },
      async get<value = unknown>(key: string) {
        const raw = local.get(key)
        return raw === undefined ? null : (JSON.parse(raw) as value)
      },
      async put(key, value) {
        if (value === undefined) {
          if (guards.deleteClears) local.delete(key)
          return
        }
        local.set(key, JSON.stringify(value))
      },
    }
  }
  const stub = ns.get(ns.idFromName(scope))
  return {
    async delete(key) {
      await stub.del(key)
    },
    async get<value = unknown>(key: string) {
      const raw = await stub.get(key)
      return raw === null ? null : (JSON.parse(raw) as value)
    },
    async put(key, value) {
      if (value === undefined) {
        await stub.del(key)
        return
      }
      await stub.put(key, JSON.stringify(value))
    },
  }
}

export type KvHandle = {
  delete(key: string): Promise<void>
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
}

export function kv(env: Cloudflare.Env, scope = 'swarms'): KvHandle {
  const ns = (env as unknown as { CHANNELS?: DurableObjectNamespace<Channels> }).CHANNELS
  if (!ns) {
    const local = new Map<string, string>()
    return {
      async delete(key) {
        if (!guards.deleteClears) return
        local.delete(key)
      },
      async get(key) {
        return local.get(key)
      },
      async set(key, value) {
        local.set(key, value)
      },
    }
  }
  const stub = ns.get(ns.idFromName(scope))
  return {
    async delete(key) {
      await stub.del(key)
    },
    async get(key) {
      const raw = await stub.get(key)
      return raw === null ? undefined : raw
    },
    async set(key, value) {
      await stub.put(key, value)
    },
  }
}
