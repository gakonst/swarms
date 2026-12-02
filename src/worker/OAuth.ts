import type { Address } from 'viem'
import { z } from 'zod'
import { assert, never } from '../shared/Assert.ts'
import * as Machine from './machines/Grant.ts'
import * as Operations from './Operations.ts'
import * as Replica from './Replica.ts'
import * as Sessions from './Sessions.ts'
import * as Limits from '../shared/Limits.ts'

export const scopes = Machine.scopes

export type Scope = Machine.Scope

export const meanings: Record<Scope, string> = {
  'swarms:admin': 'Rename and archive swarms you run, and remove hands from them.',
  'swarms:money': 'Count your rides and move your money between branches and nodes.',
  'swarms:read': 'Read every swarm, its feed, tree, machines and room.',
  'swarms:write': 'Start swarms, suggest and propose ideas, lend machines and set your own AI keys.',
}

export const fallback: Scope[] = ['swarms:read', 'swarms:write']

export const accessSeconds = Limits.OAuth.accessSeconds

const refreshMs = Limits.OAuth.refreshMs

const codeMs = Limits.OAuth.codeMs

const clientMs = Limits.OAuth.clientMs

export type Caller =
  | { bearer: 'none' }
  | { bearer: 'invalid' }
  | { address: Address; bearer: 'oauth'; scopes: ReadonlySet<Scope> }
  | { address: Address; bearer: 'session' }
  | { address: Address | undefined; bearer: 'operator' }

export function scoped(caller: Caller): ReadonlySet<Scope> {
  switch (caller.bearer) {
    case 'none':
    case 'invalid':
      return new Set<Scope>(['swarms:read'])
    case 'oauth':
      return caller.scopes
    case 'session':
    case 'operator':
      return new Set<Scope>(scopes)
    default:
      return never(caller, 'OAuth caller')
  }
}

export function address(caller: Caller): Address | undefined {
  return caller.bearer === 'oauth' || caller.bearer === 'session' || caller.bearer === 'operator' ? caller.address : undefined
}

export function operated(caller: Caller) {
  return caller.bearer === 'operator'
}

type Client = Machine.Client

type Grant = Machine.Grant

type Failure = { error: string; error_description: string }

export type Outcome<value> = { ok: true; value: value } | { failure: Failure; ok: false; status: number }

function fail(status: number, error: string, error_description: string): Outcome<never> {
  return { failure: { error, error_description }, ok: false, status }
}

export function resource(site: string) {
  return `${site}/mcp`
}

export function metadata(site: string) {
  return `${site}/.well-known/oauth-protected-resource/mcp`
}

export function protectedResource(site: string) {
  return {
    authorization_servers: [site],
    bearer_methods_supported: ['header'],
    resource: resource(site),
    resource_documentation: `${site}/docs#mcp`,
    resource_name: 'Swarms',
    scopes_supported: scopes,
  }
}

export function server(site: string) {
  return {
    authorization_endpoint: `${site}/oauth/authorize`,
    code_challenge_methods_supported: ['S256'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    issuer: site,
    registration_endpoint: `${site}/oauth/register`,
    response_modes_supported: ['query'],
    response_types_supported: ['code'],
    revocation_endpoint: `${site}/oauth/revoke`,
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: scopes,
    service_documentation: `${site}/docs#mcp`,
    token_endpoint: `${site}/oauth/token`,
    token_endpoint_auth_methods_supported: ['none'],
  }
}

export function challenge(site: string, options: { error?: { code: 'insufficient_scope' | 'invalid_token'; description: string }; scope?: string } = {}) {
  const parts = [`resource_metadata="${metadata(site)}"`]
  if (options.error) parts.push(`error="${options.error.code}"`, `error_description="${options.error.description.replace(/"/g, "'")}"`)
  parts.push(`scope="${options.scope ?? fallback.join(' ')}"`)
  return `Bearer ${parts.join(', ')}`
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function random(size: number) {
  return encode(crypto.getRandomValues(new Uint8Array(size)))
}

export async function digest(value: string) {
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
}

function db(env: Cloudflare.Env) {
  return Replica.primary(env).DB
}

async function put(env: Cloudflare.Env, key: string, record: Machine.Record, ms: number) {
  assert(Machine.kind(key) === record.kind, 'an OAuth record is kept under its own prefix', record.kind)
  const now = Date.now()
  const until = now + ms
  assert(until > now, 'an OAuth record expires after it is written', { ms })
  await db(env)
    .prepare('insert or replace into sessions (key, value, expires_at) values (?, ?, ?)')
    .bind(key, JSON.stringify(Machine.store(record)), until)
    .run()
}

type Row = { expires_at: number | null; value: string }

function live(key: string, row: Row | null): Machine.Record | undefined {
  if (!row || (row.expires_at !== null && row.expires_at <= Date.now())) return undefined
  let value: unknown
  try {
    value = JSON.parse(row.value)
  } catch {
    console.error('Unreadable OAuth record, treated as absent', { kind: Machine.kind(key) })
    return undefined
  }
  return Machine.parse(key, value)
}

async function read(env: Cloudflare.Env, key: string) {
  return live(key, await db(env).prepare('select value, expires_at from sessions where key = ?').bind(key).first<Row>())
}

const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/

function redirectable(uri: string) {
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return false
  }
  if (url.hash || url.username || url.password) return false
  if (['javascript:', 'data:', 'file:', 'blob:', 'vbscript:', 'about:'].includes(url.protocol)) return false
  if (url.protocol === 'http:') return loopback.test(url.hostname)
  return true
}

function matches(registered: string[], given: string) {
  if (registered.includes(given)) return true
  let asked: URL
  try {
    asked = new URL(given)
  } catch {
    return false
  }
  if (!loopback.test(asked.hostname)) return false
  return registered.some((each) => {
    const known = new URL(each)
    return known.protocol === asked.protocol && known.hostname === asked.hostname && known.pathname === asked.pathname && known.search === asked.search
  })
}

const challengeShape = new RegExp(`^[A-Za-z0-9_-]{${Limits.OAuth.challengeLeast},${Limits.OAuth.challengeMost}}$`)

export function parse(scope: unknown): Scope[] {
  if (typeof scope !== 'string' || !scope.trim()) return [...fallback]
  const asked = new Set(scope.trim().split(/\s+/))
  const known = scopes.filter((each) => asked.has(each))
  if (!known.length) return [...fallback]
  return known.includes('swarms:read') ? known : ['swarms:read', ...known]
}

const registration = z
  .object({
    client_name: z.string().trim().max(Limits.OAuth.clientNameMost).optional(),
    redirect_uris: z.array(z.string().max(Limits.OAuth.redirectMost)).min(1).max(Limits.OAuth.redirectsMost),
  })
  .loose()

export async function register(env: Cloudflare.Env, input: Record<string, unknown>): Promise<Outcome<Client & Record<string, unknown>>> {
  const parsed = registration.safeParse(input)
  if (!parsed.success)
    return fail(Limits.Http.invalid, 'invalid_client_metadata', parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '))
  const refused = parsed.data.redirect_uris.find((uri) => !redirectable(uri))
  if (refused)
    return fail(
      Limits.Http.invalid,
      'invalid_redirect_uri',
      `${refused} is not a redirect URI Swarms sends codes to: use https, a loopback http address or an app's own scheme, without a fragment.`,
    )
  const client: Client = {
    client_id: `swc_${random(Limits.OAuth.clientBytes)}`,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: parsed.data.client_name || 'An MCP client',
    redirect_uris: parsed.data.redirect_uris,
  }
  await put(env, Machine.prefixes.client + client.client_id, { client, kind: 'client' }, clientMs)
  return {
    ok: true,
    value: {
      ...client,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: scopes.join(' '),
      token_endpoint_auth_method: 'none',
    },
  }
}

export type Asked = {
  client_id: string
  client_name: string
  code_challenge: string
  redirect_host: string
  redirect_uri: string
  resource: string | null
  scopes: { meaning: string; scope: Scope }[]
  state: string | null
}

export async function request(env: Cloudflare.Env, params: Record<string, unknown>, site: string): Promise<Outcome<Asked>> {
  const text = (key: string) => (typeof params[key] === 'string' ? (params[key] as string) : undefined)
  const id = text('client_id')
  const found = id && id.startsWith('swc_') ? await read(env, Machine.prefixes.client + id) : undefined
  const client = found && found.kind === 'client' ? found.client : undefined
  if (!client) return fail(Limits.Http.invalid, 'invalid_client', 'This app is not registered with Swarms. Add the server to it again so it registers.')
  const redirect = text('redirect_uri') ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined)
  if (!redirect || !matches(client.redirect_uris, redirect))
    return fail(Limits.Http.invalid, 'invalid_request', 'The redirect URI is not one this app registered.')
  if (text('response_type') !== 'code') return fail(Limits.Http.invalid, 'unsupported_response_type', 'Swarms answers response_type=code only.')
  const challenged = text('code_challenge')
  if (!challenged || !challengeShape.test(challenged) || text('code_challenge_method') !== 'S256')
    return fail(Limits.Http.invalid, 'invalid_request', 'Send a PKCE code_challenge with code_challenge_method=S256.')
  const asked = text('resource') ?? null
  const target = asked?.replace(/\/+$/, '')
  if (target !== undefined && target !== resource(site) && target !== site)
    return fail(Limits.Http.invalid, 'invalid_target', `Swarms grants tokens for ${resource(site)} only.`)
  const url = new URL(redirect)
  return {
    ok: true,
    value: {
      client_id: client.client_id,
      client_name: client.client_name,
      code_challenge: challenged,
      redirect_host: url.host || url.protocol,
      redirect_uri: redirect,
      resource: asked,
      scopes: parse(text('scope')).map((scope) => ({ meaning: meanings[scope], scope })),
      state: text('state') ?? null,
    },
  }
}

function back(redirect: string, params: Record<string, string | null>) {
  const url = new URL(redirect)
  for (const [key, value] of Object.entries(params)) if (value !== null) url.searchParams.set(key, value)
  return url.href
}

export async function approve(
  env: Cloudflare.Env,
  input: Record<string, unknown>,
  token: string | undefined,
  site: string,
): Promise<Outcome<{ redirect: string }>> {
  const address = token ? await Sessions.holder(env, token).catch(() => undefined) : undefined
  if (!address) return fail(Limits.Http.unauthorized, 'login_required', 'Sign in with Tempo ID to connect an app.')
  const asked = await request(env, input, site)
  if (!asked.ok) return asked
  if (input['allow'] !== true)
    return {
      ok: true,
      value: {
        redirect: back(asked.value.redirect_uri, { error: 'access_denied', error_description: 'You did not allow it.', iss: site, state: asked.value.state }),
      },
    }
  const offered = new Set(asked.value.scopes.map((each) => each.scope))
  const chosen = typeof input['granted'] === 'string' ? parse(input['granted']).filter((scope) => offered.has(scope)) : [...offered]
  const code = `swk_${random(Limits.OAuth.secretBytes)}`
  const kept: Machine.Code = {
    address,
    challenge: asked.value.code_challenge,
    client_id: asked.value.client_id,
    redirect_uri: asked.value.redirect_uri,
    resource: asked.value.resource,
    scopes: chosen.includes('swarms:read') ? chosen : ['swarms:read', ...chosen],
  }
  await put(env, Machine.prefixes.code + (await digest(code)), { code: kept, kind: 'code' }, codeMs)
  return { ok: true, value: { redirect: back(asked.value.redirect_uri, { code, iss: site, state: asked.value.state }) } }
}

export type Tokens = { access_token: string; expires_in: number; refresh_token: string; scope: string; token_type: 'Bearer' }

async function issue(env: Cloudflare.Env, spent: string, family: string, grant: Grant): Promise<Tokens | undefined> {
  const access = `swa_${random(Limits.OAuth.secretBytes)}`
  const refresh = `swr_${random(Limits.OAuth.secretBytes)}`
  assert(access !== refresh, 'an access token and its refresh token differ', grant.client_id)
  const kept: Grant = { address: grant.address, client_id: grant.client_id, scopes: grant.scopes }
  const [accessKey, refreshKey] = await Promise.all([digest(access), digest(refresh)])
  const now = Date.now()
  const guarded = db(env).prepare(
    'insert into sessions (key, value, expires_at) select ?, ?, ? where exists (select 1 from sessions where key = ? and expires_at > ?)',
  )
  const statements = [
    guarded.bind(
      Machine.prefixes.access + accessKey,
      JSON.stringify(Machine.store({ family, grant: kept, kind: 'access' })),
      now + accessSeconds * 1000,
      spent,
      now,
    ),
    guarded.bind(Machine.prefixes.refresh + refreshKey, JSON.stringify(Machine.store({ family, grant: kept, kind: 'refresh' })), now + refreshMs, spent, now),
    db(env).prepare('delete from sessions where key = ?').bind(spent),
  ]
  const [minted, paired] = await db(env).batch(statements)
  assert(minted?.meta.changes === paired?.meta.changes, 'an access token and its refresh token are written together', family)
  if (!minted?.meta.changes) return undefined
  return { access_token: access, expires_in: accessSeconds, refresh_token: refresh, scope: grant.scopes.join(' '), token_type: 'Bearer' }
}

function refused(refusal: Machine.Refusal): Outcome<never> {
  switch (refusal) {
    case 'code_spent':
      return fail(Limits.Http.invalid, 'invalid_grant', 'This code expired or was already used.')
    case 'code_client':
      return fail(Limits.Http.invalid, 'invalid_grant', 'This code was issued to another app.')
    case 'code_redirect':
      return fail(Limits.Http.invalid, 'invalid_grant', 'The redirect URI differs from the one the code was issued for.')
    case 'code_verifier':
      return fail(Limits.Http.invalid, 'invalid_grant', 'The code_verifier does not match the code_challenge.')
    case 'refresh_spent':
      return fail(Limits.Http.invalid, 'invalid_grant', 'This refresh token expired, was revoked or was already used.')
    case 'refresh_client':
      return fail(Limits.Http.invalid, 'invalid_grant', 'This refresh token was issued to another app.')
    default:
      return never(refusal, 'OAuth refusal')
  }
}

async function rotate(env: Cloudflare.Env, spent: string, step: Machine.Step, lost: Machine.Refusal): Promise<Outcome<Tokens>> {
  if (!step.ok) {
    await db(env).prepare('delete from sessions where key = ?').bind(spent).run()
    return refused(step.refusal)
  }
  const tokens = await issue(env, spent, step.family, step.grant)
  return tokens ? { ok: true, value: tokens } : refused(lost)
}

function fresh() {
  return random(Limits.OAuth.familyBytes)
}

export async function token(env: Cloudflare.Env, input: Record<string, unknown>): Promise<Outcome<Tokens>> {
  const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : undefined)
  const grant = text('grant_type')
  const client = text('client_id')
  if (grant === 'authorization_code') {
    const code = text('code')
    const verifier = text('code_verifier')
    if (!code || !verifier) return fail(Limits.Http.invalid, 'invalid_request', 'Send code and code_verifier.')
    const spent = Machine.prefixes.code + (await digest(code))
    const found = await read(env, spent)
    const state: Machine.State = found?.kind === 'code' ? { at: 'issued', code: found.code } : { at: 'spent' }
    return rotate(
      env,
      spent,
      Machine.step(state, { client, fresh: fresh(), redirect: text('redirect_uri'), type: 'exchange', verified: await digest(verifier) }),
      'code_spent',
    )
  }
  if (grant === 'refresh_token') {
    const refresh = text('refresh_token')
    if (!refresh) return fail(Limits.Http.invalid, 'invalid_request', 'Send refresh_token.')
    const spent = Machine.prefixes.refresh + (await digest(refresh))
    const found = await read(env, spent)
    const state: Machine.State = found?.kind === 'refresh' ? { at: 'rotating', family: found.family, grant: found.grant } : { at: 'spent' }
    return rotate(
      env,
      spent,
      Machine.step(state, { client, fresh: fresh(), narrowed: text('scope') ? parse(text('scope')) : undefined, type: 'refresh' }),
      'refresh_spent',
    )
  }
  return fail(Limits.Http.invalid, 'unsupported_grant_type', 'Swarms answers authorization_code and refresh_token grants.')
}

export async function revoke(env: Cloudflare.Env, input: Record<string, unknown>) {
  const given = typeof input['token'] === 'string' ? input['token'] : undefined
  if (!given) return
  const hashed = await digest(given)
  const keys = [Machine.prefixes.access + hashed, Machine.prefixes.refresh + hashed]
  const found = (await Promise.all(keys.map((key) => read(env, key)))).find((one) => one?.kind === 'access' || one?.kind === 'refresh')
  const family = found?.kind === 'access' || found?.kind === 'refresh' ? found.family : null
  const drop = db(env).prepare('delete from sessions where key = ?')
  const kin = db(env).prepare("delete from sessions where key >= ? and key < ? and json_extract(value, '$.family') = ?")
  const kinds = ['access', 'refresh'] as const
  await db(env).batch([
    ...keys.map((key) => drop.bind(key)),
    ...(family === null ? [] : kinds.map((kind) => kin.bind(Machine.prefixes[kind], above(Machine.prefixes[kind]), family))),
  ])
}

function above(prefix: string) {
  return prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)
}

export async function caller(env: Cloudflare.Env, request: Request): Promise<Caller> {
  const given = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!given) return { bearer: 'none' }
  if (given.startsWith('swa_')) {
    const found = await read(env, Machine.prefixes.access + (await digest(given)))
    return found?.kind === 'access' ? { address: found.grant.address, bearer: 'oauth', scopes: new Set(found.grant.scopes) } : { bearer: 'invalid' }
  }
  const [held, keyed] = await Promise.all([Sessions.holder(env, given).catch(() => undefined), Operations.keyed(env, given)])
  if (keyed) return { address: held, bearer: 'operator' }
  if (held) return { address: held, bearer: 'session' }
  return { bearer: 'invalid' }
}

export async function form(request: Request): Promise<Record<string, unknown>> {
  if ((request.headers.get('content-type') ?? '').includes('application/json')) {
    const parsed: unknown = await request.json().catch(() => ({}))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  }
  return Object.fromEntries(new URLSearchParams(await request.text().catch(() => '')))
}

export function respond<value>(outcome: Outcome<value>, status: number = Limits.Http.ok) {
  const headers = { 'cache-control': 'no-store', pragma: 'no-cache' }
  return outcome.ok ? Response.json(outcome.value, { headers, status }) : Response.json(outcome.failure, { headers, status: outcome.status })
}
