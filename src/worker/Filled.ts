import * as Timing from './Timing.ts'

export const names = ['SWARMS_WALLET_SEED', 'SWARMS_GITHUB_WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET'] as const

export type Name = (typeof names)[number]

export type Secrets = Partial<Record<Name, string>>

type Source = { secrets(): Promise<Secrets> | Secrets }

export const guards = { dedupeVault: true, warmVault: true }

let kept: Secrets | undefined
let pending: Promise<Secrets> | undefined

async function vaulted(vault: Source) {
  if (kept) return kept
  if (guards.dedupeVault && pending) return pending
  const load = Timing.span('vault', Promise.resolve(vault.secrets())).then(
    (value) => {
      kept = value
      pending = undefined
      return value
    },
    (error: unknown) => {
      pending = undefined
      throw error
    },
  )
  if (guards.dedupeVault) pending = load
  return load
}

export async function secret(env: object, name: Name): Promise<string | undefined> {
  const own = (env as Record<string, unknown>)[name]
  if (typeof own === 'string') return own
  const vault = (env as { VAULT?: Source }).VAULT
  return vault ? (await vaulted(vault))[name] : undefined
}

export function warm(env: object): Promise<unknown> | undefined {
  const vault = (env as { VAULT?: Source }).VAULT
  if (!guards.warmVault || !vault || kept || pending) return undefined
  return vaulted(vault).catch(() => undefined)
}

export function reset() {
  kept = undefined
  pending = undefined
}
