import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import * as Trail from '../../src/shared/Trail.ts'
import * as Nanoversion from '../../src/worker/Nanoversion.ts'

type Violation = { detail: string; invariant: string }

const limits = { steps: 600, violations: 20 }

function rng(...parts: string[]) {
  const digest = createHash('sha256').update(parts.join(':')).digest()
  let state = digest.readUInt32LE(0)
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    chance: (p: number) => next() < p,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T,
  }
}

function hex64(seed: string) {
  return createHash('sha256').update(seed).digest('hex')
}

async function nanoversion(seed: string) {
  const random = rng(seed, 'nanoversion')
  const violations: Violation[] = []
  const fail = (invariant: string, detail: string) => {
    if (violations.length < limits.violations) violations.push({ detail, invariant })
  }
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'cloudflare:workers'
        ? { shortCircuit: true, url: 'data:text/javascript,export const waitUntil = () => {}; export class DurableObject {}' }
        : next(specifier, context),
  })
  const Turns = (await import('../../src/worker/Turns.ts')) as typeof import('../../src/worker/Turns.ts')
  const savedFetch = globalThis.fetch
  let globalCalls = 0
  let bindingCalls = 0
  let refLookups = 0
  let steps = 0

  try {
    for (; steps < limits.steps; steps++) {
      const title = random.pick([
        'Port libyaml to safe Rust',
        'Solve P = NP',
        '!!!',
        'A very long swarm title that repeats words over and over again for testing',
      ])
      const idA = hex64(seed + ':a:' + steps).slice(0, 12)
      const idB = hex64(seed + ':b:' + steps).slice(0, 12)
      const nameA = Nanoversion.repoName(title, idA)
      const nameB = Nanoversion.repoName(title, idB)
      if (!Nanoversion.validName(nameA) || !Nanoversion.validName(nameB)) fail('valid repo name', 'invalid repo names: ' + nameA + ', ' + nameB)
      if (idA !== idB && nameA === nameB) fail('repo name unique', 'same repo name for distinct swarms: ' + nameA)

      const head = hex64(seed + ':head:' + steps)
      const feat = hex64(seed + ':feat:' + steps)
      const root = hex64(seed + ':root:' + steps)
      const dict = hex64(seed + ':dict:' + steps)
      const isBin = random.chance(0.4)
      const rawBytes = isBin ? Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]) : new TextEncoder().encode('hello ' + steps)

      const mockFetch = async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
        if (url.pathname === '/api/r/' + nameA + '/refs') {
          return Response.json({
            refs: [
              { id: head, name: 'main' },
              { id: feat, name: 'feat-1' },
              { id: dict, name: 'nv/dict' },
            ],
          })
        }
        if (url.pathname.startsWith('/api/r/' + nameA + '/ref/')) {
          refLookups++
          const refName = decodeURIComponent(url.pathname.slice(('/api/r/' + nameA + '/ref/').length))
          if (refName === 'main') return Response.json({ id: head, name: 'main' })
          if (refName === 'feat-1') return Response.json({ id: feat, name: 'feat-1' })
          return Response.json({ id: null, name: refName })
        }
        if (url.pathname === '/api/r/' + nameA + '/log/' + head) {
          return Response.json({
            entries: [{ author: 'swarm', files: 1, id: head, message: 'init ' + steps, parents: [], paths: [], time: 1700000000000 }],
            next: null,
          })
        }
        if (url.pathname === '/api/r/' + nameA + '/changeset/' + head) {
          return Response.json({ author: 'swarm', changes: [], id: head, message: 'init', parents: [], root, time: 1700000000000 })
        }
        if (url.pathname === '/api/r/' + nameA + '/paths/' + root) {
          return Response.json({ partial: [], paths: ['README.md', 'src/', 'src/lib.rs'] })
        }
        if (url.pathname === '/api/r/' + nameA + '/raw/' + head + '/README.md') {
          return new Response(rawBytes, { status: 200 })
        }
        if (url.pathname === '/api/r/' + nameA + '/diff/' + head) {
          return Response.json({
            changeset: { id: head, parents: [] },
            files: [{ kind: 'file', newBlob: head, newBytes: rawBytes.byteLength, oldBlob: null, oldBytes: null, path: 'README.md', status: 'added' }],
            truncated: false,
          })
        }
        return new Response('missing', { status: 404 })
      }

      globalCalls = 0
      bindingCalls = 0
      refLookups = 0
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        globalCalls++
        return mockFetch(input)
      }) as typeof fetch

      const env = {
        NANOVERSION: {
          fetch: async (request: Request) => {
            bindingCalls++
            return mockFetch(request)
          },
        },
        NANOVERSION_URL: 'https://nanoversion.nanocode.xyz',
      } as unknown as Cloudflare.Env

      const listedRefs = await Nanoversion.refs(env, nameA)
      if (globalCalls > 0 || bindingCalls === 0) fail('service binding', 'expected NANOVERSION binding, got global=' + globalCalls + ' binding=' + bindingCalls)
      if (!listedRefs) {
        fail('refs missing', 'expected refs array')
      } else {
        if (listedRefs.some((item) => item.name.startsWith('nv/'))) fail('internal refs hidden', 'leaked internal ref: ' + JSON.stringify(listedRefs))
        if (listedRefs.length !== 2) fail('refs count', 'expected 2 refs, got ' + listedRefs.length)
      }

      const beforeLookups = refLookups
      const commits = await Nanoversion.log(env, nameA, head, 10)
      if (refLookups !== beforeLookups) fail('hash direct', '64-hex hash triggered ref lookup')
      if (!commits || commits.length !== 1 || commits[0]!.sha !== head) fail('log adapt', 'unexpected commits: ' + JSON.stringify(commits))

      const fileList = await Nanoversion.files(env, nameA, head)
      if (
        !isDeepStrictEqual(fileList, [
          { path: 'README.md', type: 'blob' },
          { path: 'src/lib.rs', type: 'blob' },
        ])
      )
        fail('files filter', 'unexpected files: ' + JSON.stringify(fileList))

      const readFile = await Nanoversion.read(env, nameA, 'README.md', head)
      if (isBin && (!readFile?.binary || readFile.text !== undefined)) fail('binary safe', 'binary blob exposed text: ' + JSON.stringify(readFile))
      if (!isBin && (readFile?.binary || readFile?.text !== 'hello ' + steps)) fail('utf8 read', 'utf8 mismatch: ' + JSON.stringify(readFile))

      const prompt = Turns.repoed({ name: nameA, state: 'none' }, 0n, 'https://nanoversion.nanocode.xyz')
      if (!prompt.includes('/api/r/' + nameA + '/write') || prompt.includes('git_create({')) fail('prompt nanoversion', 'unexpected repo prompt: ' + prompt)

      const narrated = Trail.named({
        detail: JSON.stringify({ url: 'https://nanoversion.nanocode.xyz/api/r/' + nameA + '/write' }),
        text: 'Called fetch',
      })
      if (narrated !== 'Committed to nanoversion') fail('trail narrate', 'got ' + narrated)
    }
  } finally {
    globalThis.fetch = savedFetch
  }

  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<{ steps: number; violations: Violation[] }>> = { nanoversion }

function flag(key: keyof typeof Nanoversion.guards) {
  return () => {
    Nanoversion.guards[key] = false
    return () => {
      Nanoversion.guards[key] = true
    }
  }
}

export const canaries = [
  { flip: flag('repoName'), invariant: 'repo name unique', name: 'nanoversion.repoName', scenario: 'nanoversion', seeds: ['1', '2', '3'] },
  { flip: flag('binding'), invariant: 'service binding', name: 'nanoversion.binding', scenario: 'nanoversion', seeds: ['1', '2', '3'] },
  { flip: flag('internal'), invariant: 'internal refs hidden', name: 'nanoversion.internal', scenario: 'nanoversion', seeds: ['1', '2', '3'] },
  { flip: flag('hash'), invariant: 'hash direct', name: 'nanoversion.hash', scenario: 'nanoversion', seeds: ['1', '2', '3'] },
  { flip: flag('utf8'), invariant: 'binary safe', name: 'nanoversion.utf8', scenario: 'nanoversion', seeds: ['1', '2', '3'] },
]
