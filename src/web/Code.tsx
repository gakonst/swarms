import type { FileTreeOptions, FileTreeSsrPayload } from '@pierre/trees'
import { FileTree, useFileTree } from '@pierre/trees/react'
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Code as Repo, Snapshot, Unavailable } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import * as Site from '../shared/Site.ts'
import * as Api from './api.ts'
import { Capped } from './capped.ts'
import './code.css'
import { ago } from './format.ts'
import { message, useMedia, useNow } from './hooks.ts'
import { Markdown } from './Markdown.tsx'
import { useRead } from './read.ts'
import { navigate, useQuery } from './router.tsx'
import * as Wire from './wire.ts'

type Commit = Snapshot['commits'][number]

type Branch = { name: string; sha: string }

type DiffFile = NonNullable<Snapshot['diff']>[number]

type Tree = { branches?: Branch[]; commits: Commit[]; diff?: DiffFile[] | null; files: string[]; readme: { path: string; text: string } | null }

type Preload = (options: FileTreeOptions & { id: string }) => FileTreeSsrPayload

const File = import.meta.env.SSR ? null : lazy(() => import('@pierre/diffs/react').then((module) => ({ default: module.File })))

const theme = { disableFileHeader: true, theme: 'pierre-light' } as const

const treeUnsafeCss = "[data-type='item'][data-item-selected='true']{font-weight:500;box-shadow:inset 2px 0 0 var(--trees-fg);}"

const kept = new Capped<string, Promise<{ size: number; text?: string }>>(Limits.WebCache.filesMost)

const prose = /\.(md|markdown)$/i

const sourceFile = /\.(tsx?|jsx?|py|rs|go|lean|c|cc|cpp|h|hpp|java|rb|sh|sql|json|toml|ya?ml|txt|tex|css|html)$/i

let preload: Preload | undefined

class Unpaid extends Error {}

export function preloads(next: Preload) {
  preload = next
}

function local(swarm: string) {
  return '/api/swarms/' + encodeURIComponent(swarm) + '/git'
}

export type CloneMode = 'nanoversion' | 'git'

export type CloneCommands = {
  defaultMode: CloneMode
  git: string
  install: string
  nanoversion: boolean
  nv: string
  web: string
}

export function isNanoversion(repo: Pick<Repo, 'backend' | 'clone' | 'url'>) {
  if (repo.backend === 'git') return false
  return repo.backend === 'nanoversion' || repo.clone.startsWith(Site.nanoversion) || !!repo.url
}

export function repoBase(repo: Pick<Repo, 'backend' | 'clone' | 'name' | 'url'>) {
  return (repo.url || (isNanoversion(repo) ? repo.clone : Site.nanoversion + '/' + encodeURIComponent(repo.name))).replace(/\/+$/, '').replace(/\.git$/, '')
}

export function cloneCommands(repo: Pick<Repo, 'backend' | 'clone' | 'name' | 'url'>): CloneCommands {
  const nanoversion = isNanoversion(repo)
  const web = repoBase(repo)
  return {
    defaultMode: nanoversion ? 'nanoversion' : 'git',
    git: nanoversion ? 'git clone ' + web + '.git' : 'git clone ' + repo.clone,
    install: 'curl -fsSL ' + Site.nanoversionInstall + ' | sh',
    nanoversion,
    nv: 'nv clone ' + web + ' ' + repo.name,
    web,
  }
}

function encodePath(path: string) {
  return path
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
}

async function fetched<value>(url: string): Promise<value> {
  if (Api.fixture) return import('./fixtures.ts').then((fixtures) => fixtures.git(url) as Promise<value>)
  const response = await fetch(Site.at(url), { signal: AbortSignal.timeout(Limits.Client.codeReadMs) })
  const data = (await response.json().catch(() => undefined)) as value | undefined
  if (!response.ok || !data)
    throw new Error(response.status === Limits.Http.missing ? 'Not found.' : "The code can't be read right now. Try again in a minute.")
  const told = data as Partial<Unavailable>
  if (told.state === 'unavailable' && typeof told.message === 'string') throw new Unpaid(told.message)
  return data
}

function source(swarm: string, path: string, sha: string) {
  const url = local(swarm) + '/read?path=' + encodeURIComponent(path) + '&ref=' + sha
  const known = kept.get(url)
  if (known) return known
  const pending = fetched<{ size: number; text?: string }>(url)
  pending.catch(() => kept.delete(url))
  kept.set(url, pending)
  return pending
}

function pathDepth(path: string) {
  return path.split('/').length
}

function readme(paths: readonly string[]) {
  const top = paths.filter((path) => !path.includes('/'))
  return top.find((path) => /^readme\.md$/i.test(path)) ?? top.find((path) => /^readme(\.[a-z]+)?$/i.test(path))
}

function pickDefaultFile(tree: Pick<Tree, 'diff' | 'files' | 'readme'>) {
  const paths = tree.files
  if (!paths.length) return undefined
  const fileSet = new Set(paths)
  const rootReadme = readme(paths)
  if (rootReadme) return rootReadme
  if (tree.readme && fileSet.has(tree.readme.path)) return tree.readme.path
  const diffPaths = new Set((tree.diff ?? []).map((item) => item.path))
  const nestedReadmes = paths
    .filter((path) => /(?:^|\/)readme\.(md|markdown)$/i.test(path))
    .sort((a, b) => {
      const depthDiff = pathDepth(a) - pathDepth(b)
      if (depthDiff !== 0) return depthDiff
      const aFresh = diffPaths.has(a) ? 0 : 1
      const bFresh = diffPaths.has(b) ? 0 : 1
      if (aFresh !== bFresh) return aFresh - bFresh
      return b.localeCompare(a, undefined, { numeric: true })
    })
  if (nestedReadmes[0]) return nestedReadmes[0]
  const fromDiff = (tree.diff ?? []).find((item) => fileSet.has(item.path))?.path
  if (fromDiff) return fromDiff
  const markdownFiles = paths.filter((path) => prose.test(path)).sort((a, b) => pathDepth(a) - pathDepth(b) || a.localeCompare(b))
  if (markdownFiles[0]) return markdownFiles[0]
  const sourceFiles = paths.filter((path) => sourceFile.test(path)).sort((a, b) => pathDepth(a) - pathDepth(b) || a.localeCompare(b))
  if (sourceFiles[0]) return sourceFiles[0]
  return paths[0]
}

function ancestorDirs(path: string | undefined) {
  if (!path || !path.includes('/')) return []
  const parts = path.split('/')
  const dirs: string[] = []
  let current = ''
  for (let index = 0; index < parts.length - 1; index++) {
    current = current ? current + '/' + parts[index] : parts[index]!
    dirs.push(current)
  }
  return dirs
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return bytes.toLocaleString('en-US') + ' B'
  const kb = bytes / 1024
  if (kb < 1024) return (kb < Limits.Web.tenths ? kb.toFixed(1) : String(Math.round(kb))) + ' KB'
  return (kb / 1024).toFixed(1) + ' MB'
}

function countLines(text: string) {
  if (!text) return 0
  const lines = text.split('\n')
  return lines.at(-1) === '' ? lines.length - 1 : lines.length
}

function Copy(props: { label?: string; text: string }) {
  const [done, setDone] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timer.current), [])

  return (
    <button
      aria-label={props.label ? (done ? 'Copied ' + props.label : 'Copy ' + props.label) : undefined}
      className="repo-copy"
      data-copied={done || undefined}
      onClick={() =>
        void navigator.clipboard
          ?.writeText(props.text)
          .then(() => {
            setDone(true)
            clearTimeout(timer.current)
            timer.current = setTimeout(() => setDone(false), Limits.Client.copiedMs)
          })
          .catch(() => undefined)
      }
      type="button"
    >
      {done ? 'Copied' : 'Copy'}
    </button>
  )
}

function CloneCommand(props: { command: string; label: string }) {
  return (
    <div className="repo-clone-row">
      <span className="repo-clone-label">{props.label}</span>
      <div className="repo-clone-cmd">
        <code title={props.command}>{props.command}</code>
        <Copy key={props.command} label={props.label} text={props.command} />
      </div>
    </div>
  )
}

function CloneMenu(props: { commands: CloneCommands }) {
  const commands = props.commands
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<CloneMode>(commands.defaultMode)
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()

  useEffect(() => {
    setOpen(false)
    setMode(commands.defaultMode)
  }, [commands.defaultMode, commands.git, commands.nv])

  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus()
    }
    addEventListener('pointerdown', away)
    addEventListener('keydown', escape)
    return () => {
      removeEventListener('pointerdown', away)
      removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <div className="repo-clone" ref={wrap}>
      <button
        aria-controls={menuId}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="repo-clone-trigger"
        onClick={() => setOpen((was) => !was)}
        ref={trigger}
        type="button"
      >
        <span>Clone</span>
        <span aria-hidden="true" className="repo-clone-caret">
          ▾
        </span>
      </button>
      {open && (
        <div aria-label="Clone repository" className="repo-clone-menu" id={menuId} role="dialog">
          {commands.nanoversion && (
            <div aria-label="Clone tool" className="repo-clone-tabs" role="tablist">
              <button
                aria-selected={mode === 'nanoversion'}
                className={mode === 'nanoversion' ? 'repo-clone-tab is-active' : 'repo-clone-tab'}
                onClick={() => setMode('nanoversion')}
                role="tab"
                type="button"
              >
                nanoversion
              </button>
              <button
                aria-selected={mode === 'git'}
                className={mode === 'git' ? 'repo-clone-tab is-active' : 'repo-clone-tab'}
                onClick={() => setMode('git')}
                role="tab"
                type="button"
              >
                git
              </button>
            </div>
          )}
          <div className="repo-clone-body" role="tabpanel">
            {mode === 'nanoversion' && commands.nanoversion ? (
              <>
                <CloneCommand command={commands.nv} label="Clone repository" />
                <CloneCommand command={commands.install} label="Install nanoversion" />
              </>
            ) : (
              <CloneCommand command={commands.git} label="Clone with git (read-only)" />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function BranchMenu(props: { branch: string; branches: readonly Branch[]; nv: boolean; onSelect: (name: string) => void; webRoot: string }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()

  useEffect(() => {
    setOpen(false)
  }, [props.branch])

  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus()
    }
    addEventListener('pointerdown', away)
    addEventListener('keydown', escape)
    return () => {
      removeEventListener('pointerdown', away)
      removeEventListener('keydown', escape)
    }
  }, [open])

  if (props.branches.length <= 1 && props.branches[0]?.name === props.branch)
    return (
      <span className="repo-branch-badge" title={'Branch: ' + props.branch}>
        <span aria-hidden="true" className="repo-branch-icon">
          ⎇
        </span>
        <span>{props.branch}</span>
      </span>
    )

  return (
    <div className="repo-branch-wrap" ref={wrap}>
      <button
        aria-controls={menuId}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="repo-branch-trigger"
        onClick={() => setOpen((was) => !was)}
        ref={trigger}
        type="button"
      >
        <span aria-hidden="true" className="repo-branch-icon">
          ⎇
        </span>
        <span>{props.branch}</span>
        <span aria-hidden="true" className="repo-branch-caret">
          ▾
        </span>
      </button>
      {open && (
        <div aria-label="Switch branch" className="repo-branch-menu" id={menuId} role="listbox">
          {props.branches.map((item) => {
            const active = item.name === props.branch
            return (
              <button
                aria-selected={active}
                className={active ? 'repo-branch-option is-active' : 'repo-branch-option'}
                key={item.name}
                onClick={() => {
                  setOpen(false)
                  props.onSelect(item.name)
                }}
                role="option"
                type="button"
              >
                <span>{item.name}</span>
                {active && (
                  <span aria-hidden="true" className="repo-branch-check">
                    ✓
                  </span>
                )}
              </button>
            )
          })}
          {props.nv && (
            <a className="repo-branch-refs" href={props.webRoot + '/refs'} rel="noreferrer" target="_blank">
              All refs on nanoversion ↗
            </a>
          )}
        </div>
      )}
    </div>
  )
}

function Files(props: { files: readonly string[]; id: string; onOpen: (path: string) => void; open: string | undefined }) {
  const initialExpanded = ancestorDirs(props.open)
  const options: FileTreeOptions & { id: string } = {
    flattenEmptyDirectories: true,
    id: props.id,
    ...(initialExpanded.length ? { initialExpandedPaths: initialExpanded } : {}),
    initialExpansion: 1,
    ...(props.open ? { initialSelectedPaths: [props.open] } : {}),
    initialVisibleRowCount: Limits.WebCode.rowsShown,
    paths: props.files,
    unsafeCSS: treeUnsafeCss,
  }
  const [preloaded] = useState(() =>
    typeof document === 'undefined' ? preload?.(options) : document.getElementById(props.id)?.shadowRoot ? { id: props.id, shadowHtml: '' } : undefined,
  )
  const syncing = useRef(false)
  const files = useMemo(() => new Set(props.files), [props.files])
  const latest = useRef({ files, onOpen: props.onOpen })
  latest.current = { files, onOpen: props.onOpen }
  const { model } = useFileTree({
    ...options,
    onSelectionChange: (paths) => {
      if (syncing.current) return
      const path = paths.at(-1)
      if (path && latest.current.files.has(path)) latest.current.onOpen(path)
    },
  })
  const shown = useRef(props.files)

  useEffect(() => {
    if (shown.current === props.files) return
    shown.current = props.files
    model.resetPaths(props.files)
  }, [model, props.files])

  useEffect(() => {
    syncing.current = true
    try {
      for (const dir of ancestorDirs(props.open)) {
        const handle = model.getItem(dir)
        if (handle && 'expand' in handle && !handle.isExpanded()) handle.expand()
      }
      for (const path of model.getSelectedPaths()) if (path !== props.open) model.getItem(path)?.deselect()
      if (props.open && !model.getItem(props.open)?.isSelected()) model.getItem(props.open)?.select()
    } finally {
      syncing.current = false
    }
  }, [model, props.files, props.open])

  return <FileTree className="repo-tree" model={model} {...(preloaded ? { preloadedData: preloaded } : {})} />
}

function Source({ file }: { file: { cacheKey: string; contents: string; name: string } }) {
  const narrow = useMedia('(max-width: 799px)')
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const plain = <pre className="repo-plain">{file.contents}</pre>
  if (!File || !mounted) return plain
  return (
    <Suspense fallback={plain}>
      <File className="repo-source" file={file} options={narrow ? { ...theme, overflow: 'wrap' } : theme} />
    </Suspense>
  )
}

function Viewer(props: {
  branch: string
  drawerOpen: boolean
  fileCount: number
  nv: boolean
  onToggleDrawer: () => void
  path: string
  preset?: string | undefined
  sha: string
  swarm: string
  webRoot: string
}) {
  const preset = useMemo(
    () => (props.preset === undefined ? undefined : { size: new TextEncoder().encode(props.preset).length, text: props.preset }),
    [props.preset],
  )
  const [attempt, retry] = useState(0)
  const read = useRead(props.swarm + ':' + props.sha + ':' + props.path + ':' + attempt, () => source(props.swarm, props.path, props.sha), preset)
  const value = read.at === 'ready' ? read.value : undefined

  const file = useMemo(
    () => (value?.text === undefined ? undefined : { cacheKey: props.sha + ':' + props.path, contents: value.text, name: props.path }),
    [props.path, props.sha, value],
  )
  const lines = useMemo(() => (file ? countLines(file.contents) : undefined), [file])
  const parts = props.path.split('/')

  return (
    <>
      <div className="repo-file-bar">
        <div className="repo-file-bar-left">
          <button aria-expanded={props.drawerOpen} className="repo-drawer-btn" onClick={props.onToggleDrawer} type="button">
            <span>Files ({props.fileCount})</span>
            <span aria-hidden="true">{props.drawerOpen ? '▴' : '▾'}</span>
          </button>
          <div className="repo-file-path" title={props.path}>
            {parts.length > 1 && (
              <>
                <span>{parts.slice(0, -1).join('/')}</span>
                <i aria-hidden="true">/</i>
              </>
            )}
            <b>{parts.at(-1)}</b>
          </div>
        </div>
        <div className="repo-file-meta">
          {lines !== undefined && (
            <span className="repo-file-stat">
              {lines.toLocaleString('en-US')} {lines === 1 ? 'line' : 'lines'}
            </span>
          )}
          {value && <span className="repo-file-stat">{formatBytes(value.size)}</span>}
          {file && <Copy key={props.sha + ':' + props.path} label={props.path} text={file.contents} />}
          {props.nv && (
            <a
              aria-label={'Open ' + props.path + ' on nanoversion'}
              className="repo-blob-link"
              href={props.webRoot + '/blob/' + encodeURIComponent(props.branch) + '/' + encodePath(props.path)}
              rel="noreferrer"
              target="_blank"
              title="Open on nanoversion"
            >
              ↗
            </a>
          )}
        </div>
      </div>
      {read.at === 'failed' ? (
        <p className="repo-quiet">
          {read.why}{' '}
          <button type="button" className="repo-again" onClick={() => retry(attempt + 1)}>
            Try again
          </button>
        </p>
      ) : read.at === 'loading' ? (
        <p className="repo-quiet" aria-busy="true">
          Opening {props.path}…
        </p>
      ) : !file ? (
        <p className="repo-quiet">
          {props.path} is a binary file ({formatBytes(read.value.size)}).
        </p>
      ) : prose.test(props.path) ? (
        <article className="repo-readme" aria-label={props.path}>
          <Markdown text={file.contents} />
        </article>
      ) : (
        <div className="repo-file">
          <Source file={file} />
        </div>
      )}
    </>
  )
}

function PatchLines(props: { patch: string }) {
  if (!props.patch) return <p className="repo-quiet">Binary or empty change.</p>
  return (
    <pre className="repo-patch">
      {props.patch.split('\n').map((row, index) => {
        const tone =
          row.startsWith('+') && !row.startsWith('+++') ? 'add' : row.startsWith('-') && !row.startsWith('---') ? 'del' : row.startsWith('@@') ? 'hunk' : 'ctx'
        return (
          <span className={'repo-line repo-line-' + tone} key={index}>
            {row}
            {'\n'}
          </span>
        )
      })}
    </pre>
  )
}

function Diff(props: { cache: Capped<string, Promise<DiffFile[]>>; preset: Tree['diff']; sha: string; swarm: string }) {
  const [attempt, retry] = useState(0)
  const url = local(props.swarm) + '/diff?ref=' + encodeURIComponent(props.sha)
  const read = useRead(
    url + ':' + attempt,
    () => {
      const known = props.cache.get(url)
      if (known) return known
      const pending = fetched<{ files: DiffFile[] }>(url).then((body) => body.files)
      props.cache.set(url, pending)
      pending.then(
        (files) => {
          if (files.reduce((bytes, file) => bytes + file.patch.length, 0) > Limits.Repo.snapshotText) props.cache.delete(url)
        },
        () => props.cache.delete(url),
      )
      return pending
    },
    props.preset ?? undefined,
  )
  if (read.at === 'loading') return <p className="repo-quiet">Loading diff…</p>
  if (read.at === 'failed')
    return (
      <p className="repo-quiet">
        {read.why}{' '}
        <button type="button" className="repo-again" onClick={() => retry(attempt + 1)}>
          Try again
        </button>
      </p>
    )
  if (!read.value.length) return <p className="repo-quiet">No file changes in this commit.</p>
  return (
    <>
      {read.value.map((item) => (
        <article className="repo-diff-file" key={item.path}>
          <header className="repo-diff-file-head">
            <span>{item.path}</span>
            <span className="repo-diff-stats">
              {item.state && <em>{item.state}</em>}
              {item.additions > 0 && <b className="repo-stat-add">+{item.additions}</b>}
              {item.deletions > 0 && <b className="repo-stat-del">-{item.deletions}</b>}
            </span>
          </header>
          <PatchLines patch={item.patch} />
        </article>
      ))}
    </>
  )
}

function choose(change: { branch?: string; commit?: string | null; file?: string }) {
  const url = new URL(location.href)
  if (change.file) url.searchParams.delete('path')
  for (const [name, value] of Object.entries(change)) {
    if (value === null || (name === 'branch' && value === 'main')) url.searchParams.delete(name)
    else url.searchParams.set(name, value)
  }
  navigate(Site.strip(url.pathname) + url.search, { keep: true })
}

export function Code(props: { repo: Repo | null; swarm: string }) {
  const swarm = props.swarm
  const repo = props.repo
  const now = useNow(Limits.Clock.minuteMs)
  const file = useQuery('file')
  const path = useQuery('path')
  const queryPath = file ?? path
  const branch = useQuery('branch') || 'main'
  const selectedCommit = useQuery('commit')
  const tab = selectedCommit === null ? 'files' : 'commits'
  const [branches, setBranches] = useState<Branch[]>(() => Api.coded(swarm)?.branches?.slice(0, Limits.WebCode.branchesMost) ?? [])
  const [loaded, setTree] = useState<{ branch: string; error?: string; unavailable?: string; value?: Tree }>(() => {
    const known = Api.coded(swarm)
    return known && known.name === repo?.name ? { branch: 'main', value: known } : { branch }
  })
  const tree: typeof loaded = loaded.branch === branch ? loaded : { branch }
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [stirs, setStirs] = useState(0)
  Wire.useWire(swarm, 'room', (signal) => {
    if (Wire.stirred(signal, 'code')) setStirs((count) => count + 1)
  })

  useEffect(() => {
    setDrawerOpen(false)
  }, [swarm, repo?.name, branch, queryPath, tab])

  useEffect(() => {
    if (!repo || Api.fixture) return
    let alive = true
    void fetched<{ branches?: Branch[] }>(local(swarm) + '/branches')
      .then((body) => {
        if (alive && Array.isArray(body.branches)) setBranches(body.branches.slice(0, Limits.WebCode.branchesMost))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [swarm, repo?.name, stirs])

  useEffect(() => {
    if (!repo) return
    let alive = true
    const direct = async (): Promise<Tree> => {
      const [log, files] = await Promise.all([
        fetched<{ commits: Commit[] }>(local(swarm) + '/log?ref=' + encodeURIComponent(branch) + '&limit=' + Limits.WebCode.commitsMost),
        fetched<{ files: { path: string; type: string }[] }>(local(swarm) + '/files?ref=' + encodeURIComponent(branch)),
      ])
      const paths = files.files.filter((file) => file.type !== 'tree').map((file) => file.path)
      return { commits: log.commits, files: paths, readme: null }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The code can't be read right now. Try again in a minute.")), Limits.Client.codeReadMs)
    })
    const read =
      branch === 'main'
        ? Api.code(swarm, stirs > 0)
            .catch(() => null)
            .then((snapshot) => {
              if (alive && snapshot?.name === repo.name && snapshot.branches?.length) setBranches(snapshot.branches.slice(0, Limits.WebCode.branchesMost))
              return snapshot && snapshot.name === repo.name ? snapshot : direct()
            })
        : direct()
    Promise.race([read, late])
      .finally(() => clearTimeout(timer))
      .then(
        (value) => alive && setTree({ branch, value }),
        (error: unknown) =>
          alive &&
          setTree((known) =>
            known.value && known.branch === branch
              ? known
              : error instanceof Unpaid
                ? { branch, unavailable: error.message }
                : { branch, error: message(error) },
          ),
      )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [swarm, repo?.name, branch, stirs])

  const value = tree.value
  const head = value?.commits[0]
  const activeCommit = !selectedCommit
    ? head?.sha
    : /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(selectedCommit) || value?.commits.some((commit) => commit.sha === selectedCommit)
      ? selectedCommit
      : undefined
  const defaultFile = useMemo(() => (value ? pickDefaultFile(value) : undefined), [value])
  const urlFile = queryPath && value?.files.includes(queryPath) ? queryPath : undefined
  const open = urlFile ?? defaultFile
  const diffs = useMemo(() => new Capped<string, Promise<DiffFile[]>>(Limits.WebCode.commitsMost), [swarm, repo?.name])

  if (!repo)
    return (
      <div className="repo">
        <p className="repo-empty">The code shows up here once the AI saves its first version.</p>
      </div>
    )

  const commands = cloneCommands(repo)
  const nv = commands.nanoversion
  const webRoot = commands.web
  const branchList = branches.some((item) => item.name === 'main') ? branches : [{ name: 'main', sha: '' }, ...branches]
  const commitCount = value?.commits.length ?? 0
  const fileCount = value?.files.length ?? 0

  const switchBranch = (next: string) => {
    if (next === branch) return
    choose({ branch: next, commit: tab === 'commits' ? '' : null })
  }

  const selectFile = (path: string) => {
    if (path !== open || (queryPath && !urlFile)) choose({ file: path })
    setDrawerOpen(false)
  }

  return (
    <div className="repo">
      <header className="repo-toolbar">
        <div className="repo-toolbar-left">
          <div className="repo-name">
            <span aria-hidden="true" className="repo-glyph">
              {'</>'}
            </span>
            {nv ? (
              <a className="repo-title-link" href={webRoot} rel="noreferrer" target="_blank">
                <b>{repo.name}</b>
              </a>
            ) : (
              <b>{repo.name}</b>
            )}
          </div>
          <BranchMenu branch={branch} branches={branchList} nv={nv} onSelect={switchBranch} webRoot={webRoot} />
          {value && (
            <span className="repo-stats">
              <span>
                {fileCount} {fileCount === 1 ? 'file' : 'files'}
              </span>
              <span aria-hidden="true" className="repo-stats-dot">
                ·
              </span>
              <span>
                {commitCount} {commitCount === 1 ? 'commit' : 'commits'}
              </span>
            </span>
          )}
        </div>
        <div className="repo-toolbar-right">
          <div aria-label="Repository view" className="repo-tabs" role="tablist">
            <button
              aria-selected={tab === 'files'}
              className={tab === 'files' ? 'repo-tab is-active' : 'repo-tab'}
              onClick={() => tab !== 'files' && choose({ commit: null })}
              role="tab"
              type="button"
            >
              Files
            </button>
            <button
              aria-selected={tab === 'commits'}
              className={tab === 'commits' ? 'repo-tab is-active' : 'repo-tab'}
              onClick={() => tab !== 'commits' && choose({ commit: head?.sha ?? '' })}
              role="tab"
              type="button"
            >
              <span>Commits</span>
              {value && <span className="repo-tab-count">{commitCount}</span>}
            </button>
          </div>
          {nv && (
            <a className="repo-ext" href={webRoot} rel="noreferrer" target="_blank">
              nanoversion ↗
            </a>
          )}
          <CloneMenu commands={commands} />
        </div>
      </header>

      {tree.unavailable && !value ? (
        <p className="repo-empty">{tree.unavailable}</p>
      ) : tree.error && !value ? (
        <p className="repo-quiet">
          {tree.error}{' '}
          <button
            className="repo-again"
            onClick={() => {
              setTree({ branch })
              setStirs((count) => count + 1)
            }}
            type="button"
          >
            Try again
          </button>
        </p>
      ) : !value ? (
        <div className="repo-files repo-ghost" aria-busy="true">
          <p className="repo-quiet">Reading the code…</p>
        </div>
      ) : !head ? (
        <p className="repo-empty">No commits yet. Each one shows up here as it lands.</p>
      ) : tab === 'files' ? (
        <div className="repo-files">
          <div className="repo-latest">
            <div className="repo-latest-main">
              <span aria-hidden="true" className="repo-latest-dot" />
              <button className="repo-latest-text repo-latest-btn" onClick={() => choose({ commit: head.sha })} title="View commit diff" type="button">
                {head.message.split('\n')[0]}
              </button>
            </div>
            <div className="repo-latest-meta">
              {head.author?.name && <span className="repo-latest-author">{head.author.name}</span>}
              {nv ? (
                <a className="repo-sha-link" href={webRoot + '/changeset/' + head.sha} rel="noreferrer" target="_blank">
                  <code>{head.sha.slice(0, Limits.Web.commitChars)}</code>
                </a>
              ) : (
                <code className="repo-sha-pill">{head.sha.slice(0, Limits.Web.commitChars)}</code>
              )}
              {head.date && <span>{ago(Date.parse(head.date), now)}</span>}
            </div>
          </div>
          {queryPath && !urlFile && open && (
            <p className="repo-quiet" role="status">
              The requested file isn't listed on this branch. Showing {open} instead.
            </p>
          )}
          {!fileCount ? (
            <p className="repo-quiet">No files in this branch yet.</p>
          ) : (
            <div className="repo-browse" data-drawer={drawerOpen ? 'true' : undefined} data-open={open !== undefined || undefined}>
              <aside aria-label="Files" className="repo-sidebar">
                <div className="repo-sidebar-head">
                  <span>Files</span>
                  <span className="repo-sidebar-count">{fileCount}</span>
                </div>
                <Files files={value.files} id={'repo-' + swarm + '-' + branch} onOpen={selectFile} open={open} />
              </aside>
              <div className="repo-view" key={open}>
                {open ? (
                  <Viewer
                    branch={branch}
                    drawerOpen={drawerOpen}
                    fileCount={fileCount}
                    nv={nv}
                    onToggleDrawer={() => setDrawerOpen((was) => !was)}
                    path={open}
                    preset={value.readme?.path === open ? value.readme.text : undefined}
                    sha={head.sha}
                    swarm={swarm}
                    webRoot={webRoot}
                  />
                ) : (
                  <p className="repo-quiet">No files in this branch yet.</p>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="repo-history">
          <div className="repo-commits">
            {value.commits.map((commit) => {
              const active = commit.sha === activeCommit
              return (
                <button
                  className={active ? 'repo-commit is-active' : 'repo-commit'}
                  key={commit.sha}
                  aria-current={active || undefined}
                  onClick={() => !active && choose({ commit: commit.sha })}
                  type="button"
                >
                  <span className="repo-commit-msg">{commit.message.split('\n')[0]}</span>
                  <span className="repo-commit-meta">
                    <code>{commit.sha.slice(0, Limits.Web.commitChars)}</code>
                    {commit.author?.name && <span>{commit.author.name}</span>}
                    {commit.date && <span>{ago(Date.parse(commit.date), now)}</span>}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="repo-diff" key={activeCommit}>
            {activeCommit && (
              <div className="repo-diff-head">
                <span>
                  Commit <code>{activeCommit.slice(0, Limits.Web.commitChars)}</code>
                </span>
                {nv && (
                  <a className="repo-sha-link" href={webRoot + '/changeset/' + encodeURIComponent(activeCommit)} rel="noreferrer" target="_blank">
                    Full diff on nanoversion ↗
                  </a>
                )}
              </div>
            )}
            {!activeCommit && <p className="repo-quiet">Invalid commit. Choose a commit from the list.</p>}
            {activeCommit && <Diff cache={diffs} preset={activeCommit === head.sha ? value.diff : undefined} sha={activeCommit} swarm={swarm} />}
          </div>
        </div>
      )}
    </div>
  )
}
