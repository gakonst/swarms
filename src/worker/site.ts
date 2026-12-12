import { Hono } from 'hono'
import * as Artifacts from './Artifacts.ts'
import { within } from './Clock.ts'
import * as Code from './Code.ts'
import * as Edge from './Edge.ts'
import * as Feedback from './Feedback.ts'
import * as Filled from './Filled.ts'
import * as Lobby from './Lobby.ts'
import * as Operations from './Operations.ts'
import * as Og from './Og.ts'
import * as Page from './Page.ts'
import * as Problem from './Problem.ts'
import * as Replica from './Replica.ts'
import * as Rest from './Rest.ts'
import * as Site from '../shared/Site.ts'
import * as Sessions from './Sessions.ts'
import * as Store from './Store.ts'
import * as Telegram from './Telegram.ts'
import * as Timing from './Timing.ts'
import * as XFrames from './XFrames.ts'
import * as Limits from '../shared/Limits.ts'

const app = new Hono<{ Bindings: Cloudflare.Env }>()

const warms = /^(?:\/swarms)?\/(?:api|v1)\/swarms\/(?!live$)[^/]+$/

function waited(c: { executionCtx: { waitUntil(work: Promise<unknown>): void } }, work: Promise<unknown>) {
  try {
    c.executionCtx.waitUntil(work)
  } catch {}
}

app.use('*', (c, next) =>
  Timing.run(async () => {
    c.env = { ...c.env, DB: Timing.database(c.env.DB) }
    const warming = c.req.method === 'GET' && warms.test(new URL(c.req.url).pathname) ? Filled.warm(c.env) : undefined
    if (warming) waited(c, warming)
    await next()
    Timing.report('swarms-site', c.req.method + ' ' + Timing.label(new URL(c.req.url).pathname), c.res.status)
    const timing = Timing.header()
    if (!timing) return
    const inner = c.res.headers.get('server-timing')
    const headers = new Headers(c.res.headers)
    headers.set(
      'server-timing',
      inner
        ? timing +
            ', ' +
            inner
              .split(',')
              .map((part) => 'objects.' + part.trim())
              .join(', ')
        : timing,
    )
    const response = new Response(c.res.body, {
      headers,
      status: c.res.status,
      statusText: c.res.statusText,
      ...(c.res.webSocket ? { webSocket: c.res.webSocket } : {}),
    })
    c.res = undefined
    c.res = response
  }, c.req.header('traceparent')),
)

app.use('*', async (c, next) => {
  await next()
  const path = new URL(c.req.url).pathname
  if (c.req.method !== 'GET' || c.res.status !== Limits.Http.ok || !(path.startsWith('/api/') || path.startsWith('/v1/'))) return
  if (!(c.res.headers.get('content-type') ?? '').startsWith('application/json') || c.res.headers.has('etag')) return
  const body = await c.res.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', body))
  const etag = `W/"${Array.from(digest.subarray(0, Limits.WorkerSite.etagBytes), (byte) => byte.toString(Limits.Hex.radix).padStart(2, '0')).join('')}"`
  const headers = new Headers(c.res.headers)
  headers.set('etag', etag)
  if (!headers.has('cache-control')) headers.set('cache-control', 'no-cache')
  const match = (c.req.header('if-none-match') ?? '').split(',').some((tag) => tag.trim() === etag)
  c.res = undefined
  c.res = match ? new Response(null, { headers, status: Limits.Http.notModified }) : new Response(body, { headers, status: Limits.Http.ok })
})

app.use('*', async (c, next) => {
  const path = new URL(c.req.url).pathname
  const writing = Replica.writes(c.req.method, path)
  if (Replica.readable(c.req.method, path)) c.env = Replica.read(c.env, c.req.raw)
  else if (writing) c.env = Replica.write(c.env)
  await next()
  if (!writing || !c.res.ok) return
  const marked = Replica.mark(c.env, c.res)
  if (marked === c.res) return
  c.res = undefined
  c.res = marked
})

app.get('*', async (c, next) => {
  const url = new URL(c.req.url)
  const path = url.pathname
  const moved = Page.moved(url) ?? (await Page.renamed(c.env, c.req.raw))
  if (moved) return c.redirect(Site.at(moved, Site.prefix(url)), Limits.Http.moved)
  const accept = c.req.header('accept') ?? ''
  if (!Page.rendered(path) || (accept !== '' && !/text\/html|\*\/\*/.test(accept))) return next()
  return Page.page(c.req.raw, c.env)
})

app.get('/x', (c) => Edge.page(c.req.raw, '', Og.frame(c.env, undefined)))

app.get('/x/card.svg', (c) => XFrames.card(c.req.query('title') ?? 'Fund a swarm'))

app.get('/og/*', (c) => c.env.OBJECTS.fetch(Timing.traced(c.req.raw)))

app.get('/oembed', async (c) => {
  const embedded = await Og.embed(
    c.env,
    c.req.query('url') ?? '',
    Site.url(c.env, c.req.url),
    new URL(c.req.url).origin,
    c.req.query('maxwidth'),
    c.req.query('maxheight'),
  )
  const response = Problem.respond(embedded)
  response.headers.set('access-control-allow-origin', '*')
  if (embedded.ok) response.headers.set('cache-control', 'public, max-age=300')
  return response
})

app.get('/x/s/:id', (c) => Edge.page(c.req.raw, '', Og.frame(c.env, c.req.param('id'))))

app.get('/x/s/:id/n/:nid', (c) => Edge.page(c.req.raw, '', Og.frame(c.env, c.req.param('id'), c.req.param('nid'))))

app.get('/tg', (c) => {
  const url = new URL(c.req.url)
  return Edge.page(c.req.raw, '', Og.frame(c.env, Telegram.started(url), Telegram.node(url)))
})

app.get('/tg/s/:id', (c) => Edge.page(c.req.raw, '', Og.frame(c.env, c.req.param('id'))))

app.get('/tg/s/:id/n/:nid', (c) => Edge.page(c.req.raw, '', Og.frame(c.env, c.req.param('id'), c.req.param('nid'))))

app.post('/telegram', (c) => Telegram.hook(c.env, c.req.raw))

app.get('/a/:id/:slug', (c) => {
  const url = new URL(c.req.url)
  return c.redirect(Site.at(`${url.pathname}/`, Site.prefix(url)), Limits.Http.moved)
})

app.on(['GET', 'HEAD'], '/a/:id/:slug/*', (c) => {
  const [, , id = '', slug = '', ...rest] = new URL(c.req.url).pathname.split('/')
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return new Response('No such swarm.', { status: Limits.Http.missing })
  let path: string
  try {
    path = rest.map(decodeURIComponent).join('/')
  } catch {
    return new Response('No such artifact file.', { status: Limits.Http.missing })
  }
  return Artifacts.serve(c.env, c.req.raw, id, slug, path)
})

app.all(Feedback.path, async (c) => (await Feedback.feedback(c.env)).fetch(c.req.raw))

app.all(`${Feedback.path}/*`, async (c) => (await Feedback.feedback(c.env)).fetch(c.req.raw))

app.get('/api/config', async (c) => c.json(await Operations.config(c.env)))

app.get('/api/me', async (c) => Problem.respond(await Operations.account(c.env, await Sessions.who(c.env, c.req.raw))))

app.post('/api/me', async (c) => Problem.respond(await Operations.rename(c.env, await Rest.body(c.req.raw), await Sessions.who(c.env, c.req.raw))))

app.get('/api/me/ai', async (c) => Problem.respond(await Operations.ownAi(c.env, await Sessions.who(c.env, c.req.raw))))

app.post('/api/me/ai/keys/:provider', async (c) =>
  Problem.respond(await Operations.ownKey(c.env, { ...(await Rest.body(c.req.raw)), provider: c.req.param('provider') }, await Sessions.who(c.env, c.req.raw))),
)

app.delete('/api/me/ai/keys/:provider', async (c) =>
  Problem.respond(await Operations.ownDrop(c.env, { provider: c.req.param('provider') }, await Sessions.who(c.env, c.req.raw))),
)

app.post('/api/me/ai/:plan', async (c) =>
  Problem.respond(await Operations.ownSignIn(c.env, { plan: c.req.param('plan') }, await Sessions.who(c.env, c.req.raw))),
)

app.post('/api/me/ai/:plan/complete', async (c) =>
  Problem.respond(await Operations.ownSignedIn(c.env, { ...(await Rest.body(c.req.raw)), plan: c.req.param('plan') }, await Sessions.who(c.env, c.req.raw))),
)

app.delete('/api/me/ai/:plan', async (c) =>
  Problem.respond(await Operations.ownSignOut(c.env, { plan: c.req.param('plan') }, await Sessions.who(c.env, c.req.raw))),
)

app.post('/api/swarms/:id/ai', async (c) =>
  Problem.respond(await Operations.hostAi(c.env, { ...(await Rest.body(c.req.raw)), swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw))),
)

app.get('/api/swarms', async (c) => {
  const listed = await Operations.list(c.env, {})
  return Problem.respond(listed.ok ? Problem.ok(Operations.listed(listed.value)) : listed)
})

app.get('/api/swarms/live', (c) => Lobby.enter(c.env, c.req.raw))

app.get('/api/general/chat', async (c) => Problem.respond(await Operations.general(c.env, c.req.query())))

app.post('/api/general/chat', async (c) =>
  Problem.respond(await Operations.shout(c.env, await Rest.body(c.req.raw), await Sessions.who(c.env, c.req.raw)), Limits.Http.created),
)

app.post('/api/ideas', async (c) =>
  Problem.respond(await Operations.ideas(c.env, await Rest.body(c.req.raw), await Sessions.who(c.env, c.req.raw), c.req.header('cf-connecting-ip'))),
)

app.get('/api/general/chat/live', (c) => Lobby.listen(c.env, c.req.raw))

app.get('/v1/general/chat/live', (c) => Lobby.listen(c.env, c.req.raw))

app.get('/v1/swarms/live', (c) => Lobby.enter(c.env, c.req.raw))

app.post('/api/swarms', async (c) =>
  Problem.respond(await Operations.create(c.env, await Rest.body(c.req.raw), await Sessions.who(c.env, c.req.raw)), Limits.Http.created),
)

app.get('/api/swarms/:id', async (c) => {
  const id = c.req.param('id')
  const anonymous = Edge.anonymous(c.req.raw)
  const salt = `${Edge.minute()}|${Store.revision(id)}`
  const first = anonymous && Edge.asked(c.req.raw, 'sd') ? await within(Operations.stamp(c.env, id), Limits.Operations.viewPatienceMs) : undefined
  const early = first?.quiet && Edge.tag('sd', c.req.raw, first.version, salt)
  if (early && Edge.matches(c.req.raw, early)) return Edge.unchanged(early)
  const shown = await Operations.stamped(c.env, { swarm: id }, c.req.query('feed') !== '0', anonymous)
  if (!shown.ok) return Problem.json(shown)
  return Edge.tagged(c.json(shown.value.detail), anonymous && shown.value.stamp.quiet ? Edge.tag('sd', c.req.raw, shown.value.stamp.version, salt) : undefined)
})

app.patch('/api/swarms/:id', async (c) =>
  Problem.respond(await Operations.edit(c.env, { ...(await Rest.body(c.req.raw)), swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw))),
)

app.put('/api/swarms/:id/picture', async (c) =>
  Problem.respond(
    await Operations.paint(c.env, { data: new Uint8Array(await c.req.raw.arrayBuffer()), swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw)),
  ),
)

app.delete('/api/swarms/:id/picture', async (c) =>
  Problem.respond(await Operations.edit(c.env, { picture: null, swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw))),
)

app.get('/api/names/:name', async (c) => Problem.respond(await Operations.named(c.env, { name: c.req.param('name') })))

app.get('/api/swarms/:id/git/:read', async (c) => {
  const read = c.req.param('read')
  if (!Code.readable(read)) return Problem.json({ code: 'not_found', detail: 'No such route.', status: Limits.Http.missing })
  return Code.proxy(c.env, c.executionCtx, c.req.raw, c.req.param('id'), read)
})
app.get('/api/swarms/:id/code', async (c) => Problem.respond(await Operations.code(c.env, { swarm: c.req.param('id') })))
app.get('/api/swarms/:id/feed', async (c) => {
  const paged = await Operations.paged(c.env, { ...c.req.query(), swarm: c.req.param('id') })
  if (!paged.ok) return Problem.json(paged)
  const tag = Edge.tag('sf', c.req.raw, String(paged.value.last))
  return Edge.matches(c.req.raw, tag) ? Edge.unchanged(tag) : Edge.tagged(c.json(paged.value.page), tag)
})

app.get('/api/swarms/:id/traces', async (c) => {
  const found = await Operations.traces(c.env, { ...c.req.query(), swarm: c.req.param('id') })
  if (!found.ok) return Problem.json(found)
  const tag = Edge.tag('st', c.req.raw, String(found.value.last))
  return Edge.matches(c.req.raw, tag) ? Edge.unchanged(tag) : Edge.tagged(c.json(found.value), tag)
})

app.get('/api/swarms/:id/live', async (c) => Rest.stream(await Operations.live(c.env, { swarm: c.req.param('id') }, c.req.raw.signal, c.req.query('after'))))

app.post('/api/swarms/:id/contributions', async (c) =>
  Rest.contributed(await Operations.contribute(c.env, { ...(await Rest.body(c.req.raw)), swarm: c.req.param('id') })),
)

app.get('/api/swarms/:id/progress', async (c) => Problem.respond(await Operations.progress(c.env, { ...c.req.query(), swarm: c.req.param('id') })))

app.get('/api/swarms/:id/artifacts', async (c) => Problem.respond(await Operations.artifacts(c.env, { swarm: c.req.param('id') }, Site.url(c.env, c.req.url))))

app.get('/api/swarms/:id/chat', async (c) => {
  const id = c.req.param('id')
  const anonymous = Edge.anonymous(c.req.raw)
  const initial = anonymous && c.req.query('before') === undefined && (c.req.query('after') ?? '0') === '0'
  const salt = `${Edge.minute()}|${Store.revision(id)}`
  const first = initial && Edge.asked(c.req.raw, 'sc') ? await within(Operations.stamp(c.env, id), Limits.Operations.viewPatienceMs) : undefined
  const early = first?.quiet && Edge.tag('sc', c.req.raw, first.version, salt)
  if (early && Edge.matches(c.req.raw, early)) return Edge.unchanged(early)
  const heard = await Operations.listened(c.env, { ...c.req.query(), swarm: id }, await Sessions.who(c.env, c.req.raw), anonymous)
  if (!heard.ok) return Problem.json(heard)
  return Edge.tagged(c.json(heard.value.room), initial && heard.value.stamp.quiet ? Edge.tag('sc', c.req.raw, heard.value.stamp.version, salt) : undefined)
})

app.post('/api/swarms/:id/chat', async (c) =>
  Problem.respond(
    await Operations.say(c.env, { ...(await Rest.body(c.req.raw)), swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw)),
    Limits.Http.created,
  ),
)

app.get('/api/swarms/:id/chat/:message{[0-9]+}', async (c) =>
  Problem.respond(
    await Operations.replies(c.env, { ...c.req.query(), message: c.req.param('message'), swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw)),
  ),
)

app.post('/api/swarms/:id/chat/:message{[0-9]+}/reactions', async (c) =>
  Problem.respond(
    await Operations.react(
      c.env,
      { ...(await Rest.body(c.req.raw)), message: c.req.param('message'), swarm: c.req.param('id') },
      await Sessions.who(c.env, c.req.raw),
    ),
  ),
)

app.post('/api/swarms/:id/btw', async (c) =>
  Problem.respond(await Operations.btw(c.env, { ...(await Rest.body(c.req.raw)), swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw))),
)

app.get('/api/swarms/:id/branches', async (c) => Problem.respond(await Operations.branches(c.env, { swarm: c.req.param('id') })))

app.post('/api/swarms/:id/branches/:branch/fund', async (c) =>
  Problem.respond(
    await Operations.fund(
      c.env,
      { ...(await Rest.body(c.req.raw)), branch: c.req.param('branch'), swarm: c.req.param('id') },
      await Sessions.who(c.env, c.req.raw),
    ),
  ),
)

app.post('/api/swarms/:id/branches/:branch/move', async (c) =>
  Problem.respond(
    await Operations.move(
      c.env,
      { ...(await Rest.body(c.req.raw)), branch: c.req.param('branch'), swarm: c.req.param('id') },
      await Sessions.who(c.env, c.req.raw),
    ),
  ),
)

app.post('/api/swarms/:id/branches/:branch/stop', async (c) =>
  Problem.respond(await Operations.stop(c.env, { branch: c.req.param('branch'), swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw))),
)

app.get('/api/swarms/:id/chat/live', async (c) => Rest.socket(await Operations.chatter(c.env, { swarm: c.req.param('id') }, c.req.raw)))

app.get('/v1/swarms/:id/chat/live', async (c) => Rest.socket(await Operations.chatter(c.env, { swarm: c.req.param('id') }, c.req.raw)))

app.get('/api/swarms/:id/hands', async (c) => Problem.respond(await Operations.hands(c.env, { swarm: c.req.param('id') })))

app.post('/api/swarms/:id/hands', async (c) =>
  Problem.respond(
    await Operations.hand(
      c.env,
      { ...(await Rest.body(c.req.raw)), swarm: c.req.param('id') },
      await Sessions.who(c.env, c.req.raw),
      await Operations.keyed(c.env, c.req.header('authorization')?.replace(/^Bearer\s+/i, '')),
    ),
    Limits.Http.created,
  ),
)

app.delete('/api/swarms/:id/hands/:hand', async (c) =>
  Problem.respond(
    await Operations.unhand(
      c.env,
      { hand: c.req.param('hand'), swarm: c.req.param('id') },
      await Sessions.who(c.env, c.req.raw),
      await Operations.keyed(c.env, c.req.header('authorization')?.replace(/^Bearer\s+/i, '')),
    ),
  ),
)

app.get('/api/swarms/:id/tree', async (c) => Problem.respond(await Operations.tree(c.env, { ...c.req.query(), swarm: c.req.param('id') })))
app.get('/api/swarms/:id/nodes/:nid', async (c) => Problem.respond(await Operations.node(c.env, { node: c.req.param('nid'), swarm: c.req.param('id') })))
app.get('/api/swarms/:id/nodes/:nid/updates', async (c) =>
  Problem.respond(await Operations.nodeUpdates(c.env, { ...c.req.query(), node: c.req.param('nid'), swarm: c.req.param('id') })),
)
app.get('/api/swarms/:id/proofs', async (c) => Problem.respond(await Operations.proofs(c.env, { swarm: c.req.param('id') })))
app.post('/api/swarms/:id/nodes', async (c) =>
  Problem.respond(
    await Operations.propose(
      c.env,
      { ...(await Rest.body(c.req.raw)), swarm: c.req.param('id') },
      Site.url(c.env, c.req.url),
      await Sessions.who(c.env, c.req.raw),
    ),
    Limits.Http.created,
  ),
)
app.post('/api/swarms/:id/ideas', async (c) =>
  Problem.respond(
    await Operations.suggest(c.env, { ...(await Rest.body(c.req.raw)), swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw)),
    Limits.Http.created,
  ),
)
app.post('/api/swarms/:id/transfer', async (c) =>
  Problem.respond(await Operations.transfer(c.env, { ...(await Rest.body(c.req.raw)), swarm: c.req.param('id') }, Site.url(c.env, c.req.url))),
)
app.post('/api/swarms/:id/nodes/:nid/steer', async (c) =>
  Problem.respond(
    await Operations.nodeSteer(
      c.env,
      { ...(await Rest.body(c.req.raw)), node: c.req.param('nid'), swarm: c.req.param('id') },
      await Sessions.who(c.env, c.req.raw),
    ),
  ),
)
app.post('/api/swarms/:id/nodes/:nid/move', async (c) =>
  Problem.respond(
    await Operations.nodeMove(
      c.env,
      { ...(await Rest.body(c.req.raw)), node: c.req.param('nid'), swarm: c.req.param('id') },
      await Sessions.who(c.env, c.req.raw),
    ),
  ),
)
app.post('/api/swarms/:id/nodes/:nid/end', async (c) =>
  Problem.respond(
    await Operations.nodeEnd(
      c.env,
      { ...(await Rest.body(c.req.raw)), node: c.req.param('nid'), swarm: c.req.param('id') },
      await Sessions.who(c.env, c.req.raw),
    ),
  ),
)
app.post('/api/swarms/:id/nodes/:nid/review', async (c) =>
  Problem.respond(await Operations.review(c.env, { node: c.req.param('nid'), swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw))),
)
app.post('/api/swarms/:id/triage', async (c) =>
  Problem.respond(await Operations.triage(c.env, { ...(await Rest.body(c.req.raw)), swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw))),
)
app.post('/api/swarms/:id/archive', async (c) =>
  Problem.respond(await Operations.archive(c.env, { swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw))),
)
app.get('/api/riders/:who', async (c) => Problem.respond(await Operations.rider(c.env, { who: c.req.param('who') })))
app.get('/api/me/swarms/:id', async (c) =>
  Problem.respond(await Operations.standing(c.env, { swarm: c.req.param('id') }, await Sessions.who(c.env, c.req.raw))),
)

app.all('/api/*', () => Problem.json({ code: 'not_found', detail: 'No such route.', status: Limits.Http.missing }))

app.route('/', Rest.app)

app.get('*', async (c) => {
  const asset = await c.env.ASSETS.fetch(c.req.raw).catch(() => undefined)
  if (asset && asset.status !== Limits.Http.missing) return asset
  const accept = c.req.header('accept') ?? ''
  if (accept !== '' && !/text\/html|\*\/\*/.test(accept)) return c.notFound()
  return Page.lost(c.req.raw, c.env)
})

const sockets = /^\/(?:api|v1)\/(?:(swarms|general\/chat)\/live|swarms\/([^/]+)\/chat\/live)$/

function upgraded(request: Request, env: Cloudflare.Env, path: string): Response | Promise<Response> | undefined {
  if (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return undefined
  const [, lobby, room] = sockets.exec(path) ?? []
  if (lobby === 'swarms') return Lobby.enter(env, request)
  if (lobby) return Lobby.listen(env, request)
  if (!room) return undefined
  let swarm: string
  try {
    swarm = decodeURIComponent(room)
  } catch {
    return undefined
  }
  return Operations.chatter(Replica.read(env, request), { swarm }, request).then(Rest.socket)
}

function paged(path: string) {
  return Page.rendered(path) || Page.moved(new URL(path, 'https://swarms')) !== undefined || /^\/(x|tg)(\/|$)/.test(path)
}

export default {
  async fetch(request: Request, env: Cloudflare.Env, context: ExecutionContext) {
    const url = new URL(request.url)
    const www = Site.www(url)
    if (www) return new Response(null, { headers: { location: www }, status: Limits.Http.moved })
    const { path, stray } = Site.place(url)
    const socket = upgraded(request, env, path)
    if (socket) return socket
    const accept = request.headers.get('accept') ?? ''
    const page = (request.method === 'GET' || request.method === 'HEAD') && paged(path) && (accept === '' || /text\/html|\*\/\*/.test(accept))
    const site = Site.url(env, url)
    if (page && new URL(site).origin !== url.origin && !request.headers.has('cf-worker'))
      return new Response(null, { headers: { location: site + path + url.search }, status: Limits.Http.moved })
    if (page && stray) return new Response(null, { headers: { location: Site.prefix(url) + path + url.search }, status: Limits.Http.moved })
    if (path === url.pathname) return app.fetch(request, env, context)
    url.pathname = path
    return app.fetch(new Request(url, request), env, context)
  },
} satisfies ExportedHandler<Cloudflare.Env>
