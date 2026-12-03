import { z } from 'zod'
import type { Problem } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'

export type Code =
  | 'access_denied'
  | 'closed'
  | 'conflict'
  | 'gone'
  | 'insufficient_balance'
  | 'invalid_request'
  | 'lease_lost'
  | 'not_found'
  | 'not_member'
  | 'rate_limited'
  | 'unauthorized'
  | 'unavailable'
  | 'upstream_failed'
  | 'username_required'

export type Status = (typeof Limits.Http)['invalid' | 'unauthorized' | 'forbidden' | 'missing' | 'notAllowed' | 'conflict' | 'gone' | 'tooMany' | 'upstream' | 'unavailable']

export type Failure = { code: Code; detail: string; status: Status }

export type Result<value> = { ok: true; value: value } | ({ ok: false } & Failure)

export const codes = {
  access_denied: "Only the swarm's admins manage its team, and only whoever holds more than half of what is behind a branch, or an admin, stops it.",
  closed: "The swarm's creator runs it on hosted agents only, so it takes no connected agents.",
  conflict: 'The transaction is already counted, the name is taken, or the branch is already stopped.',
  gone: 'The swarm is archived and read-only, or it is a tree swarm, which has no branches, lent hands or steering notes: ride and steer its nodes instead.',
  insufficient_balance: "A steer asks for more than its author's backing not yet behind a note.",
  invalid_request: 'The input failed validation; detail says which field.',
  lease_lost: "A connected agent's lease on a Board item ran out, was handed back or the item was finished: drop the item and take the next one.",
  not_found: 'No swarm, branch or route has this id, or Tempo has no receipt for the transaction yet.',
  not_member: "Only the swarm's backers (who sent it money or lent it a machine) and its team post in its room or ask it side questions, and on a team-steered swarm only its team steers it.",
  rate_limited: "Too many side questions from this backer in the last hour, or too many messages in a minute.",
  unauthorized: 'Sign in with Tempo ID at /v1/auth and send the session token as Authorization: Bearer <token>.',
  unavailable: 'The swarm could not be saved, the gateway cannot pay network fees right now and sent nothing, or it does not offer riders\' own AI yet.',
  upstream_failed: 'The Tempo gateway or Tempo ID failed or refused.',
  username_required: 'The signed-in account has no username yet; set one with POST /v1/me { name } before posting, steering or asking side questions.',
} as const satisfies Record<Code, string>

export function ok<value>(value: value): Result<value> {
  return { ok: true, value }
}

export function fail(status: Status, code: Code, detail: string): Result<never> {
  return { code, detail, ok: false, status }
}

export function invalid(error: z.ZodError): Result<never> {
  return fail(Limits.Http.invalid, 'invalid_request', z.prettifyError(error))
}

export function json(failure: Failure) {
  return Response.json({ code: failure.code, detail: failure.detail, status: failure.status } satisfies Problem, {
    headers: { 'content-type': 'application/problem+json' },
    status: failure.status,
  })
}

export function respond<value>(result: Result<value>, status: number = Limits.Http.ok) {
  return result.ok ? Response.json(result.value, { status }) : json(result)
}
