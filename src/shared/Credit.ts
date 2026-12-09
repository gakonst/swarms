import { concat, keccak256, size, slice, stringToHex } from 'viem'
import * as Transfer from './Transfer.ts'
import * as Limits from './Limits.ts'

export const chainId = Limits.SharedCredit.chainId

export function backing(key: string) {
  return 'backing:' + key.toLowerCase()
}

export function app(swarm: string) {
  return `swarm-${swarm}`
}

export function tag(swarm: string, note?: string | null) {
  return slice(Transfer.memo(swarm, note), 0, Limits.SharedCredit.tagBytes)
}

export function memo(owner: string, swarm: string, note?: string | null) {
  return concat([
    slice(keccak256(stringToHex(`gateway:credit:${chainId}:${owner.toLowerCase()}:${app(swarm)}`)), 0, Limits.SharedCredit.tagBytes),
    tag(swarm, note),
  ])
}

export function tagFrom(value: `0x${string}`): `0x${string}` {
  const lower = value.toLowerCase() as `0x${string}`
  return size(lower) > Limits.SharedCredit.tagBytes ? slice(lower, Limits.SharedCredit.tagBytes) : lower
}

export function salt(nonce: `0x${string}`, fullMemo: `0x${string}`): `0x${string}` {
  return concat([slice(nonce, 0, Limits.SharedCredit.tagBytes), tagFrom(fullMemo)])
}

export function matchesTag(depositTag: string, swarm: string, note?: string | null) {
  const lower = depositTag.toLowerCase()
  if (!lower.startsWith('0x')) return false
  return tagFrom(lower as `0x${string}`) === tag(swarm, note).toLowerCase()
}
