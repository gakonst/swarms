import type * as M1 from '../run.ts'
import type * as M2 from '../../src/worker/OAuth.ts'
import { faulty, signedIn } from './faulty.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

const life = { dayMs: 86_400_000, verifierBytes: 48 }

const site = 'https://swarms.test'

const redirect = 'https://app.test/back'

async function oauth(seed: string): Promise<Outcome> {
  const random = rng('oauth', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)
  const { world } = await load<typeof M1>('test/run.ts')
  const OAuth = await load<typeof M2>('src/worker/OAuth.ts')
  applied()
  const draw = (size: number) =>
    Array.from({ length: size }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'[Math.floor(random.next() * 64)]).join('')
  const begin = async () => {
    const w = world(async () => undefined)
    const session = 'tok-' + draw(12)
    const address = '0x' + 'cd'.repeat(20)
    await signedIn(w.env, session, address, Date.now(), life.dayMs)
    const client = await OAuth.register(w.env, { client_name: 'DST', redirect_uris: [redirect] })
    if (!client.ok) throw new Error('register refused: ' + client.failure.error_description)
    const client_id = client.value.client_id
    const code = async () => {
      const verifier = draw(life.verifierBytes)
      const asked = {
        allow: true,
        client_id,
        code_challenge: await OAuth.digest(verifier),
        code_challenge_method: 'S256',
        redirect_uri: redirect,
        response_type: 'code',
      }
      const approved = await OAuth.approve(w.env, asked, session, site)
      if (!approved.ok) throw new Error('approve refused: ' + approved.failure.error_description)
      const given = new URL(approved.value.redirect).searchParams.get('code') ?? ''
      return { client_id, code: given, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect }
    }
    const refresh = (env: Cloudflare.Env, token: string) => OAuth.token(env, { client_id, grant_type: 'refresh_token', refresh_token: token })
    const live = async () =>
      Number(
        (
          await w.env.DB.prepare("select count(*) as n from sessions where key like 'oauth:refresh:%' and expires_at > ?")
            .bind(Date.now())
            .first<{ n: number }>()
        )?.n,
      )
    const who = (token: string | undefined) =>
      OAuth.caller(w.env, new Request(site + '/mcp', token === undefined ? {} : { headers: { authorization: 'Bearer ' + token } }))
    return { address, code, live, refresh, session, w, who }
  }
  const died = (work: Promise<unknown>) =>
    work.then(
      () => false,
      () => true,
    )
  const cases: [string, () => Promise<void>][] = [
    [
      'a token rotation lands whole or not at all',
      async () => {
        const { code, live, refresh, w } = await begin()
        const asked = await code()
        a.ok(
          await died(OAuth.token(faulty(w.env, { left: 1, match: 'insert into sessions (key, value, expires_at) select' }), asked)),
          'the exchange died midway',
        )
        const first = await OAuth.token(w.env, asked)
        a.ok(first.ok, 'a code exchange that died midway can be exchanged again')
        if (!first.ok) return
        a.equal(await live(), 1, 'live refresh tokens after the exchange')
        a.ok(await died(refresh(faulty(w.env, { left: 1, match: 'delete from sessions where key = ?' }), first.value.refresh_token)), 'the refresh died midway')
        a.equal(await live(), 1, 'live refresh tokens after a refresh that died midway')
        const second = await refresh(w.env, first.value.refresh_token)
        a.ok(second.ok, 'a refresh that died midway can refresh again')
        if (!second.ok) return
        a.equal(await live(), 1, 'live refresh tokens after a refresh')
        const raced = await Promise.all([refresh(w.env, second.value.refresh_token), refresh(w.env, second.value.refresh_token)])
        a.equal(raced.filter((one) => one.ok).length, 1, 'two refreshes of one token at once mint one pair')
        a.equal(await live(), 1, 'live refresh tokens after two refreshes at once')
      },
    ],
    [
      'revoking a token signs out its whole grant family',
      async () => {
        const { code, refresh, w, who } = await begin()
        const first = await OAuth.token(w.env, await code())
        if (!first.ok) return a.fail('the exchange was refused')
        const second = await refresh(w.env, first.value.refresh_token)
        if (!second.ok) return a.fail('the refresh was refused')
        a.equal((await who(second.value.access_token)).bearer, 'oauth')
        const other = await OAuth.token(w.env, await code())
        if (!other.ok) return a.fail('the second exchange was refused')
        await OAuth.revoke(w.env, { token: random.next() < 0.5 ? second.value.refresh_token : second.value.access_token })
        a.equal((await who(second.value.access_token)).bearer, 'invalid', 'the latest access token after a revoke')
        a.equal((await who(first.value.access_token)).bearer, 'invalid', 'an earlier access token of the family after a revoke')
        a.equal((await refresh(w.env, second.value.refresh_token)).ok, false, 'the refresh token after a revoke')
        a.equal((await who(other.value.access_token)).bearer, 'oauth', 'another grant stays signed in')
      },
    ],
    [
      'a stale bearer is refused, not read as anonymous',
      async () => {
        const { address, code, session, w, who } = await begin()
        const first = await OAuth.token(w.env, await code())
        if (!first.ok) return a.fail('the exchange was refused')
        a.equal((await who(undefined)).bearer, 'none', 'no bearer')
        a.equal((await who('stale-' + draw(8))).bearer, 'invalid', 'an unknown session bearer')
        a.equal((await who('swa_' + draw(8))).bearer, 'invalid', 'an unknown access token')
        const signed = await who(session)
        a.deepEqual([signed.bearer, OAuth.address(signed)], ['session', address], 'a signed-in session')
        const granted = await who(first.value.access_token)
        a.deepEqual(
          [granted.bearer, OAuth.address(granted), [...OAuth.scoped(granted)].sort()],
          ['oauth', address, ['swarms:read', 'swarms:write']],
          'an access token',
        )
      },
    ],
  ]
  for (const [name, work] of [...cases].sort(() => random.next() - 0.5)) {
    a.as(name)
    try {
      await work()
    } catch (error) {
      fail(name, String((error as Error)?.stack ?? error).slice(0, 400))
    }
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { oauth }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('oauth.split', 'src/worker/OAuth.ts', 'await db(env).batch(statements)', 'await Promise.all(statements.map((one) => one.run()))'),
    invariant: 'a token rotation lands whole or not at all',
    name: 'oauth.split',
    scenario: 'oauth',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant('oauth.family', 'src/worker/OAuth.ts', "json_extract(value, '$.family') = ?\"", "json_extract(value, '$.family') = ? and 0\""),
    invariant: 'revoking a token signs out its whole grant family',
    name: 'oauth.family',
    scenario: 'oauth',
    seeds: ['1', '2', '3'],
  },
  {
    flip: mutant(
      'oauth.stale',
      'src/worker/OAuth.ts',
      "bearer: 'session' }\n  return { bearer: 'invalid' }",
      "bearer: 'session' }\n  return { bearer: 'none' }",
    ),
    invariant: 'a stale bearer is refused, not read as anonymous',
    name: 'oauth.stale',
    scenario: 'oauth',
    seeds: ['1', '2', '3'],
  },
]
