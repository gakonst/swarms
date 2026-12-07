import type { Provider } from '../shared/Api.ts'
import { clip, redact } from '../shared/Trail.ts'
import * as Limits from '../shared/Limits.ts'

export type Down = Exclude<Provider, 'gateway'>

export type Seen = { count: number; message: string; provider: Down; spent: boolean; tool: string }

export type Stalled = { count: number; message: string; tries: number }

export const repeats = Limits.Provider.repeats

export const firstMs = Limits.Provider.firstMs

export const mostMs = Limits.Provider.mostMs

export const guards = { gateway: true, pause: true }

const spend = /spend limit|spending limit|usage limit|monthly limit|budget exceeded|quota exceeded|payment required|insufficient|out of credits/i

const refuse =
  /\bHTTP (?:402|429|50[0234])\b|\b(?:402|429|50[0234])\b|rate limit|too many requests|service unavailable|bad gateway|gateway timeout|overloaded|capacity|temporarily unavailable|upstream|could not be reached|E2B refused|Browserbase refused/i

const own =
  /This app's credit has \$| was not paid: |cannot pay the network fee|fee sponsor is out of funds|treasury cannot cover|has too little credit|holds \$/i

const invalid = /\bHTTP 400\b|\binvalid_request\b/i

function said(text: string) {
  try {
    const parsed = JSON.parse(text) as { detail?: unknown; error?: unknown; message?: unknown }
    if (typeof parsed.detail === 'string') return parsed.detail
    if (typeof parsed.message === 'string') return parsed.message
    if (typeof parsed.error === 'string') return parsed.error
  } catch {
    return text
  }
  return text
}

export function machine(name: string) {
  return name.startsWith('compute_') || name.startsWith('browser_')
}

function providerOf(tool: string): Down {
  if (tool.startsWith('browser_')) return 'browserbase'
  return 'e2b'
}

export function found(tool: string, text: string, failed: boolean): Omit<Seen, 'count' | 'tool'> | undefined {
  if (!failed || !text || !machine(tool) || own.test(text) || invalid.test(text)) return undefined
  const spent = spend.test(text)
  if (!spent && !refuse.test(text)) return undefined
  return { message: clip(redact(said(text).replace(/\s+/g, ' ').trim()), Limits.Provider.messageMost), provider: providerOf(tool), spent }
}

export function next(seen: Seen | undefined, tool: string, hit: Omit<Seen, 'count' | 'tool'>): Seen {
  const same = seen !== undefined && seen.tool === tool && seen.provider === hit.provider && seen.message === hit.message
  return { ...hit, count: same ? seen.count + 1 : 1, tool }
}

export function decisive(seen: Seen | undefined): seen is Seen {
  return seen !== undefined && guards.pause && (seen.spent || seen.count >= repeats)
}

export function later(tries: number) {
  return Math.min(firstMs * 2 ** Math.max(0, tries - 1), mostMs)
}

export function stalled(held: Stalled | undefined, text: string): Stalled {
  return { count: (held?.count ?? 0) + 1, message: clip(redact(said(text).trim()), Limits.Provider.messageMost), tries: held?.tries ?? 0 }
}

export function halted(held: Stalled) {
  return guards.gateway && (held.tries > 0 || held.count >= repeats)
}
