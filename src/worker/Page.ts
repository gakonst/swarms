import { AsyncLocalStorage } from 'node:async_hooks'
import { waitUntil } from 'cloudflare:workers'
import { assert } from '../shared/Assert.ts'
import type { Boot, Face } from '../shared/Boot.ts'
import * as Nickname from '../shared/Nickname.ts'
import * as Hello from '../shared/Hello.ts'
import * as Rail from '../shared/Rail.ts'
import * as Site from '../shared/Site.ts'
import * as Surface from '../shared/Surface.ts'
import * as Artifacts from './Artifacts.ts'
import { within } from './Clock.ts'
import * as Edge from './Edge.ts'
import * as Og from './Og.ts'
import * as Operations from './Operations.ts'
import * as Share from './Share.ts'
import * as Store from './Store.ts'
import * as Limits from '../shared/Limits.ts'

const store = new AsyncLocalStorage<Boot>()

globalThis.__swarmsServer = { boot: () => store.getStore() }

const firstChat = Limits.Page.firstChat

const listed = new Set(['/', '/ideas', '/new', '/about', '/docs', '/faq', '/board', '/oauth/authorize'])

const ridered = /^\/(u\/[^/]+|me|me\/ai|cli\/login)\/?$/

export function rendered(path: string) {
  return listed.has(path) || !!Nickname.direct(path) || ridered.test(path) || Nickname.parse(path) !== undefined
}

export function moved(url: URL) {
  if (url.pathname === '/join' || url.pathname === '/join/') return `/ideas${url.search}`
  return undefined
}

type Lookup = { at: 'found'; called: Store.Called } | { at: 'unclaimed' } | { at: 'late' }

function settle(found: Store.Called | null | undefined): Lookup {
  if (found === undefined) return { at: 'late' }
  return found === null ? { at: 'unclaimed' } : { at: 'found', called: found }
}

const looked = new WeakMap<Request, Promise<Lookup>>()

function lookup(env: Cloudflare.Env, request: Request, name: string) {
  const held = looked.get(request)
  if (held) return held
  const found = within(Store.calledRecently(env, name), Limits.Page.quickMs).then(settle)
  looked.set(request, found)
  return found
}

export async function renamed(env: Cloudflare.Env, request: Request) {
  const url = new URL(request.url)
  const path = url.pathname
  if ((path === '/new' || path === '/new/') && !url.searchParams.has('fixture') && !url.searchParams.has('scene')) {
    const asked = url.searchParams.get('q')
    const name = asked === null ? '' : Nickname.slug(asked)
    if (!Nickname.usable(name)) return undefined
    const search = new URLSearchParams(url.search)
    search.delete('q')
    const rest = search.toString()
    return `/${name}${rest ? `?${rest}` : ''}`
  }
  const direct = Nickname.direct(path)
  if (direct) {
    const name = await within(Store.nicknamedRecently(env, direct.id), Limits.Page.quickMs)
    return name ? `/${name}${direct.tail}${url.search}` : undefined
  }
  const named = Nickname.parse(path)
  if (!named) return undefined
  const found = await lookup(env, request, named.name)
  if (found.at !== 'found' || found.called.current === named.name) return undefined
  return `${Nickname.path({ id: found.called.swarm, nickname: found.called.current })}${named.tail}${url.search}`
}

let template: string | undefined

async function shell(env: Cloudflare.Env, origin: string) {
  if (template !== undefined) return template
  const response = await env.ASSETS.fetch(new Request(`${origin}/index.html`))
  if (!response.ok) throw new Error(`index.html answered ${response.status}`)
  const html = await response.text()
  if (!import.meta.env?.DEV) template = html
  return html
}

function escape(value: string) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function json(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function face(cookie: string | null): Face | undefined {
  const raw = /(?:^|;\s*)swarms_face=([^;]+)/.exec(cookie ?? '')?.[1]
  if (!raw) return undefined
  try {
    const value = JSON.parse(decodeURIComponent(raw)) as Face
    if (!/^0x[0-9a-fA-F]{40}$/.test(value.address)) return undefined
    const handle = value.account?.handle
    return {
      address: value.address,
      ...(value.account && typeof handle === 'string' && handle.length <= Limits.Page.handleMost
        ? {
            account: {
              address: value.address,
              handle,
              name: typeof value.account.name === 'string' ? value.account.name.slice(0, Limits.Page.nameChars) : null,
            },
          }
        : {}),
      ...(typeof value.balance === 'string' && /^\d{1,30}$/.test(value.balance) ? { balance: value.balance } : {}),
      ...(typeof value.email === 'string' && value.email.length <= Limits.Page.emailMost && value.email.includes('@') ? { email: value.email } : {}),
    }
  } catch {
    return undefined
  }
}

function zone(cookie: string | null) {
  const raw = /(?:^|;\s*)swarms_tz=([^;]+)/.exec(cookie ?? '')?.[1]
  if (!raw) return undefined
  try {
    const value = decodeURIComponent(raw)
    new Intl.DateTimeFormat('en-GB', { timeZone: value })
    return value
  } catch {
    return undefined
  }
}

type Head = Share.Share

type Detailing = Promise<Awaited<ReturnType<typeof Operations.detail>> | undefined>

type Rooming = Promise<Awaited<ReturnType<typeof Operations.room>> | undefined>

type Calling = Promise<Lookup> | undefined

async function gather(env: Cloudflare.Env, url: URL, calling: Calling): Promise<{ data: Record<string, unknown>; head: Head; status: number; whole: boolean }> {
  const path = url.pathname.replace(/\/$/, '') || '/'
  const site = Site.url(env, url)
  const lost = Share.share(site, Share.listing('home', []), { title: 'Not found · Swarms' })
  const data: Record<string, unknown> = {}
  if (path === '/' || path === '/ideas' || path === '/new') {
    const [list, hall] = await Promise.all([
      within(Operations.list(env, {}), Limits.Page.quickMs),
      path === '/' ? within(Operations.general(env, { limit: firstChat }), Limits.Page.quickMs) : undefined,
    ])
    if (list?.ok) data['swarms'] = Operations.listed(list.value)
    if (hall?.ok) data['general'] = hall.value
    const problem = path === '/new' ? Share.problem(url.searchParams.get('q')) : undefined
    const subject = problem
      ? Share.idea(problem)
      : Share.listing(path === '/ideas' ? 'ideas' : path === '/new' ? 'new' : 'home', list?.ok ? list.value.swarms : [])
    return { data, head: Share.share(site, subject), status: Limits.Http.ok, whole: !!list?.ok && (path !== '/' || !!hall?.ok) }
  }
  if (path === '/about' || path === '/docs')
    return { data, head: Share.share(site, Share.plain(path === '/about' ? 'about' : 'docs')), status: Limits.Http.ok, whole: true }
  if (path === '/faq')
    return {
      data,
      head: Share.share(site, Share.plain('about'), { description: Share.faq, path: '/faq', title: 'Questions · Swarms' }),
      status: Limits.Http.ok,
      whole: true,
    }
  if (!rendered(path)) return { data, head: lost, status: Limits.Http.missing, whole: false }
  if (path === '/me')
    return { data, head: Share.share(site, Share.listing('home', []), { path, title: 'Your profile · Swarms' }), status: Limits.Http.ok, whole: true }
  if (path === '/cli/login')
    return { data, head: Share.share(site, Share.listing('home', []), { path, title: 'Sign in to the CLI · Swarms' }), status: Limits.Http.ok, whole: true }
  if (path === '/me/ai')
    return { data, head: Share.share(site, Share.listing('home', []), { path, title: 'Your own AI · Swarms' }), status: Limits.Http.ok, whole: true }
  const profiled = /^\/u\/([^/]+)$/.exec(path)?.[1]
  if (profiled) {
    const who = decodeURIComponent(profiled).trim().replace(/^@/, '').toLowerCase()
    const read = await within(Operations.rider(env, { who }), Limits.Page.slowMs)
    if (read?.ok) data[`rider:${who}`] = read.value
    else if (read) data[`!rider:${who}`] = read.detail
    const handle = read?.ok ? (read.value.rider.name ? `@${read.value.rider.name}` : read.value.rider.handle) : `@${who}`
    return {
      data,
      head: Share.share(site, Share.listing('home', []), {
        description: read?.ok
          ? `Rode ${read.value.swarms.length} swarm${read.value.swarms.length === 1 ? '' : 's'} with $${Number(read.value.ridden).toFixed(2)}.`
          : 'A rider on Swarms.',
        path,
        title: `${handle} · Swarms`,
      }),
      status: read && !read.ok && read.status === Limits.Http.missing ? Limits.Http.missing : Limits.Http.ok,
      whole: false,
    }
  }
  const named = Nickname.parse(path)
  assert(!named || calling, 'a nickname page looks its name up')
  const looked = calling && (await calling)
  if (looked?.at === 'late') return { data, head: Share.share(site, Share.listing('home', [])), status: Limits.Http.unavailable, whole: false }
  if (named && looked?.at === 'unclaimed')
    return named.tail ? { data, head: lost, status: Limits.Http.missing, whole: false } : unclaimed(env, site, named.name)
  const found = looked?.at === 'found' ? looked.called : undefined
  const direct = Nickname.direct(path)
  const tail = named?.tail ?? direct?.tail
  const picked = /^\/[nt]\/([0-9a-z]+)$/.exec(tail ?? '')?.[1]
  const id = found?.swarm ?? direct?.id
  if (!id) return { data, head: lost, status: Limits.Http.missing, whole: false }
  if (named && found) data[`name:${named.name}`] = { name: named.name, nickname: found.current, swarm: id }
  const listing = within(Operations.list(env, {}), Limits.Page.quickMs).then((list) => {
    if (list?.ok) data['swarms'] = Operations.listed(list.value)
  })
  const onTraces = tail === '/traces'
  const onResults = tail === '/results'
  const onCode = tail === '/code'
  const onAbout = tail === '/about'
  const onRiders = tail === '/riders'
  const needsRoom = !onTraces && !onResults && !onCode && !onAbout
  const needsBranches = !onCode && !onAbout && !onRiders
  const needsUpdates = onResults || !!tail?.startsWith('/t/')
  const detailing = within(Operations.detail(env, { swarm: id }, false), Limits.Page.slowMs)
  const rooming = needsRoom ? within(Operations.room(env, { swarm: id }), Limits.Page.slowMs) : undefined
  const row = await within(Store.find(env, id), Limits.Page.quickMs)
  if (row?.form === 'tree' && !row.archived_at) {
    const drawn = await grove(
      env,
      site,
      url,
      id,
      picked ?? 'root',
      lost,
      data,
      detailing,
      rooming ?? within(Operations.room(env, { swarm: id }), Limits.Page.slowMs),
    )
    await listing
    return drawn
  }
  const shelved = onResults ? within(Operations.artifacts(env, { swarm: id }, site), Limits.Page.slowMs) : undefined
  const laid = shelved?.then((read) => {
    const found = read?.ok ? read.value.artifacts.find(Surface.is) : undefined
    return found
      ? within(
          Artifacts.read(env, id, found.slug, found.entry).catch(() => undefined),
          Limits.Page.quickMs,
        )
      : undefined
  })
  const branchRead = needsBranches ? within(Operations.branches(env, { swarm: id }), Limits.Page.slowMs) : undefined
  const tracedRead = onTraces
    ? branchRead?.then((branched) => {
        const active = (branched?.ok ? branched.value.branches : [])
          .filter((branch) => branch.parent === null && (branch.state === 'pending' || branch.state === 'running'))
          .map((branch) => branch.who)
        return within(Operations.traces(env, { limit: Limits.WebTraces.first, swarm: id, whos: ['agent', ...active] }), Limits.Page.quickMs)
      })
    : undefined
  const [detail, room, updates, shelf, branched, progressed, snapshot, surface, traced] = await Promise.all([
    detailing,
    rooming,
    needsUpdates ? within(Operations.updates(env, { limit: Limits.Page.firstUpdates, swarm: id }), Limits.Page.slowMs) : undefined,
    shelved,
    branchRead,
    onResults ? within(Operations.progress(env, { swarm: id }), Limits.Page.slowMs) : undefined,
    onCode ? within(Operations.code(env, { swarm: id }), Limits.Page.slowMs) : undefined,
    laid,
    tracedRead,
  ])
  await listing
  if (!detail) return { data, head: Share.share(site, Share.listing('home', [])), status: Limits.Http.ok, whole: false }
  if (!detail.ok) {
    data[`!${id}`] = detail.detail
    return { data, head: lost, status: detail.status === Limits.Http.missing ? Limits.Http.missing : Limits.Http.ok, whole: false }
  }
  data[id] = { ...detail.value, feed: [], updates: [] }
  if (room?.ok) data[`room:${id}`] = { ...room.value, messages: room.value.messages.slice(-firstChat) }
  if (updates?.ok) data[`updates:${id}`] = { updates: updates.value.updates }
  if (shelf?.ok) data[`artifacts:${id}`] = shelf.value
  if (typeof surface === 'string') data[`surface:${id}`] = surface
  if (branched?.ok) data[`branches:${id}`] = branched.value
  if (progressed?.ok) data[`progress:${id}`] = progressed.value
  if (snapshot?.ok && snapshot.value.snapshot) data[`code:${id}`] = snapshot.value.snapshot
  if (traced?.ok) data[`traces:${id}`] = traced.value
  return {
    data,
    head: Share.share(site, Share.swarm(detail.value)),
    status: Limits.Http.ok,
    whole:
      (!needsRoom || !!room?.ok) &&
      (!needsBranches || !!branched?.ok) &&
      (!needsUpdates || !!updates?.ok) &&
      (!onTraces || !!traced?.ok) &&
      (!onResults || (!!shelf?.ok && !!progressed?.ok && (!shelf.value.artifacts.some(Surface.is) || typeof surface === 'string'))) &&
      (!onCode || !!snapshot?.ok),
  }
}

async function unclaimed(
  env: Cloudflare.Env,
  site: string,
  name: string,
): Promise<{ data: Record<string, unknown>; head: Head; status: number; whole: boolean }> {
  const data: Record<string, unknown> = { [`name:${name}`]: null }
  const list = await within(Operations.list(env, {}), Limits.Page.quickMs)
  if (list?.ok) data['swarms'] = Operations.listed(list.value)
  const problem = Share.problem(name)
  const subject = problem ? Share.idea(problem) : Share.listing('new', list?.ok ? list.value.swarms : [])
  return {
    data,
    head: Share.share(site, subject, { path: `/${name}`, ...(problem ? {} : { title: 'Not found · Swarms' }) }),
    status: Limits.Http.ok,
    whole: false,
  }
}

async function grove(
  env: Cloudflare.Env,
  site: string,
  url: URL,
  id: string,
  nid: string,
  lost: Head,
  data: Record<string, unknown>,
  detailing: Detailing,
  rooming: Rooming,
): Promise<{ data: Record<string, unknown>; head: Head; status: number; whole: boolean }> {
  const [detail, tree, node, burn, proofs, room, headed] = await Promise.all([
    detailing,
    within(Operations.tree(env, { depth: 2, swarm: id }), Limits.Page.slowMs),
    within(Operations.node(env, { node: nid, swarm: id }), Limits.Page.slowMs),
    within(Operations.burn(env, { every: 'hour', swarm: id }), Limits.Page.slowMs),
    within(Operations.proofs(env, { swarm: id }), Limits.Page.slowMs),
    rooming,
    within(
      Og.head(env, site, url).catch(() => undefined),
      Limits.Page.slowMs,
    ),
  ])
  if (!detail) return { data, head: Share.share(site, Share.listing('home', [])), status: Limits.Http.ok, whole: false }
  if (!detail.ok) {
    data['!' + id] = detail.detail
    return { data, head: lost, status: detail.status === Limits.Http.missing ? Limits.Http.missing : Limits.Http.ok, whole: false }
  }
  data[id] = { ...detail.value, feed: [], updates: [] }
  if (tree?.ok) data['tree:' + id] = tree.value
  else if (tree) data['!tree:' + id] = tree.detail
  if (node?.ok) data['node:' + id + ':' + nid] = node.value
  if (burn?.ok) data['burn:' + id] = burn.value
  if (proofs?.ok) data['proofs:' + id] = proofs.value
  if (room?.ok) data['room:' + id] = { ...room.value, messages: room.value.messages.slice(-firstChat) }
  return {
    data,
    head: headed ?? Share.share(site, Share.swarm(detail.value)),
    status: node && !node.ok && node.status === Limits.Http.missing ? Limits.Http.missing : Limits.Http.ok,
    whole: !!tree?.ok && !!node?.ok && !!burn?.ok && !!proofs?.ok && !!room?.ok,
  }
}

export async function lost(request: Request, env: Cloudflare.Env) {
  return (await draw(request, env)).response
}

export async function page(request: Request, env: Cloudflare.Env) {
  const url = new URL(request.url)
  const own = url.pathname.replace(/\/$/, '') === '/me' ? face(request.headers.get('cookie')) : undefined
  if (own)
    return new Response(null, {
      headers: { 'cache-control': 'no-store', location: Site.at(`/u/${own.account?.name ?? own.address.toLowerCase()}`, Site.prefix(url)) },
      status: Limits.Http.found,
    })
  if (Share.bot(request)) waitUntil(Og.warm(env, url).catch((error: unknown) => console.error('Preview warm-up failed', error)))
  const cookie = request.headers.get('cookie')
  const build = await built(env, url.origin).catch(() => '')
  const named = Nickname.parse(url.pathname)
  const looked = named ? await lookup(env, request, named.name) : undefined
  const swarm = looked?.at === 'found' ? looked.called.swarm : ''
  return Edge.page(
    request,
    `${build}|${mobile(request) ? 'm' : 'd'}|${zone(cookie) ?? ''}|${Rail.parse(cookie)}|${swarm}|${url.pathname === '/' ? Hello.parse(cookie) : ''}`,
    (given) => draw(given, env),
  )
}

let build: { html: string; value: string } | undefined

async function built(env: Cloudflare.Env, origin: string) {
  const html = await shell(env, origin)
  if (build?.html === html) return build.value
  let hash: number = Limits.Edge.fnvOffset
  for (let index = 0; index < html.length; index++) hash = Math.imul(hash ^ html.charCodeAt(index), Limits.Edge.fnvPrime)
  build = { html, value: (hash >>> 0).toString(Limits.Edge.tagRadix) }
  return build.value
}

function mobile(request: Request) {
  return /Mobi|Android|iPhone|iPad/i.test(request.headers.get('user-agent') ?? '')
}

async function draw(request: Request, env: Cloudflare.Env) {
  const url = new URL(request.url)
  const html = await shell(env, url.origin)
  if (url.searchParams.has('fixture') || url.searchParams.has('scene') || url.pathname === '/board')
    return {
      response: new Response(html.replace('</head>', '<title>Swarms</title></head>'), {
        headers: { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8' },
        status: rendered(url.pathname) ? Limits.Http.ok : Limits.Http.missing,
      }),
      whole: Promise.resolve(false),
    }
  const [before = '', after = ''] = html.split('<div id="root"></div>')
  const encoder = new TextEncoder()
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  const named = Nickname.parse(url.pathname)
  const calling: Calling = named && lookup(env, request, named.name)
  const gathering = gather(env, url, calling)
  const configuring = within(Operations.config(env), Limits.Page.slowMs)
  const top = before.replace(/<title>[^<]*<\/title>/, '').replace('</head>', '§HEAD§</head>')
  const [opening = '', closing = ''] = top.split('§HEAD§')
  void writer.write(encoder.encode(opening))

  const work = (async () => {
    const { data, head, whole } = await gathering
    const boot: Boot = {
      base: Site.prefix(url),
      config: await configuring,
      data,
      face: face(request.headers.get('cookie')),
      hello: Hello.parse(request.headers.get('cookie')),
      mobile: mobile(request),
      now: Date.now(),
      rail: Rail.parse(request.headers.get('cookie')),
      site: Site.url(env, url),
      socket: `${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}${Site.prefix(url)}`,
      url: url.href,
      zone: zone(request.headers.get('cookie')),
    }
    await writer.write(
      encoder.encode(
        `<title>${escape(head.title)}</title><meta name="description" content="${escape(head.description)}">${Share.tags(head)}${closing}<div id="root">`,
      ),
    )
    try {
      const { render } = await import('#ssr')
      const stream = await store.run(boot, () => render(request.signal))
      const reader = stream.getReader()
      for (let _chunk = 0; _chunk < Limits.Loop.pagesMost; _chunk++) {
        const chunk = await store.run(boot, () => reader.read())
        if (chunk.done) break
        await writer.write(chunk.value)
      }
    } catch (error) {
      console.error('Server render failed', error)
      await writer.write(encoder.encode(`</div><script>window.__SWARMS_BOOT__=${json({ ...boot, data: {} })}</script>${after}`))
      await writer.close()
      return false
    }
    await writer.write(encoder.encode(`</div><script>window.__SWARMS_BOOT__=${json(boot)}</script>${after}`))
    await writer.close()
    return whole && boot.config !== undefined
  })()
  const whole = work.catch(() => {
    void writer.abort().catch(() => {})
    return false
  })
  const id = Nickname.direct(url.pathname)?.id
  const looked = calling && (await calling)
  const known = rendered(url.pathname)
  const exists = known && id ? await within(Store.exists(env, id), Limits.Page.quickMs) : true
  const status = !known
    ? Limits.Http.missing
    : exists === undefined || looked?.at === 'late'
      ? Limits.Http.unavailable
      : !exists || (named?.tail && looked?.at === 'unclaimed')
        ? Limits.Http.missing
        : Limits.Http.ok
  return {
    response: new Response(readable, {
      headers: {
        'cache-control': 'private, no-cache',
        'content-type': 'text/html; charset=utf-8',
        link: `<${Site.base}/fonts/ParadigmSerif-BetaRegular.woff2>; rel=preload; as=font; crossorigin`,
      },
      status,
    }),
    whole,
  }
}
