import { z } from 'zod'
import { assert, never } from '../shared/Assert.ts'
import * as Limits from '../shared/Limits.ts'
import * as Site from '../shared/Site.ts'
import * as Problem from './Problem.ts'
import * as Runtime from './Runtime.ts'
import * as Store from './Store.ts'

export const path = '/feedback'

export async function feedback(env: Cloudflare.Env) {
  return {
    async fetch(request: Request): Promise<Response> {
      if (request.method === 'GET' || request.method === 'HEAD') {
        const rows = await env.DB.prepare('SELECT id, swarm, body, created_at FROM swarm_feedback ORDER BY created_at DESC LIMIT 50')
          .all<{ body: string; created_at: number; id: string; swarm: string | null }>()
          .catch(() => ({ results: [] as { body: string; created_at: number; id: string; swarm: string | null }[] }))
        return Response.json({ items: rows.results ?? [] }, { status: Limits.Http.ok })
      }
      if (request.method !== 'POST') return new Response('Method not allowed', { status: Limits.Http.notAllowed })
      const body = await request.json().catch(() => null)
      const saved = await Runtime.feedback(env, null, body)
      if (!saved.ok) return Response.json({ detail: saved.detail }, { status: saved.status })
      return Response.json({ id: saved.value.id, link: path + '/' + saved.value.id }, { status: Limits.Http.created })
    },
  }
}

export const schema = z.object({
  context: z
    .string()
    .trim()
    .max(Limits.Feedback.contextMost)
    .optional()
    .describe('What helps reproduce it: the calls made, ids, the exact error that came back. Never credentials.'),
  kind: z.enum(['bug', 'feature', 'question', 'other']).default('bug').describe('bug, feature, question or other.'),
  message: z
    .string()
    .trim()
    .min(Limits.Feedback.messageLeast)
    .max(Limits.Feedback.messageMost)
    .describe('What was tried, what was expected and what happened.'),
  swarm: z.string().trim().min(1).max(Limits.Feedback.swarmMost).optional().describe('The swarm it is about, the last part of its page URL /s/<id>.'),
})

const answer = z
  .object({
    detail: z.string().optional().catch(undefined),
    id: z.string().optional().catch(undefined),
    link: z.string().optional().catch(undefined),
    reason: z.string().optional().catch(undefined),
  })
  .catch({})

export type Filing = { at: 'filed'; id: string; link: string } | { at: 'failed'; why: string }

export function filing(ok: boolean, status: number, raw: unknown): Filing {
  const found = answer.parse(raw)
  if (!ok || !found.id || !found.link) return { at: 'failed', why: found.detail ?? found.reason ?? `status ${status}` }
  assert(found.id.length > 0 && found.link.length > 0, 'a filed report has an id and a link', found)
  return { at: 'filed', id: found.id, link: found.link }
}

export async function file(env: Cloudflare.Env, input: unknown): Promise<Problem.Result<{ id: string; link: string }>> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return Problem.invalid(parsed.error)
  const report = parsed.data
  if (report.swarm && !(await Store.exists(env, report.swarm))) return Problem.fail(Limits.Http.missing, 'not_found', 'No swarm has this id.')
  const saved = await Runtime.feedback(env, report.swarm ?? null, report)
  const origin = new URL(Site.home(env)).origin
  const filed = filing(
    saved.ok,
    saved.ok ? Limits.Http.created : saved.status,
    saved.ok ? { id: saved.value.id, link: path + '/' + saved.value.id } : { detail: saved.detail },
  )
  switch (filed.at) {
    case 'failed':
      return Problem.fail(Limits.Http.upstream, 'upstream_failed', `The report was not filed: ${filed.why}`)
    case 'filed':
      return Problem.ok({ id: filed.id, link: new URL(filed.link, origin).href })
    default:
      return never(filed, 'feedback filing')
  }
}
