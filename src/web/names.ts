import { useEffect, useSyncExternalStore } from 'react'
import type { Named } from '../shared/Api.ts'
import * as Api from './api.ts'
import { boot } from './boot.ts'
import * as Limits from '../shared/Limits.ts'
import { Capped } from './capped.ts'

export type Lookup = { at: 'loading' } | { at: 'found'; named: Named } | { at: 'free' } | { at: 'failed'; why: string }

const names = new Capped<string, Lookup>(Limits.WebCache.namesMost)

const listeners = new Set<() => void>([])

function watch(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function put(name: string, lookup: Lookup) {
  names.set(name, lookup)
  for (const listener of listeners) listener()
}

export function keep(name: string, found: Named | null) {
  put(name, found ? { at: 'found', named: found } : { at: 'free' })
}

export function lookup(name: string): Lookup | undefined {
  if (typeof window !== 'undefined' && names.has(name)) return names.get(name)
  const data = boot()?.data
  if (!data || !(`name:${name}` in data)) return undefined
  const found = data[`name:${name}`] as Named | null
  return found ? { at: 'found', named: found } : { at: 'free' }
}

export function known(name: string): Named | null | undefined {
  const held = lookup(name)
  return held?.at === 'found' ? held.named : held?.at === 'free' ? null : undefined
}

export async function warm(name: string) {
  const held = lookup(name)
  if (held?.at === 'found') return held.named
  if (held?.at === 'free') return null
  if (held?.at !== 'loading') put(name, { at: 'loading' })
  try {
    const found = await Api.named(name)
    keep(name, found)
    return found
  } catch (error) {
    put(name, { at: 'failed', why: error instanceof Error ? error.message : String(error) })
    throw error
  }
}

function shown(name: string | undefined): Named | null | undefined | 'failed' {
  if (name === undefined) return undefined
  const held = lookup(name)
  return held?.at === 'failed' ? 'failed' : held?.at === 'found' ? held.named : held?.at === 'free' ? null : undefined
}

export function useNamed(name: string | undefined): Named | null | undefined | 'failed' {
  const found = useSyncExternalStore(
    watch,
    () => shown(name),
    () => shown(name),
  )
  useEffect(() => {
    if (name === undefined || lookup(name) !== undefined) return
    warm(name).catch(() => {})
  }, [name])
  return found
}
