import type { Snapshot } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import type * as Progress from '../shared/Progress.ts'
import { redact } from '../shared/Trail.ts'
import * as Follow from './Follow.ts'
import * as Runtime from './Runtime.ts'
import * as Nanoversion from './Nanoversion.ts'
import * as Store from './Store.ts'
import type { Swarm } from './Swarm.ts'

export type Graph = {
  at: number
  branches: { name: string; sha: string | null }[]
  logs: Record<string, Progress.Commit[]>
  main: Progress.Commit[]
  name: string
  trunk: string
}

const lookMs = Limits.Repo.lookMs

export const snapshotMs = Limits.Repo.snapshotMs

const snapshotFiles = Limits.Repo.snapshotFiles

const snapshotText = Limits.Repo.snapshotText

function slug(title: string, id: string) {
  return Nanoversion.repoName(title, id)
}

export async function gatewayWallet(self: Swarm) {
  const held = self.kv.get<string>('owner')
  if (held) return held
  const owner = await Runtime.wallet(self.env)
  if (owner) self.kv.put('owner', owner)
  return owner
}

export async function located(self: Swarm, row: Store.Row): Promise<{ name: string; state: 'none' | 'ready' }> {
  const ready = self.kv.get<string>('repo')
  if (ready) {
    if (row.repo !== ready) await Store.update(self.env, row.id, { repo: ready })
    return { name: ready, state: 'ready' }
  }
  const candidate = row.repo || slug(row.title, row.id)
  const looked = self.kv.get<number>('repoAt') ?? 0
  if (!row.repo && looked && !Follow.cued(self, 'git', looked) && Date.now() - looked < lookMs) return { name: candidate, state: 'none' }
  self.kv.put('repoAt', Date.now())
  const listed = await Nanoversion.refs(self.env, candidate)
  const found = listed && listed.length > 0 ? candidate : undefined
  if (!found) return { name: candidate, state: 'none' }
  await Store.update(self.env, row.id, { repo: found })
  self.kv.put('repo', found)
  self.log('status', `The swarm's code now lives in its public repository ${found}, which its page shows.`)
  self.changed('detail', 'code')
  return { name: found, state: 'ready' }
}

export async function watch(self: Swarm, row: Store.Row) {
  const repo = await located(self, row)
  if (repo.state !== 'ready') return
  if (stale(self, repo.name)) await graph(self, row.id, repo.name).catch((error: unknown) => console.error('Reading the branches failed', error))
  const had = self.kv.get<string>('seen') ?? null
  const fresh = await pushed(self, row.id, repo.name, had)
  if (!fresh[0]) return
  saw(self, fresh[0].sha)
  await snapshot(self, row.id, repo.name).catch((error: unknown) => console.error('Reading the repository failed', error))
  self.changed('code')
  if (!had) return
  for (const commit of [...fresh].reverse()) {
    const first = redact(commit.message.split('\n')[0] ?? '')
    self.log('status', `Pushed ${commit.sha.slice(0, Limits.SharedTree.shortSha)} to ${repo.name}: ${first}`)
  }
}

export async function snapshot(self: Swarm, _swarm: string, name: string, snapping?: string) {
  try {
    const [branches, commits, listed] = await Promise.all([
      Nanoversion.refs(self.env, name),
      Nanoversion.log(self.env, name, 'main', Limits.Repo.historyMost),
      Nanoversion.files(self.env, name, 'main'),
    ])
    if (!commits || !listed) return undefined
    const files = listed
      .filter((entry) => entry.type === 'blob')
      .map((entry) => entry.path)
      .slice(0, snapshotFiles)
    const path = files.find((file) => /^readme(\.md|\.txt)?$/i.test(file))
    const head = commits[0]
    const [readme, diff] = await Promise.all([
      head && path ? Nanoversion.read(self.env, name, path, head.sha) : undefined,
      head ? Nanoversion.diff(self.env, name, head.sha) : undefined,
    ])
    const snap: Snapshot = {
      at: Date.now(),
      ...(branches ? { branches } : {}),
      commits: commits.map((commit) => ({ ...commit, message: redact(commit.message) })),
      diff:
        diff && diff.reduce((total, change) => total + change.patch.length, 0) <= snapshotText * 2
          ? diff.map((change) => ({ ...change, patch: redact(change.patch) }))
          : null,
      files,
      name,
      readme: path && readme?.text !== undefined && readme.text.length <= snapshotText ? { path, text: redact(readme.text) } : null,
    }
    self.kv.put('snapshot', snap)
    return snap
  } finally {
    if (snapping) await self.board.release('snapping', snapping)
  }
}

export const graphMs = Limits.Repo.graphMs

const graphBranches = Limits.Repo.graphBranches

const trunkCommits = Limits.Repo.trunkCommits

const branchCommits = Limits.Repo.branchCommits

const trunkText = Limits.Repo.trunkText

const branchText = Limits.Repo.branchText

export function stale(self: Swarm, name: string) {
  const known = self.kv.get<Graph>('graph')
  if (known && known.name === name && Date.now() - known.at < graphMs) return false
  return Date.now() - (self.kv.get<number>('graphing') ?? 0) > graphMs
}

function trimmed(commit: Nanoversion.Commit, most: number): Progress.Commit {
  return {
    date: commit.date,
    message: redact(commit.message.slice(0, most)),
    parents: commit.parents,
    sha: commit.sha,
  }
}

export async function graph(self: Swarm, _swarm: string, name: string) {
  self.kv.put('graphing', Date.now())
  const listed = await Nanoversion.refs(self.env, name)
  if (!listed?.length) {
    self.kv.delete('graphing')
    return undefined
  }
  const branches = listed.slice(0, graphBranches)
  const trunk = (branches.find((branch) => branch.name === 'main' || branch.name === 'master') ?? branches[0])!
  const head = trunk.sha
  const main = !head ? [] : (await Nanoversion.log(self.env, name, head, trunkCommits))?.map((commit) => trimmed(commit, trunkText))
  if (!main) {
    self.kv.delete('graphing')
    return undefined
  }
  const onMain = new Set(main.map((commit) => commit.sha))
  const others = branches.filter((branch) => branch.name !== trunk.name && branch.sha && !onMain.has(branch.sha))
  const read = await Promise.all(
    others.map(async (branch) => {
      const log = await Nanoversion.log(self.env, name, branch.sha, branchCommits)
      const fork = log ? log.findIndex((commit) => onMain.has(commit.sha)) : -1
      const sliced = !log ? [] : fork < 0 ? log : log.slice(0, fork + 1)
      return [branch.name, sliced.map((commit) => trimmed(commit, branchText))] as const
    }),
  )
  const logs: Record<string, Progress.Commit[]> = Object.fromEntries(read)
  const found: Graph = { at: Date.now(), branches: others, logs, main, name, trunk: trunk.name }
  self.kv.put('graph', found)
  self.kv.delete('graphing')
  return found
}

export async function history(self: Swarm, _swarm: string, name: string, limit: number) {
  return (await Nanoversion.log(self.env, name, 'main', limit)) ?? []
}

export async function head(self: Swarm, swarm: string, name: string) {
  return (await history(self, swarm, name, 1))[0]?.sha ?? null
}

export async function pushed(self: Swarm, swarm: string, name: string, base: string | null) {
  const commits = await history(self, swarm, name, Limits.Repo.historyMost)
  const at = base ? commits.findIndex((commit) => commit.sha === base) : -1
  return at >= 0 ? commits.slice(0, at) : commits
}

export function saw(self: Swarm, sha: string) {
  self.kv.put('seen', sha)
  self.kv.put('seenAt', Date.now())
}
