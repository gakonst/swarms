import type { Artifact, Unavailable } from '../shared/Api.ts'
import * as Shelf from '../shared/Artifact.ts'
import * as Site from '../shared/Site.ts'
import * as Edge from './Edge.ts'
import * as StoreShelf from './Shelf.ts'
import * as Storage from './Storage.ts'
import * as Timing from './Timing.ts'
import * as Limits from '../shared/Limits.ts'

const fresh = Limits.Artifacts.fresh

const wrappedMost = Limits.Artifacts.wrappedMost

const cdns = ['https://cdn.jsdelivr.net', 'https://unpkg.com', 'https://cdnjs.cloudflare.com', 'https://esm.sh']

type Entry = { key: string; value: unknown; version: number }

export function base(swarm: string) {
  return `/a/${encodeURIComponent(swarm)}`
}

export async function list(env: Cloudflare.Env, swarm: string, cached = true): Promise<Artifact[] | undefined> {
  return (await listed(env, swarm, cached)).artifacts
}

export async function listed(env: Cloudflare.Env, swarm: string, cached = true): Promise<{ artifacts?: Artifact[]; unavailable?: Unavailable }> {
  const read = () => shelf(env, swarm)
  return (cached ? Edge.cached(env, `artifacts/${swarm}`, fresh, read, Limits.Artifacts.staleSeconds) : read()).then(
    (artifacts) => ({ artifacts }),
    (error: unknown) => (error instanceof Storage.Unpaid ? { unavailable: Storage.unavailable() } : {}),
  )
}

async function shelf(env: Cloudflare.Env, swarm: string): Promise<Artifact[]> {
  const rows = await env.DB.prepare('SELECT key, value, updated_at FROM swarm_kv WHERE swarm = ? AND key LIKE ? ORDER BY key ASC LIMIT ?')
    .bind(swarm, Shelf.prefix + '%', Limits.Shelf.pageSize)
    .all<{ key: string; updated_at: number; value: string }>()
  const entries: Entry[] = (rows.results ?? []).map((row) => {
    let parsed: unknown = row.value
    try {
      parsed = JSON.parse(row.value)
    } catch {
      parsed = row.value
    }
    return { key: row.key, value: parsed, version: row.updated_at }
  })
  return entries.flatMap((entry) => Shelf.read(entry.key, entry.value, entry.version, base(swarm)) ?? [])
}

export async function read(env: Cloudflare.Env, swarm: string, name: string, file: string) {
  const found = await StoreShelf.getObject(env, swarm, Shelf.prefix + name + '/' + file)
  if (!found) return undefined
  return Shelf.unwrapped(found.body, Shelf.prefix + name + '/' + file)
}

export function policy(origins: readonly string[], gateway: string) {
  const origin = [...new Set(origins)].join(' ')
  const sources = [origin, gateway].join(' ')
  return [
    'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals',
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' ${sources} ${cdns.join(' ')}`,
    `style-src 'unsafe-inline' ${sources} ${cdns.join(' ')} https://fonts.googleapis.com`,
    `font-src data: ${sources} ${cdns.join(' ')} https://fonts.gstatic.com`,
    `img-src data: blob: ${sources}`,
    `media-src data: blob: ${sources}`,
    `connect-src ${sources}`,
    `worker-src blob:`,
    `frame-ancestors ${origin}`,
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ')
}

export async function serve(env: Cloudflare.Env, request: Request, swarm: string, name: string, rest: string) {
  const origins = [new URL(Site.url(env, request.url)).origin, new URL(request.url).origin]
  const file = Shelf.path(rest || 'index.html')
  const cover = new URL(request.url).searchParams.has('cover')
  if (!Shelf.slug.test(name) || !file) return text(Limits.Http.missing, 'No such artifact file.')
  const found = await Timing.span('shelf.bucket', StoreShelf.getObject(env, swarm, Shelf.prefix + name + '/' + file))
  if (!found) return text(Limits.Http.missing, 'No such artifact file, or it is not public.')
  const upstream = new Response(request.method === 'HEAD' ? null : found.body, {
    headers: { 'content-length': String(found.size), 'content-type': found.content_type },
    status: Limits.Http.ok,
  })
  const answer = new Headers({
    'access-control-allow-origin': '*',
    'cache-control': 'public, max-age=60',
    'content-security-policy': policy(origins, new URL(Site.home(env)).origin),
    'cross-origin-resource-policy': 'cross-origin',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  })
  for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'])
    if (upstream.headers.get(header)) answer.set(header, upstream.headers.get(header) ?? '')
  const typed = Shelf.scriptedType(file)
  if (typed && answer.get('content-type')?.startsWith('text/plain')) answer.set('content-type', typed)
  const html = !!answer.get('content-type')?.startsWith('text/html')
  const readable =
    upstream.status === Limits.Http.ok &&
    request.method !== 'HEAD' &&
    /^(text\/|application\/json|image\/svg)/.test(answer.get('content-type') ?? '') &&
    Number(upstream.headers.get('content-length') ?? 0) <= wrappedMost
  if (!readable) {
    if (upstream.status !== Limits.Http.ok || !html)
      return new Response(upstream.status === Limits.Http.notModified ? null : upstream.body, { headers: answer, status: upstream.status })
    answer.delete('content-length')
    answer.delete('accept-ranges')
    return themed(new Response(upstream.body, { headers: answer, status: Limits.Http.ok }), cover)
  }
  const body = await upstream.text()
  const inner = Shelf.unwrapped(body, Shelf.prefix + name + '/' + file)
  if (inner !== body && answer.get('etag')) answer.set('etag', `W/"unwrapped-${(answer.get('etag') ?? '').replace(/[^A-Za-z0-9]/g, '')}"`)
  answer.delete('content-length')
  answer.delete('accept-ranges')
  const response = new Response(inner, { headers: answer, status: Limits.Http.ok })
  return html ? themed(response, cover) : response
}

const theme = `<link rel="stylesheet" href="${Site.base}/kit/swarm.css">`

const kept =
  "<style>html,body{color-scheme:light;background:#ffffff!important;color:#000000!important}body{font-family:'Paradigm Serif',Georgia,'Times New Roman',serif!important;-webkit-font-smoothing:antialiased}h1,h2,h3,h4,h5,h6{font-family:'Paradigm Serif',Georgia,'Times New Roman',serif!important;font-weight:400!important}code,pre,kbd,samp{font-family:'Paradigm SemiMono','SFMono-Regular',Menlo,Monaco,Consolas,monospace!important}</style>"

const covering = "<script>document.documentElement.setAttribute('data-cover','')</script>"

const dark = /prefers-color-scheme\s*:\s*dark/g

function themed(response: Response, cover: boolean) {
  let placed = false
  const first = cover ? theme + covering : theme
  return new HTMLRewriter()
    .onDocument({
      end(end) {
        end.append(kept, { html: true })
      },
    })
    .on('*', {
      element(element) {
        if (placed || element.tagName === 'html') return
        placed = true
        if (element.tagName === 'head') element.prepend(first, { html: true })
        else element.before(first, { html: true })
      },
    })
    .on('style', {
      text(chunk) {
        if (dark.test(chunk.text)) chunk.replace(chunk.text.replace(dark, 'max-width:0'), { html: true })
        dark.lastIndex = 0
      },
    })
    .on('script[src^="/kit/"]', { element: (element) => void element.setAttribute('src', Site.base + (element.getAttribute('src') ?? '')) })
    .on('link[href^="/kit/"]', { element: (element) => void element.setAttribute('href', Site.base + (element.getAttribute('href') ?? '')) })
    .transform(response)
}

function text(status: number, detail: string) {
  return new Response(detail, {
    headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' },
    status,
  })
}
