import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Detail, Listing, Prepared, Snapshot } from '../../src/shared/Api.ts'
import type { View } from '../../src/worker/Swarm.ts'
import { open } from '../d1.ts'
import { applied, type Canary, load, mutant, type Outcome, pin, recorder, type Rng, rng } from './mh-kit.ts'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..')
const webDir = join(repoRoot, 'src', 'web')
const publicDir = join(repoRoot, 'public')

const limits = {
  artifactObjectSize: 32,
  baseTimestamp: 1_760_000_000_000,
  binaryBytes: [0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, 0x1a],
  commitCount: 4,
  cssFilesMin: 8,
  doFaultSteps: 6,
  gitFaultSteps: 14,
  hexRadix: 16,
  httpBadRequest: 400,
  httpForbidden: 403,
  httpGone: 410,
  httpInternal: 500,
  httpMissing: 404,
  httpMoved: 301,
  httpNotModified: 304,
  httpOk: 200,
  httpPaymentRequired: 402,
  httpUpstream: 502,
  idHexChars: 12,
  maxAgeImmutable: 'max-age=31536000',
  maxAgeMutable: 'max-age=5',
  maxOversizedId: 120,
  modelCachedPrice: 0.1,
  modelInputPrice: 0.2,
  modelOutputPrice: 0.4,
  prefixSlice: 6,
  randomRouteRounds: 24,
  shaHexChars: 64,
  shortSlice: 4,
  stepDeltaMs: 30_000,
  swarmBaseBalance: 5_000_000,
  transferAmountMax: 25,
  transferAmountMin: 1,
  traversalBatch: 10,
  webRoutesMin: 4,
} as const

const secrets = {
  anthropic: 'sk-ant-api03-canary-tigerstyle-secret-9876543210',
  gatewayHost: 'gateway.tempo-dev.workers.dev',
  github: 'ghp_CanaryTigerStyleGitHubSecretToken123456789',
  seed: 'tigerstyle-seed-secret-material-do-not-leak-0042',
  tempoKey: 'sk-tempo-canarysecret99887766',
} as const

const cssCanary = {
  injectHover: false,
}

type SwarmKind = 'active' | 'paused' | 'funding' | 'completed' | 'error402' | 'legacy' | 'archived'

type SeededSwarm = {
  about: string
  answer: string | null
  archivedAt: number | null
  balance: number
  branchNames: string[]
  commits: { author: { email: string; name: string }; date: string; message: string; parents: string[]; sha: string }[]
  diffFiles: { hunks: number; patch: string; path: string; status: string }[]
  failure: { at: number; code: string | null; message: string; route: string; status: number | null } | null
  files: { path: string; text: string }[]
  goal: string
  hasRepo: boolean
  id: string
  kind: SwarmKind
  legacySnapshot: Snapshot | null
  nickname: string | null
  repo: string | null
  status: 'funding' | 'running' | 'paused' | 'archived'
  title: string
  why: 'money' | 'provider' | null
}

type FaultState = {
  doFailIds: Set<string>
  nvMode: 'ok' | 'http500' | 'http404' | 'throw' | 'empty'
}

let hooked = false

function siteHooks() {
  if (hooked) return
  hooked = true
  const ssrSource = [
    'export async function render(path) {',
    '  if (globalThis.__websiteTigerstyleSsrThrow) throw new Error("injected ssr render crash")',
    '  const cleanPath = String(path).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")',
    '  const html = "<main data-ssr=\\"" + cleanPath + "\\"><h1>Swarms</h1></main>"',
    '  return new ReadableStream({',
    '    start(controller) {',
    '      controller.enqueue(new TextEncoder().encode(html))',
    '      controller.close()',
    '    },',
    '  })',
    '}',
  ].join('\n')
  registerHooks({
    load(url, context, next) {
      if (url === 'virtual:cloudflare-workers')
        return {
          format: 'module',
          shortCircuit: true,
          source:
            'export const waitUntil = (task) => { void Promise.resolve(task).catch(() => undefined) }; export class DurableObject {}; export class WorkerEntrypoint {}',
        }
      if (url === 'virtual:ssr') return { format: 'module', shortCircuit: true, source: ssrSource }
      if (url.startsWith('virtual:og-bin:')) return { format: 'module', shortCircuit: true, source: 'export default new ArrayBuffer(0)' }
      return next(url, context)
    },
    resolve(specifier, context, next) {
      if (specifier === 'cloudflare:workers') return { shortCircuit: true, url: 'virtual:cloudflare-workers' }
      if (specifier === '#ssr') return { shortCircuit: true, url: 'virtual:ssr' }
      if (context.parentURL?.includes('/Og.ts') && /\.(bin|wasm)$/.test(specifier)) return { shortCircuit: true, url: 'virtual:og-bin:' + specifier }
      return next(specifier, context)
    },
  })
}

function makeCache() {
  const store = new Map<string, Response>()
  return {
    async match(key: Request | string) {
      const url = typeof key === 'string' ? key : key.url
      const hit = store.get(url)
      return hit ? hit.clone() : undefined
    },
    async put(key: Request | string, value: Response) {
      const url = typeof key === 'string' ? key : key.url
      store.set(url, value.clone())
    },
  }
}

function randomHex(rand: Rng, length: number) {
  let out = ''
  for (let index = 0; index < length; index++) out += rand.int(0, limits.hexRadix - 1).toString(limits.hexRadix)
  return out
}

function randomSha(rand: Rng) {
  return randomHex(rand, limits.shaHexChars)
}

function xssPayloads() {
  return ['<script>alert("xss")</script>', '"><img src=x onerror=alert(1)>', '</script><svg onload=alert(1)>', 'title\u2028line\u2029sep & "quotes" <tag>']
}

function buildSwarms(rand: Rng, repoNameFn: (title: string, id: string) => string): SeededSwarm[] {
  const kinds: SwarmKind[] = ['active', 'paused', 'funding', 'completed', 'error402', 'legacy', 'archived']
  const hostile = xssPayloads()
  return kinds.map((kind, index) => {
    const id = randomHex(rand, limits.idHexChars)
    const isHostile = index === 0 || index === 2
    const baseTitle =
      index === 0
        ? 'Swarm ' + kind + ' ' + hostile[0]! + ' ' + hostile[1]!
        : isHostile
          ? 'Swarm ' + kind + ' ' + rand.pick(hostile)
          : 'TigerStyle ' + kind + ' swarm ' + id.slice(0, limits.prefixSlice)
    const goal = isHostile ? 'Goal ' + rand.pick(hostile) : 'Verify website invariants for ' + kind + ' ' + id
    const hasRepo = kind !== 'funding'
    const repo = hasRepo ? repoNameFn(kind + '-' + id.slice(0, limits.prefixSlice), id) : null
    const shas = Array.from({ length: limits.commitCount }, () => randomSha(rand))
    const commits = shas.map((sha, idx) => ({
      author: { email: 'agent@swarms.new', name: idx === 0 ? 'swarm-lead' : 'worker-' + idx },
      date: new Date(limits.baseTimestamp + (limits.commitCount - idx) * limits.stepDeltaMs).toISOString(),
      message: idx === 0 && isHostile ? 'Commit ' + hostile[0] : 'Step ' + idx + ' for ' + id,
      parents: idx + 1 < shas.length ? [shas[idx + 1]!] : [],
      sha,
    }))
    const files = [
      { path: 'README.md', text: '# ' + id + '\n\nRendered content for ' + kind + '\n' },
      { path: 'src/index.ts', text: 'export const id = "' + id + '"\nexport const kind = "' + kind + '"\n' },
      { path: 'assets/logo.bin', text: '' },
    ]
    const diffFiles = [
      {
        hunks: 1,
        patch: '@@ -1,1 +1,2 @@\n-export const v = 0\n+export const v = 1\n',
        path: 'src/index.ts',
        status: 'modified',
      },
    ]
    const status: SeededSwarm['status'] = kind === 'active' ? 'running' : kind === 'funding' ? 'funding' : kind === 'archived' ? 'archived' : 'paused'
    const why: SeededSwarm['why'] = kind === 'funding' || kind === 'error402' ? 'money' : kind === 'paused' ? 'provider' : null
    const answer =
      kind === 'completed' ? JSON.stringify({ at: limits.baseTimestamp + limits.stepDeltaMs, done: true, text: 'Completed result for ' + id }) : null
    const failure =
      kind === 'error402'
        ? {
            at: limits.baseTimestamp + limits.stepDeltaMs,
            code: 'limit_reached',
            message: 'HTTP 402 limit_reached after spending $1.23',
            route: '/v1/chat/completions',
            status: limits.httpPaymentRequired,
          }
        : null
    const legacySnapshot: Snapshot | null =
      kind === 'legacy' && repo
        ? {
            at: limits.baseTimestamp,
            branches: [{ name: 'main', sha: commits[0]!.sha }],
            commits: commits.map((commit) => ({
              author: commit.author,
              date: commit.date,
              message: commit.message,
              sha: commit.sha,
            })),
            diff: diffFiles.map((file) => ({
              additions: 1,
              deletions: 1,
              oldPath: null,
              patch: file.patch,
              path: file.path,
              state: file.status,
            })),
            files: ['README.md', 'src/index.ts'],
            name: repo,
            readme: { path: 'README.md', text: '# Legacy snapshot for ' + id },
          }
        : null
    return {
      about: isHostile ? 'About ' + hostile[1] : 'Summary for ' + kind + ' swarm.',
      answer,
      archivedAt: kind === 'archived' ? limits.baseTimestamp + limits.stepDeltaMs : null,
      balance: kind === 'funding' ? 0 : limits.swarmBaseBalance + index * 1000,
      branchNames: ['main', 'exp-' + id.slice(0, limits.shortSlice)],
      commits,
      diffFiles,
      failure,
      files,
      goal,
      hasRepo,
      id,
      kind,
      legacySnapshot,
      nickname: index === 0 ? 'nick-' + id.slice(0, limits.prefixSlice) : null,
      repo,
      status,
      title: baseTitle,
      why,
    }
  })
}

async function seedDatabase(db: D1Database, swarms: SeededSwarm[]) {
  const now = limits.baseTimestamp
  for (const swarm of swarms) {
    await db
      .prepare(
        'INSERT INTO swarms (id, title, goal, status, why, pool_left, pool_spent, repo, answer, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(
        swarm.id,
        swarm.title,
        swarm.goal,
        swarm.status,
        swarm.why,
        swarm.balance,
        1000,
        swarm.repo,
        swarm.answer,
        swarm.archivedAt,
        now,
        now + limits.stepDeltaMs,
      )
      .run()
    await db
      .prepare('INSERT INTO swarm_kv (swarm, key, value, updated_at) VALUES (?, ?, ?, ?)')
      .bind(
        swarm.id,
        'artifacts/report',
        JSON.stringify({ cover: false, entry: 'data.json', kind: 'json', summary: 'Summary for ' + swarm.id, title: 'Report ' + swarm.id }),
        now,
      )
      .run()
    await db
      .prepare('INSERT INTO swarm_objects (swarm, key, content_type, body, size, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(swarm.id, 'artifacts/report/data.json', 'application/json', JSON.stringify({ ok: true, swarm: swarm.id }), limits.artifactObjectSize, now)
      .run()
    if (swarm.balance > 0) {
      await db
        .prepare('INSERT INTO contributions (id, swarm, contributor, token, amount, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind('0x' + swarm.commits[0]!.sha, swarm.id, '0x1111111111111111111111111111111111111111', 'usdce', String(swarm.balance), now)
        .run()
    }
  }
}

function makeNanoversion(swarms: SeededSwarm[], faults: FaultState) {
  const byRepo = new Map<string, SeededSwarm>()
  for (const swarm of swarms) if (swarm.repo) byRepo.set(swarm.repo, swarm)
  const seenUrls: string[] = []
  const binding = {
    async fetch(request: Request): Promise<Response> {
      seenUrls.push(request.url)
      if (faults.nvMode === 'throw') throw new Error('injected nanoversion timeout')
      if (faults.nvMode === 'http500') return new Response('upstream boom', { status: limits.httpInternal })
      if (faults.nvMode === 'http404') return new Response('not found', { status: limits.httpMissing })
      const url = new URL(request.url)
      const match = /^\/api\/r\/([^/]+)\/(.+)$/.exec(url.pathname)
      if (!match) return new Response('not found', { status: limits.httpMissing })
      const repoName = decodeURIComponent(match[1]!)
      const rest = match[2]!
      const swarm = byRepo.get(repoName)
      if (!swarm) return new Response('not found', { status: limits.httpMissing })
      const empty = faults.nvMode === 'empty' || swarm.kind === 'legacy'
      if (rest === 'refs') {
        if (empty) return Response.json({ refs: [] })
        const head = swarm.commits[0]!.sha
        const alt = swarm.commits[1]?.sha ?? head
        return Response.json({
          refs: [
            { id: head, name: 'nv/dict' },
            { id: head, name: swarm.branchNames[0]! },
            { id: alt, name: swarm.branchNames[1]! },
          ],
        })
      }
      if (rest.startsWith('ref/')) {
        if (empty) return new Response('missing ref', { status: limits.httpMissing })
        const name = decodeURIComponent(rest.slice('ref/'.length))
        if (name === swarm.branchNames[0]) return Response.json({ id: swarm.commits[0]!.sha, name })
        if (name === swarm.branchNames[1]) return Response.json({ id: swarm.commits[1]?.sha ?? swarm.commits[0]!.sha, name })
        return new Response('missing ref', { status: limits.httpMissing })
      }
      if (rest.startsWith('log/')) {
        if (empty) return Response.json({ entries: [] })
        const limit = Number(url.searchParams.get('limit') ?? limits.commitCount)
        return Response.json({
          entries: swarm.commits.slice(0, limit).map((commit) => ({
            author: commit.author.name,
            id: commit.sha,
            message: commit.message,
            parents: commit.parents,
            time: Date.parse(commit.date),
          })),
        })
      }
      if (rest.startsWith('changeset/')) {
        if (empty) return new Response('missing changeset', { status: limits.httpMissing })
        const sha = rest.slice('changeset/'.length)
        return Response.json({ id: sha, root: 'root-' + sha.slice(0, limits.idHexChars) })
      }
      if (rest.startsWith('paths/')) {
        if (empty) return Response.json({ paths: [] })
        return Response.json({ paths: swarm.files.map((file) => file.path) })
      }
      if (rest.startsWith('raw/')) {
        if (empty) return new Response('missing file', { status: limits.httpMissing })
        const tail = rest.slice('raw/'.length)
        const slash = tail.indexOf('/')
        if (slash < 0) return new Response('missing file', { status: limits.httpMissing })
        const path = tail.slice(slash + 1)
        const decoded = path
          .split('/')
          .map((part) => decodeURIComponent(part))
          .join('/')
        if (decoded === 'assets/logo.bin') return new Response(new Uint8Array(limits.binaryBytes), { status: limits.httpOk })
        const found = swarm.files.find((file) => file.path === decoded)
        if (!found) return new Response('missing file', { status: limits.httpMissing })
        return new Response(found.text, { headers: { 'content-type': 'text/plain; charset=utf-8' }, status: limits.httpOk })
      }
      if (rest.startsWith('diff/')) {
        if (empty) return Response.json({ changeset: { parents: [] }, files: [] })
        const sha = rest.slice('diff/'.length)
        const commit = swarm.commits.find((item) => item.sha === sha) ?? swarm.commits[0]!
        return Response.json({
          changeset: { parents: commit.parents },
          files: swarm.diffFiles.map((file) => ({
            newBlob: 'blob-new',
            newBytes: limits.artifactObjectSize,
            oldBlob: 'blob-old',
            oldBytes: limits.artifactObjectSize,
            path: file.path,
            status: file.status,
          })),
        })
      }
      return new Response('not found', { status: limits.httpMissing })
    },
  }
  return { binding, seenUrls }
}

function makeSwarmStub(swarm: SeededSwarm | undefined, faults: FaultState, nvView: (repo: string) => string) {
  const checkFault = () => {
    if (swarm && faults.doFailIds.has(swarm.id)) throw new Error('injected durable object error')
  }
  const viewObject = (): View => {
    checkFault()
    const head = swarm?.commits[0]
    return {
      about: swarm?.about ?? null,
      cause: null,
      code:
        swarm && swarm.repo
          ? {
              app: 'swarm-' + swarm.id,
              backend: 'nanoversion',
              clone: nvView(swarm.repo),
              name: swarm.repo,
              owner: '0x0000000000000000000000000000000000000000',
              url: nvView(swarm.repo),
            }
          : null,
      ended: [],
      failure: swarm?.failure ?? null,
      feed: [],
      hands: [],
      lenders: [],
      reason: swarm?.failure ? swarm.failure.message : null,
      stamp: { quiet: false, version: 'v1-' + (swarm?.id ?? 'none') },
      steered: [],
      updates: head
        ? [
            {
              at: limits.baseTimestamp + limits.stepDeltaMs,
              base: null,
              commits: [head.sha],
              done: swarm?.kind === 'completed',
              spent: '0.10',
              text: 'Update for ' + swarm?.id,
            },
          ]
        : [],
      why: swarm?.why ?? null,
      working: swarm?.status === 'running' ? { since: limits.baseTimestamp } : null,
    }
  }
  return {
    async chat() {
      checkFault()
      return {
        messages: swarm
          ? [
              {
                artifact: null,
                at: limits.baseTimestamp,
                author: '0x1111111111111111111111111111111111111111',
                id: 1,
                mentions: [],
                steer: null,
                text: swarm.kind === 'active' ? 'Hello ' + xssPayloads()[0] : 'Room message for ' + swarm.id,
              },
            ]
          : [],
        more: false,
      }
    },
    async code() {
      checkFault()
      return swarm?.legacySnapshot ?? null
    },
    async fetch(request: Request) {
      checkFault()
      if (request.headers.get('upgrade')?.toLowerCase() === 'websocket')
        return new Response(JSON.stringify({ connected: true, swarm: swarm?.id ?? null }), {
          headers: { 'content-type': 'application/json', 'x-swarms-wire': 'upgraded' },
          status: limits.httpOk,
        })
      return new Response('upgrade required', { status: limits.httpBadRequest })
    },
    async fleet() {
      checkFault()
      return []
    },
    async latest() {
      checkFault()
      return []
    },
    async page() {
      checkFault()
      return { entries: [], more: false }
    },
    async pulse() {
      checkFault()
      return { updates: viewObject().updates }
    },
    async recent() {
      checkFault()
      return { messages: [], more: false }
    },
    async revive() {
      return undefined
    },
    async subagents() {
      checkFault()
      return []
    },
    async turns() {
      checkFault()
      return []
    },
    async version() {
      checkFault()
      return 'v1-' + (swarm?.id ?? 'none')
    },
    async view() {
      return viewObject()
    },
    async viewed() {
      return viewObject()
    },
  }
}

function scanCssAndRoutes(extraSheets: { content: string; name: string }[], rendered: (path: string) => boolean) {
  const hoverViolations: string[] = []
  const brokenAssets: string[] = []
  const unbalancedCss: string[] = []
  const breakpointFiles: string[] = []
  const brokenRoutes: string[] = []

  const cssFiles = readdirSync(webDir)
    .filter((file) => file.endsWith('.css'))
    .sort()
  const sheets = [...cssFiles.map((file) => ({ content: readFileSync(join(webDir, file), 'utf8'), name: file })), ...extraSheets]

  for (const sheet of sheets) {
    const clean = sheet.content.replace(/\/\*[\s\S]*?\*\//g, '')
    let depth = 0
    let mediaGuardDepth = 0
    const guardStack: boolean[] = []
    let buffer = ''
    let hasBreakpoint = false
    for (let index = 0; index < clean.length; index++) {
      const ch = clean[index]!
      if (ch === '{') {
        const header = buffer.trim()
        buffer = ''
        const isMedia = header.startsWith('@media')
        const isHoverGuard = isMedia && /hover\s*:\s*hover/.test(header) && /pointer\s*:\s*fine/.test(header)
        if (isMedia && /(?:max|min)-width\s*:/.test(header)) hasBreakpoint = true
        guardStack.push(isHoverGuard)
        if (isHoverGuard) mediaGuardDepth++
        if (!header.startsWith('@') && /:hover\b/.test(header) && mediaGuardDepth === 0) {
          hoverViolations.push(sheet.name + ': ' + header.replace(/\s+/g, ' '))
        }
        depth++
      } else if (ch === '}') {
        buffer = ''
        depth--
        if (guardStack.pop()) mediaGuardDepth--
      } else if (ch === ';') {
        buffer = ''
      } else {
        buffer += ch
      }
    }
    if (depth !== 0) unbalancedCss.push(sheet.name)
    if (hasBreakpoint) breakpointFiles.push(sheet.name)

    for (const found of clean.matchAll(/url\(\s*['"]?(\/[^'")\s]+)['"]?\s*\)/g)) {
      const assetPath = found[1]!.split(/[?#]/)[0]!
      const fullPath = join(publicDir, assetPath.replace(/^\/+/, ''))
      if (!existsSync(fullPath)) brokenAssets.push(sheet.name + ': ' + assetPath)
    }
  }

  const tsxFiles = readdirSync(webDir)
    .filter((file) => file.endsWith('.tsx'))
    .sort()
  const staticRoutes = new Set<string>()
  for (const file of tsxFiles) {
    const source = readFileSync(join(webDir, file), 'utf8')
    for (const found of source.matchAll(/<Link\b[^>]*\bto="(\/[^"]*)"/g)) {
      const route = found[1]!.split(/[?#]/)[0]!
      staticRoutes.add(route)
      if (!rendered(route)) brokenRoutes.push(file + ': ' + route)
    }
  }

  return {
    breakpointFiles,
    brokenAssets,
    brokenRoutes,
    cssCount: cssFiles.length,
    hoverViolations,
    staticRouteCount: staticRoutes.size,
    unbalancedCss,
  }
}

function checkNoSecrets(body: string, route: string, derivedKeys: string[], check: (condition: boolean, label: string, detail?: string) => void) {
  const forbidden = [
    { label: 'wallet seed', token: secrets.seed },
    { label: 'anthropic key', token: 'sk-ant-' },
    { label: 'github token', token: 'ghp_' },
    { label: 'legacy gateway url', token: secrets.gatewayHost },
    { label: 'tempo key', token: 'sk-tempo-' },
    ...derivedKeys.map((key, idx) => ({ label: 'derived private key ' + idx, token: key })),
  ]
  for (const item of forbidden) {
    check(!body.includes(item.token), 'no secret leak', route + ' leaked ' + item.label)
  }
}

async function run(seed: string): Promise<Outcome> {
  const { fail, violations } = recorder()
  const check = (condition: boolean, invariant: string, detail = '') => {
    if (!condition) fail(invariant, detail || invariant)
  }
  const rand = rng(seed)
  const unpin = pin(rand, limits.baseTimestamp)
  siteHooks()

  const cache = makeCache()
  const previousCaches = (globalThis as Record<string, unknown>)['caches']
  const previousPair = (globalThis as Record<string, unknown>)['WebSocketRequestResponsePair']
  const previousFetch = globalThis.fetch
  let globalFetchCalls = 0
  let globalNvFetchCalls = 0

  ;(globalThis as Record<string, unknown>)['caches'] = { default: cache }
  ;(globalThis as Record<string, unknown>)['WebSocketRequestResponsePair'] = class {
    request: string
    response: string
    constructor(request: string, response: string) {
      this.request = request
      this.response = response
    }
  }

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    globalFetchCalls++
    if (url.includes('nanoversion.nanocode.xyz')) {
      globalNvFetchCalls++
      return new Response('global nanoversion fetch blocked', { status: limits.httpUpstream })
    }
    if (url.endsWith('/models')) {
      return Response.json({
        data: [
          {
            id: 'boundless/deepseek/deepseek-v4.1-flash-1017',
            pricing: { cached: limits.modelCachedPrice, input: limits.modelInputPrice, output: limits.modelOutputPrice },
          },
        ],
      })
    }
    return new Response('unexpected global fetch', { status: limits.httpUpstream })
  }) as typeof fetch

  try {
    const [siteMod, nanoversionMod, walletMod, artifactMod, pageMod, trailMod, boundlessMod, filledMod] = await Promise.all([
      load<typeof import('../../src/worker/site.ts')>('src/worker/site.ts'),
      load<typeof import('../../src/worker/Nanoversion.ts')>('src/worker/Nanoversion.ts'),
      load<typeof import('../../src/worker/Wallet.ts')>('src/worker/Wallet.ts'),
      load<typeof import('../../src/shared/Artifact.ts')>('src/shared/Artifact.ts'),
      load<typeof import('../../src/worker/Page.ts')>('src/worker/Page.ts'),
      load<typeof import('../../src/shared/Trail.ts')>('src/shared/Trail.ts'),
      load<typeof import('../../src/worker/Boundless.ts')>('src/worker/Boundless.ts'),
      load<typeof import('../../src/worker/Filled.ts')>('src/worker/Filled.ts'),
    ])
    applied()

    boundlessMod.resetPricing()
    filledMod.reset()
    ;(globalThis as Record<string, unknown>)['__websiteTigerstyleSsrThrow'] = false

    const db = open().env.DB
    const swarms = buildSwarms(rand, nanoversionMod.repoName)
    await seedDatabase(db, swarms)

    const swarmById = new Map<string, SeededSwarm>(swarms.map((swarm) => [swarm.id, swarm]))
    const faults: FaultState = {
      doFailIds: new Set<string>(),
      nvMode: 'ok',
    }
    const nv = makeNanoversion(swarms, faults)

    const derivedKeys = await Promise.all([
      walletMod.deriveKey(secrets.seed, 'operator'),
      ...swarms.map((swarm) => walletMod.deriveKey(secrets.seed, swarm.id)),
    ])

    const ctx = {
      passThroughOnException() {},
      waitUntil(task: Promise<unknown>) {
        void Promise.resolve(task).catch(() => undefined)
      },
    } as unknown as ExecutionContext

    const makeEnv = (withSeed: boolean): Cloudflare.Env =>
      ({
        ANTHROPIC_API_KEY: secrets.anthropic,
        ASSETS: {
          async fetch(request: Request) {
            const url = new URL(request.url)
            if (url.pathname === '/index.html')
              return new Response('<!doctype html><html><head><title>Swarms</title></head><body><div id="root"></div></body></html>', {
                headers: { 'content-type': 'text/html; charset=utf-8' },
                status: limits.httpOk,
              })
            return new Response('not found', { status: limits.httpMissing })
          },
        },
        BOUNDLESS_URL: 'https://boundless.local/v1',
        DB: Object.assign(db, { withSession: () => Object.assign(db, { getBookmark: () => null }) }),
        GATEWAY_URL: 'https://' + secrets.gatewayHost,
        GITHUB_TOKEN: secrets.github,
        LOBBY: {
          getByName(name: string) {
            return {
              async changed() {},
              async fetch(request: Request) {
                if (request.headers.get('upgrade')?.toLowerCase() === 'websocket')
                  return new Response(JSON.stringify({ connected: true, room: name }), {
                    headers: { 'content-type': 'application/json', 'x-swarms-wire': 'upgraded' },
                    status: limits.httpOk,
                  })
                return new Response('upgrade required', { status: limits.httpBadRequest })
              },
              async recent() {
                return { messages: [], more: false }
              },
            }
          },
        },
        NANOVERSION: nv.binding,
        SWARMS_URL: 'https://swarms.new',
        SWARMS: {
          get(id: unknown) {
            const name = String(id)
            return makeSwarmStub(swarmById.get(name), faults, (repo) => nanoversionMod.view(makeEnv(true), repo))
          },
          idFromName(name: string) {
            return name
          },
        },
        TEMPO_RPC: 'https://rpc.tempo.local',
        ...(withSeed ? { SWARMS_WALLET_SEED: secrets.seed } : {}),
      }) as unknown as Cloudflare.Env

    const env = makeEnv(true)
    const envNoSeed = makeEnv(false)

    let steps = 0
    const call = async (path: string, init?: RequestInit, targetEnv: Cloudflare.Env = env) => {
      steps++
      const request = new Request('https://swarms.new' + path, init)
      const response = await siteMod.default.fetch(request, targetEnv, ctx)
      const body = await response.text()
      checkNoSecrets(body, path, derivedKeys, check)
      return { body, response }
    }

    const staticPublicRoutes = ['/', '/about', '/faq', '/ideas', '/me', '/me/ai', '/docs', '/new']
    for (const route of staticPublicRoutes) {
      const { body, response } = await call(route, { headers: { accept: 'text/html' } })
      check(response.status === limits.httpOk, 'public page 200', route + ' -> ' + response.status)
      check((response.headers.get('content-type') ?? '').includes('text/html'), 'public page html', route)
      check(body.includes('data-ssr='), 'public page ssr stream', route)
      check(body.includes('window.__SWARMS_BOOT__='), 'public page boot script', route)
      check(!body.includes('<script>alert('), 'xss head escape', route)
    }

    const wwwRes = await siteMod.default.fetch(new Request('https://www.swarms.new/ideas'), env, ctx)
    check(wwwRes.status === limits.httpMoved, 'www redirect 301', String(wwwRes.status))
    check(wwwRes.headers.get('location') === 'https://swarms.new/ideas', 'www redirect target', String(wwwRes.headers.get('location')))

    const joinRes = await call('/join', { headers: { accept: 'text/html' } })
    check(joinRes.response.status === limits.httpMoved, 'join redirect 301', String(joinRes.response.status))

    const walletBySwarm = new Map<string, string>()
    const operatorWallet = await walletMod.address(env, 'operator')
    check(typeof operatorWallet === 'string' && /^0x[0-9a-fA-F]{40}$/.test(operatorWallet), 'operator wallet valid')

    const listRes = await call('/v1/swarms')
    check(listRes.response.status === limits.httpOk, 'v1 swarms 200', String(listRes.response.status))
    const listJson = JSON.parse(listRes.body) as Listing
    const expectedListed = swarms.filter((swarm) => swarm.balance > 0 && swarm.archivedAt === null).length
    check(listJson.swarms.length === expectedListed, 'v1 swarms count', String(listJson.swarms.length) + ' vs ' + expectedListed)
    const listEtag = listRes.response.headers.get('etag')
    check(Boolean(listEtag), 'v1 swarms etag')
    if (listEtag) {
      const notMod = await call('/v1/swarms', { headers: { 'if-none-match': listEtag } })
      check(notMod.response.status === limits.httpNotModified, 'v1 swarms 304', String(notMod.response.status))
    }

    const configRes = await call('/v1/config')
    check(configRes.response.status === limits.httpOk, 'v1 config 200', String(configRes.response.status))
    const healthRes = await call('/v1/health')
    check(healthRes.response.status === limits.httpOk, 'v1 health 200', String(healthRes.response.status))
    const problemsRes = await call('/v1/problems')
    check(problemsRes.response.status === limits.httpOk, 'v1 problems 200', String(problemsRes.response.status))

    const tokens = ['usdce', 'ousd', 'pathusd', 'mach'] as const
    for (const swarm of swarms) {
      for (const suffix of ['', '/code', '/chat', '/results', '/board', '/about', '/traces']) {
        const route = '/s/' + swarm.id + suffix
        const { body, response } = await call(route, { headers: { accept: 'text/html' } })
        check(response.status === limits.httpOk, 'swarm ssr 200', route + ' -> ' + response.status)
        const headSection = body.split('window.__SWARMS_BOOT__=')[0] ?? body
        check(!headSection.includes('<script>alert('), 'xss head escape', route + ' raw script tag')
        check(!headSection.includes('"><img'), 'xss head escape', route + ' attribute breakout')
        check(!headSection.includes('<svg onload='), 'xss head escape', route + ' raw svg tag')
        const bootMatch = /window\.__SWARMS_BOOT__=([^<]+)<\/script>/.exec(body)
        check(Boolean(bootMatch), 'xss boot escape', route + ' boot block intact')
        if (bootMatch) {
          check(!bootMatch[1]!.includes('<'), 'xss boot escape', route + ' unescaped < in boot json')
          check(!bootMatch[1]!.includes('\u2028') && !bootMatch[1]!.includes('\u2029'), 'xss boot escape', route + ' unescaped line separator')
        }
      }

      for (const deadSub of ['/machines', '/room', '/artifacts']) {
        const route = '/s/' + swarm.id + deadSub
        const { response } = await call(route, { headers: { accept: 'text/html' } })
        check(response.status === limits.httpMissing, 'unknown subroute clean 404', route + ' -> ' + response.status)
      }

      const detailRes = await call('/v1/swarms/' + swarm.id)
      check(detailRes.response.status === limits.httpOk, 'v1 detail 200', swarm.id + ' -> ' + detailRes.response.status)
      const detail = JSON.parse(detailRes.body) as Detail
      check(detail.id === swarm.id, 'detail id matches')

      const expectedWallet = await walletMod.address(env, swarm.id)
      check(typeof expectedWallet === 'string' && /^0x[0-9a-fA-F]{40}$/.test(expectedWallet), 'wallet derived with seed', swarm.id)
      check(detail.wallet === expectedWallet, 'detail exposes deterministic wallet', swarm.id)
      check(detail.wallet !== operatorWallet, 'swarm wallet differs from operator', swarm.id)
      if (detail.wallet) {
        check(
          !walletBySwarm.has(detail.wallet.toLowerCase()),
          'wallet unique per swarm',
          swarm.id + ' collided with ' + walletBySwarm.get(detail.wallet.toLowerCase()),
        )
        walletBySwarm.set(detail.wallet.toLowerCase(), swarm.id)
      }

      const apiDetail = await call('/api/swarms/' + swarm.id)
      check(apiDetail.response.status === limits.httpOk, 'api detail 200', swarm.id)
      const apiDetailJson = JSON.parse(apiDetail.body) as Detail
      check(apiDetailJson.wallet === expectedWallet, 'api detail matches wallet', swarm.id)

      const transferToken = rand.pick(tokens)
      const transferAmount = String(rand.int(limits.transferAmountMin, limits.transferAmountMax))
      const transferRes = await call('/v1/swarms/' + swarm.id + '/transfer', {
        body: JSON.stringify({ amount: transferAmount, token: transferToken }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      })
      if (swarm.kind === 'archived') {
        check(transferRes.response.status === limits.httpGone, 'archived transfer 410', swarm.id)
      } else {
        check(transferRes.response.status === limits.httpOk, 'transfer 200', swarm.id + ' -> ' + transferRes.response.status)
        const prepared = JSON.parse(transferRes.body) as Prepared
        check(prepared.to === expectedWallet, 'transfer exposes per-swarm wallet', swarm.id)
        check(Boolean(prepared.call && prepared.memo), 'transfer call and memo present', swarm.id)
      }

      const seedlessDetail = await call('/v1/swarms/' + swarm.id, undefined, envNoSeed)
      check(seedlessDetail.response.status === limits.httpOk, 'seedless detail 200', swarm.id)
      const seedlessJson = JSON.parse(seedlessDetail.body) as Detail
      check(seedlessJson.wallet === undefined, 'seedless detail omits wallet', swarm.id)

      const machinesRes = await call('/v1/swarms/' + swarm.id + '/machines')
      check(machinesRes.response.status === limits.httpOk, 'machines api 200', swarm.id)
      const chatRes = await call('/v1/swarms/' + swarm.id + '/chat')
      check(chatRes.response.status === limits.httpOk, 'chat api 200', swarm.id)
      const artifactsRes = await call('/v1/swarms/' + swarm.id + '/artifacts')
      check(artifactsRes.response.status === limits.httpOk, 'artifacts api 200', swarm.id)

      const validArtifact = await call('/a/' + swarm.id + '/report/data.json')
      check(validArtifact.response.status === limits.httpOk, 'artifact serve 200', swarm.id)
      check(validArtifact.response.headers.get('x-content-type-options') === 'nosniff', 'artifact nosniff', swarm.id)
      check(validArtifact.response.headers.get('referrer-policy') === 'no-referrer', 'artifact referrer-policy', swarm.id)
      const artifactCsp = validArtifact.response.headers.get('content-security-policy') ?? ''
      check(artifactCsp.includes("default-src 'none'") && artifactCsp.includes('sandbox'), 'artifact strict csp', swarm.id)

      if (swarm.hasRepo && swarm.repo) {
        check(detail.code !== null, 'repo swarm exposes code', swarm.id)
        if (detail.code) {
          check(detail.code.backend === 'nanoversion', 'code backend nanoversion', swarm.id)
          check(typeof detail.code.url === 'string' && detail.code.url.startsWith('https://nanoversion.nanocode.xyz/'), 'code url nanoversion', swarm.id)
          check(detail.code.clone.startsWith('https://nanoversion.nanocode.xyz/'), 'code clone nanoversion', swarm.id)
          check(nanoversionMod.validName(detail.code.name), 'code name valid', swarm.id)
        }
      } else {
        check(detail.code === null, 'no-repo swarm has null code', swarm.id)
        const noRepoBranches = await call('/api/swarms/' + swarm.id + '/git/branches')
        check(noRepoBranches.response.status === limits.httpMissing, 'no-repo git returns 404', swarm.id)
      }
    }

    const activeSwarm = swarms.find((swarm) => swarm.kind === 'active')!
    const legacySwarm = swarms.find((swarm) => swarm.kind === 'legacy')!
    const headSha = activeSwarm.commits[0]!.sha

    const branchesRes = await call('/api/swarms/' + activeSwarm.id + '/git/branches')
    check(globalNvFetchCalls === 0, 'nanoversion binding', 'global fetch touched nanoversion ' + globalNvFetchCalls + ' times')
    check(branchesRes.response.status === limits.httpOk, 'git branches 200')
    const branchesJson = JSON.parse(branchesRes.body) as { branches?: { name: string; sha: string }[] }
    check(Array.isArray(branchesJson.branches) && !branchesJson.branches.some((branch) => branch.name.startsWith('nv/')), 'internal nv refs filtered')
    check(!(branchesRes.response.headers.get('cache-control') ?? '').includes('immutable'), 'immutable only on sha', 'branches')

    const logShaRes = await call('/api/swarms/' + activeSwarm.id + '/git/log?ref=' + headSha)
    check(logShaRes.response.status === limits.httpOk, 'git log 200')
    check(!(logShaRes.response.headers.get('cache-control') ?? '').includes('immutable'), 'immutable only on sha', 'log')

    const mutableFilesRes = await call('/api/swarms/' + activeSwarm.id + '/git/files?ref=main')
    check(mutableFilesRes.response.status === limits.httpOk, 'git mutable files 200')
    const mutableCache = mutableFilesRes.response.headers.get('cache-control') ?? ''
    check(!mutableCache.includes('immutable') && mutableCache.includes(limits.maxAgeMutable), 'immutable only on sha', 'mutable files got ' + mutableCache)

    const mutableReadRes = await call('/api/swarms/' + activeSwarm.id + '/git/read?ref=main&path=README.md')
    check(mutableReadRes.response.status === limits.httpOk, 'git mutable read 200')
    check(!(mutableReadRes.response.headers.get('cache-control') ?? '').includes('immutable'), 'immutable only on sha', 'mutable read')

    const nvCallsBeforeSha = nv.seenUrls.length
    const shaFiles1 = await call('/api/swarms/' + activeSwarm.id + '/git/files?ref=' + headSha)
    check(shaFiles1.response.status === limits.httpOk, 'git sha files 200')
    const shaFilesCache = shaFiles1.response.headers.get('cache-control') ?? ''
    check(shaFilesCache.includes(limits.maxAgeImmutable) && shaFilesCache.includes('immutable'), 'sha files immutable header', shaFilesCache)
    const nvCallsAfterFirstSha = nv.seenUrls.length
    check(nvCallsAfterFirstSha > nvCallsBeforeSha, 'nanoversion binding', 'expected NANOVERSION binding calls')
    const shaFiles2 = await call('/api/swarms/' + activeSwarm.id + '/git/files?ref=' + headSha)
    check(shaFiles2.response.status === limits.httpOk, 'git sha files cached 200')
    check(nv.seenUrls.length === nvCallsAfterFirstSha, 'sha files served from edge cache')

    const shaRead = await call('/api/swarms/' + activeSwarm.id + '/git/read?ref=' + headSha + '&path=src/index.ts')
    check(shaRead.response.status === limits.httpOk, 'git sha read 200')
    check((shaRead.response.headers.get('cache-control') ?? '').includes('immutable'), 'sha read immutable header')

    const binRead = await call('/api/swarms/' + activeSwarm.id + '/git/read?ref=' + headSha + '&path=assets/logo.bin')
    check(binRead.response.status === limits.httpOk, 'git binary read 200')
    const binJson = JSON.parse(binRead.body) as { binary?: boolean; text?: string }
    check(binJson.binary === true && binJson.text === undefined, 'binary read marked binary without text')

    const shaDiff = await call('/api/swarms/' + activeSwarm.id + '/git/diff?ref=' + headSha)
    check(shaDiff.response.status === limits.httpOk, 'git sha diff 200')
    check((shaDiff.response.headers.get('cache-control') ?? '').includes('immutable'), 'sha diff immutable header')

    check(globalNvFetchCalls === 0, 'nanoversion binding', 'global fetch touched nanoversion ' + globalNvFetchCalls + ' times')

    const legacyLog = await call('/api/swarms/' + legacySwarm.id + '/git/log?ref=main')
    check(legacyLog.response.status === limits.httpOk, 'legacy snapshot log fallback 200')
    check(legacyLog.response.headers.get('x-swarms-backend') === 'snapshot', 'legacy snapshot header on log')
    check(!(legacyLog.response.headers.get('cache-control') ?? '').includes('immutable'), 'legacy snapshot never immutable')

    const legacyFiles = await call('/api/swarms/' + legacySwarm.id + '/git/files?ref=main')
    check(legacyFiles.response.status === limits.httpOk, 'legacy snapshot files fallback 200')
    check(legacyFiles.response.headers.get('x-swarms-backend') === 'snapshot', 'legacy snapshot header on files')

    const legacyRead = await call('/api/swarms/' + legacySwarm.id + '/git/read?ref=' + legacySwarm.commits[0]!.sha + '&path=README.md')
    check(legacyRead.response.status === limits.httpOk, 'legacy snapshot read fallback 200')
    check(legacyRead.response.headers.get('x-swarms-backend') === 'snapshot', 'legacy snapshot header on read')

    const legacyDiff = await call('/api/swarms/' + legacySwarm.id + '/git/diff?ref=' + legacySwarm.commits[0]!.sha)
    check(legacyDiff.response.status === limits.httpOk, 'legacy snapshot diff fallback 200')
    check(legacyDiff.response.headers.get('x-swarms-backend') === 'snapshot', 'legacy snapshot header on diff')

    const gitModes: FaultState['nvMode'][] = ['http500', 'http404', 'throw']
    const gitEndpoints = [
      '/api/swarms/' + activeSwarm.id + '/git/branches',
      '/api/swarms/' + activeSwarm.id + '/git/log?ref=main',
      '/api/swarms/' + activeSwarm.id + '/git/files?ref=main',
      '/api/swarms/' + activeSwarm.id + '/git/read?ref=main&path=README.md',
      '/api/swarms/' + activeSwarm.id + '/git/diff?ref=main',
    ]
    for (let step = 0; step < limits.gitFaultSteps; step++) {
      faults.nvMode = rand.pick(gitModes)
      const path = rand.pick(gitEndpoints)
      const { response } = await call(path)
      check(response.status !== limits.httpInternal, 'zero 500 under nanoversion faults', path + ' mode=' + faults.nvMode + ' -> ' + response.status)
    }
    faults.nvMode = 'ok'

    for (let step = 0; step < limits.doFaultSteps; step++) {
      const target = rand.pick(swarms)
      faults.doFailIds.add(target.id)
      const ssrSuffix = rand.pick(['', '/code', '/chat', '/results'])
      const route = '/s/' + target.id + ssrSuffix + '?fault=' + step
      const { response } = await call(route, { headers: { accept: 'text/html' } })
      check(response.status !== limits.httpInternal, 'zero 500 on ssr under do faults', route + ' -> ' + response.status)
      faults.doFailIds.delete(target.id)
    }

    ;(globalThis as Record<string, unknown>)['__websiteTigerstyleSsrThrow'] = true
    const degradedSsr = await call('/ideas?ssrFault=1', { headers: { accept: 'text/html' } })
    check(degradedSsr.response.status === limits.httpOk, 'ssr crash degrades cleanly to 200', String(degradedSsr.response.status))
    check(degradedSsr.body.includes('window.__SWARMS_BOOT__='), 'ssr crash preserves boot payload')
    ;(globalThis as Record<string, unknown>)['__websiteTigerstyleSsrThrow'] = false

    const wireUpgrades = [
      '/v1/swarms/live',
      '/api/swarms/live',
      '/v1/general/chat/live',
      '/api/general/chat/live',
      '/v1/swarms/' + activeSwarm.id + '/chat/live',
      '/api/swarms/' + activeSwarm.id + '/chat/live',
    ]
    for (const wirePath of wireUpgrades) {
      const wsRes = await call(wirePath, { headers: { upgrade: 'websocket' } })
      check(wsRes.response.status === limits.httpOk && wsRes.response.headers.get('x-swarms-wire') === 'upgraded', 'wire upgrade routed', wirePath)
      const plainRes = await call(wirePath)
      check(plainRes.response.status === limits.httpBadRequest, 'wire rejects non-ws with 400', wirePath + ' -> ' + plainRes.response.status)
    }
    const missingWire = await call('/v1/swarms/missing000000/chat/live', { headers: { upgrade: 'websocket' } })
    check(missingWire.response.status === limits.httpMissing, 'missing swarm wire returns 404', String(missingWire.response.status))

    const svgCard = await call('/x/card.svg?title=' + encodeURIComponent(xssPayloads()[0]!))
    check(svgCard.response.status === limits.httpOk, 'x card svg 200')
    check(svgCard.response.headers.get('x-content-type-options') === 'nosniff', 'x card nosniff')
    check(!svgCard.body.includes('<script>'), 'x card escapes xss')

    const page404 = await call('/404', { headers: { accept: 'text/html' } })
    check(page404.response.status !== limits.httpInternal, 'zero 500 on /404', String(page404.response.status))

    const malformedRoutes = [
      '/404/code',
      '/not/a/real/page',
      '/s/missing000000',
      '/s/missing000000/code',
      '/s/' + 'a'.repeat(limits.maxOversizedId),
      '/v1/swarms/missing000000',
      '/v1/swarms/bad!id',
      '/api/swarms/missing000000',
      '/api/swarms/' + activeSwarm.id + '/git/unknown',
      '/api/swarms/' + activeSwarm.id + '/git/read',
      '/api/does-not-exist',
      '/v1/does-not-exist',
      '/a/' + activeSwarm.id + '/../../etc/passwd',
      '/a/' + activeSwarm.id + '/report/sub/%2e%2e/%2e%2e/etc/passwd',
      '/a/' + activeSwarm.id + '/report/bad%00file.txt',
      '/a/bad!id/report/data.json',
    ]
    for (const route of malformedRoutes) {
      const { response } = await call(route, { headers: { accept: 'text/html' } })
      check(response.status !== limits.httpInternal, 'zero 500 on malformed route', route + ' -> ' + response.status)
      check(
        response.status === limits.httpMissing || response.status === limits.httpBadRequest || response.status === limits.httpForbidden,
        'malformed route returns 4xx',
        route + ' -> ' + response.status,
      )
    }

    const traversalInputs = [
      '../etc/passwd',
      '../../secret.txt',
      'a/../../etc/passwd',
      './../hidden',
      '/etc/passwd',
      'foo\0bar.txt',
      'a/b/c/d/e/f/g/h/i/j/k/l',
      '../',
      '..',
      'valid/../escape',
    ]
    for (let index = 0; index < limits.traversalBatch; index++) {
      const candidate = traversalInputs[index % traversalInputs.length]!
      check(artifactMod.path(candidate) === undefined, 'artifact path traversal blocked', candidate)
    }

    const redacted = trailMod.redact('https://user:pass@host.test ' + secrets.tempoKey + ' nch_abcdef123456')
    check(!redacted.includes('user:pass') && !redacted.includes(secrets.tempoKey) && !redacted.includes('nch_abcdef123456'), 'trail redacts credentials')

    for (let round = 0; round < limits.randomRouteRounds; round++) {
      const target = rand.pick(swarms)
      const pick = rand.pick([
        '/s/' + target.id,
        '/s/' + target.id + '/code',
        '/v1/swarms/' + target.id,
        '/api/swarms/' + target.id,
        '/v1/swarms',
        '/ideas',
        '/about',
        '/faq',
        '/me/ai',
        '/404',
        '/api/swarms/' + target.id + '/git/branches',
        '/api/swarms/' + target.id + '/git/files?ref=' + target.commits[0]!.sha,
      ])
      const { response } = await call(pick, { headers: { accept: 'text/html,application/json' } })
      check(response.status !== limits.httpInternal, 'randomized route zero 500', pick + ' -> ' + response.status)
    }

    const extraSheets = cssCanary.injectHover ? [{ content: '.canary-btn:hover { color: red; }', name: 'canary.css' }] : []
    const cssAudit = scanCssAndRoutes(extraSheets, pageMod.rendered)
    check(cssAudit.cssCount >= limits.cssFilesMin, 'css files scanned', String(cssAudit.cssCount))
    check(cssAudit.hoverViolations.length === 0, 'css hover guarded', cssAudit.hoverViolations.join('; '))
    check(cssAudit.brokenAssets.length === 0, 'css assets exist', cssAudit.brokenAssets.join('; '))
    check(cssAudit.unbalancedCss.length === 0, 'css braces balanced', cssAudit.unbalancedCss.join('; '))
    check(cssAudit.breakpointFiles.length > 0, 'css mobile breakpoints present')
    check(cssAudit.staticRouteCount >= limits.webRoutesMin, 'web static routes scanned', String(cssAudit.staticRouteCount))
    check(cssAudit.brokenRoutes.length === 0, 'web static routes valid', cssAudit.brokenRoutes.join('; '))

    check(globalFetchCalls >= 1, 'boundless models mocked without network')

    return { steps, violations }
  } finally {
    unpin()
    globalThis.fetch = previousFetch
    if (previousCaches === undefined) delete (globalThis as Record<string, unknown>)['caches']
    else (globalThis as Record<string, unknown>)['caches'] = previousCaches
    if (previousPair === undefined) delete (globalThis as Record<string, unknown>)['WebSocketRequestResponsePair']
    else (globalThis as Record<string, unknown>)['WebSocketRequestResponsePair'] = previousPair
    delete (globalThis as Record<string, unknown>)['__websiteTigerstyleSsrThrow']
  }
}

const canarySeeds = ['1', '2', '3']

function canary(name: string, flip: () => () => void, invariant: string): Canary {
  return { flip, invariant, name, scenario: 'website-tigerstyle', seeds: canarySeeds }
}

export const scenarios = {
  'website-tigerstyle': run,
}

export const canaries: Canary[] = [
  canary(
    'website.xss.boot',
    mutant(
      'website.xss.boot',
      'src/worker/Page.ts',
      "return JSON.stringify(value)\n    .replace(/</g, '\\\\u003c')\n    .replace(/\\u2028/g, '\\\\u2028')\n    .replace(/\\u2029/g, '\\\\u2029')",
      'return JSON.stringify(value)',
    ),
    'xss boot escape',
  ),
  canary(
    'website.xss.head',
    mutant(
      'website.xss.head',
      'src/worker/Page.ts',
      "return value.replace(/&/g, '&amp;').replace(/\"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')",
      'return value',
    ),
    'xss head escape',
  ),
  canary(
    'website.secret.gateway',
    mutant('website.secret.gateway', 'src/worker/Operations.ts', 'gateway: Site.home(env),', "gateway: 'https://gateway.tempo-dev.workers.dev',"),
    'no secret leak',
  ),
  canary(
    'website.secret.seed',
    mutant(
      'website.secret.seed',
      'src/worker/Operations.ts',
      '...(wallet ? { wallet } : {}),',
      "...(wallet ? { seed: (env as Record<string, unknown>)['SWARMS_WALLET_SEED'], wallet } : {}),",
    ),
    'no secret leak',
  ),
  canary(
    'website.cache.mutable',
    mutant('website.cache.mutable', 'src/worker/Code.ts', 'return !!ref && sha.test(ref)', 'return !!ref'),
    'immutable only on sha',
  ),
  canary(
    'website.path.traversal',
    mutant(
      'website.path.traversal',
      'src/shared/Artifact.ts',
      "return parts.length <= Limits.SharedArtifact.pathParts && parts.every((part) => segment.test(part) && part !== '..') ? parts.join('/') : undefined",
      "return parts.join('/')",
    ),
    'artifact path traversal blocked',
  ),
  canary(
    'website.nv.binding',
    mutant('website.nv.binding', 'src/worker/Nanoversion.ts', "const bound = guards.binding && 'NANOVERSION' in env && env.NANOVERSION", 'const bound = false'),
    'nanoversion binding',
  ),
  canary(
    'website.wallet.collision',
    mutant(
      'website.wallet.collision',
      'src/worker/Wallet.ts',
      "const first = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, encoder.encode('swarms:wallet:v1:' + isolated)))",
      "const first = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, encoder.encode('swarms:wallet:v1:fixed')))",
    ),
    'wallet unique per swarm',
  ),
  canary(
    'website.css.hover',
    () => {
      cssCanary.injectHover = true
      return () => {
        cssCanary.injectHover = false
      }
    },
    'css hover guarded',
  ),
]
