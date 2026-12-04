import * as Limits from '../shared/Limits.ts'

export type Persona = 'anon' | 'owner-sub' | 'owner-limited' | 'lender' | 'backer' | 'broke'

const defaultVisitor = '0x7a3f5e1b2c4d6e8f9a0b1c2d3e4f5a6b7c8d9c2e'

const addresses: Record<Exclude<Persona, 'anon'>, `0x${string}`> = {
  backer: '0x4f60c1a9e8d7b6c5a4f3e2d1c0b9a8f7e6d5c4b3',
  broke: '0xc0ffee254729296a45a3885639ac7e10f9d54979',
  lender: '0x1d9c40e7b25a8f3c6e01d4b7a9f2c58e3b6d0a41',
  'owner-limited': defaultVisitor,
  'owner-sub': defaultVisitor,
}

export const personas: readonly { id: Persona; label: string; note: string; short: string }[] = [
  { id: 'owner-sub', label: 'Owner · Claude + Codex', note: '@gakonst with active Claude & OpenAI plans and $50 balance', short: 'Owner · Sub' },
  { id: 'owner-limited', label: 'Owner · Rate limited', note: '@gakonst with resting Claude plan and $0 balance', short: 'Owner · Limited' },
  { id: 'lender', label: 'Lender · @jxom', note: '@jxom with Claude + OpenAI plans and $25 balance', short: 'Lender' },
  { id: 'backer', label: 'Backer · @maya', note: '@maya with $25 balance and no AI plans connected', short: 'Backer' },
  { id: 'broke', label: 'Broke · @alex', note: '@alex signed in with $0 balance and no AI plans', short: 'Broke' },
  { id: 'anon', label: 'Signed out', note: 'Logged-out visitor browsing read-only', short: 'Anon' },
]

const params = typeof location === 'undefined' ? new URLSearchParams() : new URLSearchParams(location.search)

const rawScene = new Set((params.get('scene') ?? '').split(',').filter(Boolean))

const requested = params.get('as')

function parsePersona(value: string | null): Persona | undefined {
  return personas.some((item) => item.id === value) ? (value as Persona) : undefined
}

const explicit = parsePersona(requested)

export const staged = explicit !== undefined

export const persona: Persona = explicit ?? (rawScene.has('in') ? 'owner-sub' : 'anon')

export function actor(who: Persona): `0x${string}` | undefined {
  return who === 'anon' ? undefined : addresses[who]
}

export const pace = typeof window !== 'undefined' && window.top !== window ? Limits.WebStage.framedPace : 1

export const scene = new Set([...rawScene, ...(persona !== 'anon' && !rawScene.has('expired') ? ['in'] : [])])

export const visitor: `0x${string}` = actor(persona) ?? defaultVisitor
