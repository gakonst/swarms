import { File } from '@pierre/diffs/react'
import type { FileTreeOptions, FileTreeSsrPayload } from '@pierre/trees'
import { FileTree, useFileTree } from '@pierre/trees/react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Code as Repo, Snapshot, Unavailable } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import * as Site from '../shared/Site.ts'
import * as Api from './api.ts'
import { Capped } from './capped.ts'
import { ago } from './format.ts'
import { message, useMedia, useNow } from './hooks.ts'
import { Markdown } from './Markdown.tsx'
import { useRead } from './read.ts'
import * as Wire from './wire.ts'

type Commit = Snapshot['commits'][number]

type Branch = { name: string; sha: string }

type DiffFile = NonNullable<Snapshot['diff']>[number]

type Tree = { branches?: Branch[]; commits: Commit[]; diff?: DiffFile[] | null; files: string[]; readme: { path: string; text: string } | null }

type Preload = (options: FileTreeOptions & { id: string }) => FileTreeSsrPayload

const theme = { theme: 'pierre-light' } as const

const kept = new Capped<string, Promise<{ size: number; text?: string }>>(Limits.WebCache.filesMost)

const prose = /\.(md|markdown)$/i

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
  const response = await fetch(Site.at(url))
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

function readme(paths: readonly string[]) {
  const top = paths.filter((path) => !path.includes('/'))
  return top.find((path) => /^readme\.md$/i.test(path)) ?? top.find((path) => /^readme(\.[a-z]+)?$/i.test(path))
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

function Files(props: { files: readonly string[]; id: string; onOpen: (path: string) => void; open: string | undefined }) {
  const options = { flattenEmptyDirectories: true, id: props.id, initialExpansion: 1, initialVisibleRowCount: Limits.WebCode.rowsShown, paths: props.files }
  const [preloaded] = useState(() =>
    typeof document === 'undefined' ? preload?.(options) : document.getElementById(props.id)?.shadowRoot ? { id: props.id, shadowHtml: '' } : undefined,
  )
  const latest = useRef({ files: new Set(props.files), onOpen: props.onOpen })
  latest.current = { files: new Set(props.files), onOpen: props.onOpen }
  const { model } = useFileTree({
    ...options,
    onSelectionChange: (paths) => {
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
    for (const path of model.getSelectedPaths()) if (path !== props.open) model.getItem(path)?.deselect()
    if (props.open && !model.getItem(props.open)?.isSelected()) model.getItem(props.open)?.select()
  }, [model, props.open])

  return <FileTree className="repo-tree" model={model} {...(preloaded ? { preloadedData: preloaded } : {})} />
}

function Viewer(props: { path: string; preset?: string | undefined; sha: string; swarm: string }) {
  const preset = useMemo(() => (props.preset === undefined ? undefined : { size: props.preset.length, text: props.preset }), [props.preset])
  const read = useRead(props.swarm + ':' + props.sha + ':' + props.path, () => source(props.swarm, props.path, props.sha), preset)
  const narrow = useMedia('(max-width: 799px)')
  const text = read.at === 'ready' ? read.value : undefined

  const file = useMemo(
    () => (text?.text === undefined ? undefined : { cacheKey: props.sha + ':' + props.path, contents: text.text, name: props.path }),
    [props.path, props.sha, text],
  )

  if (read.at === 'failed') return <p className="repo-quiet">{read.why}</p>
  if (read.at === 'loading')
    return (
      <p className="repo-quiet" aria-busy="true">
        Opening {props.path}…
      </p>
    )
  if (!file)
    return (
      <p className="repo-quiet">
        {props.path} is a binary file, {read.value.size.toLocaleString('en-US')} bytes.
      </p>
    )
  if (prose.test(props.path))
    return (
      <section className="repo-readme" aria-label={props.path}>
        <header>{props.path.split('/').at(-1)}</header>
        <Markdown text={file.contents} />
      </section>
    )
  return <File className="repo-source" file={file} options={narrow ? { ...theme, overflow: 'wrap' } : theme} />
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

export function Code(props: { repo: Repo | null; swarm: string }) {
  const swarm = props.swarm
  const repo = props.repo
  const now = useNow(Limits.Clock.minuteMs)
  const [branch, setBranch] = useState('main')
  const [branches, setBranches] = useState<Branch[]>(() => Api.coded(swarm)?.branches ?? [])
  const [tab, setTab] = useState<'files' | 'commits'>('files')
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null)
  const [diffFiles, setDiffFiles] = useState<DiffFile[] | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffError, setDiffError] = useState('')
  const [tree, setTree] = useState<{ error?: string; unavailable?: string; value?: Tree }>(() => {
    const known = Api.coded(swarm)
    return known && known.name === repo?.name ? { value: known } : {}
  })
  const [open, setOpen] = useState<string>()
  const [stirs, setStirs] = useState(0)
  Wire.useWire(swarm, 'room', (signal) => {
    if (Wire.stirred(signal, 'code')) setStirs((count) => count + 1)
  })

  useEffect(() => {
    setBranch('main')
    setTab('files')
    setSelectedCommit(null)
    setDiffFiles(null)
    setOpen(undefined)
  }, [swarm, repo?.name])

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
      const head = log.commits[0]?.sha
      const path = readme(paths)
      const read = head && path ? await source(swarm, path, head).catch(() => undefined) : undefined
      return { commits: log.commits, files: paths, readme: path && read?.text !== undefined ? { path, text: read.text } : null }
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
              if (snapshot?.branches?.length) setBranches(snapshot.branches.slice(0, Limits.WebCode.branchesMost))
              return snapshot && snapshot.name === repo.name ? snapshot : direct()
            })
        : direct()
    Promise.race([read, late])
      .finally(() => clearTimeout(timer))
      .then(
        (value) => alive && setTree({ value }),
        (error: unknown) =>
          alive &&
          setTree((known) => (known.value && branch === 'main' ? known : error instanceof Unpaid ? { unavailable: error.message } : { error: message(error) })),
      )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [swarm, repo?.name, branch, stirs])

  const value = tree.value
  const head = value?.commits[0]
  const activeCommit = selectedCommit ?? head?.sha ?? null

  useEffect(() => {
    if (tab !== 'commits' || !activeCommit || !repo) return
    if (value?.diff && activeCommit === head?.sha) {
      setDiffFiles(value.diff)
      setDiffLoading(false)
      setDiffError('')
      return
    }
    let alive = true
    setDiffLoading(true)
    setDiffError('')
    void fetched<{ files?: DiffFile[] }>(local(swarm) + '/diff?ref=' + encodeURIComponent(activeCommit))
      .then((body) => {
        if (alive) setDiffFiles(body.files ?? [])
      })
      .catch((error: unknown) => {
        if (alive) {
          setDiffFiles(null)
          setDiffError(message(error))
        }
      })
      .finally(() => {
        if (alive) setDiffLoading(false)
      })
    return () => {
      alive = false
    }
  }, [activeCommit, head?.sha, repo, swarm, tab, value?.diff])

  if (!repo)
    return (
      <div className="repo">
        <p className="repo-empty">The code shows up here once the AI saves its first version.</p>
      </div>
    )

  const commands = cloneCommands(repo)
  const nv = commands.nanoversion
  const webRoot = commands.web
  const branchList = branches.length ? branches : [{ name: 'main', sha: head?.sha ?? '' }]
  const crumbs = open ? open.split('/') : []

  const switchBranch = (next: string) => {
    if (next === branch) return
    setBranch(next)
    setOpen(undefined)
    setSelectedCommit(null)
    setDiffFiles(null)
    setTree({})
  }

  return (
    <div className="repo">
      <header className="repo-head">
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
          {value && (
            <span className="repo-meta">
              {branchList.length} {branchList.length === 1 ? 'branch' : 'branches'} ·{' '}
              {value.commits.length >= Limits.WebCode.commitsMost ? '20+ commits' : value.commits.length + ' commit' + (value.commits.length === 1 ? '' : 's')}{' '}
              · {value.files.length} file{value.files.length === 1 ? '' : 's'}
            </span>
          )}
        </div>
        <div className="repo-actions">
          {nv && (
            <a className="repo-ext" href={webRoot} rel="noreferrer" target="_blank">
              nanoversion ↗
            </a>
          )}
          <CloneMenu commands={commands} />
        </div>
      </header>

      <div className="repo-bar">
        <div className="repo-branches" role="tablist">
          {branchList.map((item) => (
            <button
              aria-selected={branch === item.name}
              className={branch === item.name ? 'repo-branch is-active' : 'repo-branch'}
              key={item.name}
              onClick={() => switchBranch(item.name)}
              role="tab"
              type="button"
            >
              {item.name}
            </button>
          ))}
          {nv && (
            <a className="repo-refs-link" href={webRoot + '/refs'} rel="noreferrer" target="_blank">
              refs ↗
            </a>
          )}
        </div>
        <div className="repo-tabs">
          <button className={tab === 'files' ? 'repo-tab is-active' : 'repo-tab'} onClick={() => setTab('files')} type="button">
            Files
          </button>
          <button
            className={tab === 'commits' ? 'repo-tab is-active' : 'repo-tab'}
            onClick={() => {
              setTab('commits')
              if (!selectedCommit && head) setSelectedCommit(head.sha)
            }}
            type="button"
          >
            Commits{value ? ' (' + value.commits.length + ')' : ''}
          </button>
        </div>
      </div>

      {tree.unavailable && !value ? (
        <p className="repo-empty">{tree.unavailable}</p>
      ) : tree.error && !value ? (
        <p className="repo-quiet">
          {tree.error}{' '}
          <button
            className="repo-again"
            onClick={() => {
              setTree({})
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
            <button
              className="repo-latest-text repo-latest-btn"
              onClick={() => {
                setSelectedCommit(head.sha)
                setTab('commits')
              }}
              title="View commit diff"
              type="button"
            >
              {head.message.split('\n')[0]}
            </button>
            {nv ? (
              <a className="repo-sha-link" href={webRoot + '/changeset/' + head.sha} rel="noreferrer" target="_blank">
                <code>{head.sha.slice(0, Limits.Web.commitChars)}</code>
              </a>
            ) : (
              <code>{head.sha.slice(0, Limits.Web.commitChars)}</code>
            )}
            {head.date && <span>{ago(Date.parse(head.date), now)}</span>}
          </div>
          <nav aria-label="Path" className="repo-crumbs">
            <button onClick={() => setOpen(undefined)} type="button">
              {repo.name}
            </button>
            {crumbs.map((crumb, index) => (
              <span key={index}>
                <i aria-hidden="true">/</i>
                {index === crumbs.length - 1 ? <b>{crumb}</b> : crumb}
              </span>
            ))}
            {open && nv && (
              <a className="repo-blob-link" href={webRoot + '/blob/' + encodeURIComponent(branch) + '/' + encodePath(open)} rel="noreferrer" target="_blank">
                open on nanoversion ↗
              </a>
            )}
            {open && (
              <button className="repo-shut" onClick={() => setOpen(undefined)} type="button">
                ← Files
              </button>
            )}
          </nav>
          <div className="repo-browse" data-open={open !== undefined || undefined}>
            <Files files={value.files} id={'repo-' + swarm + '-' + branch} onOpen={setOpen} open={open} />
            <div className="repo-view">
              {open ? (
                <div className="repo-file">
                  <Viewer path={open} preset={value.readme?.path === open ? value.readme.text : undefined} sha={head.sha} swarm={swarm} />
                </div>
              ) : value.readme ? (
                <section className="repo-readme" aria-label={value.readme.path}>
                  <header>{value.readme.path}</header>
                  <Markdown text={value.readme.text} />
                </section>
              ) : (
                <p className="repo-quiet">Pick a file to read it.</p>
              )}
            </div>
          </div>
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
                  onClick={() => setSelectedCommit(commit.sha)}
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
          <div className="repo-diff">
            {activeCommit && (
              <div className="repo-diff-head">
                <span>
                  Commit <code>{activeCommit.slice(0, Limits.Web.commitChars)}</code>
                </span>
                {nv && (
                  <a className="repo-sha-link" href={webRoot + '/changeset/' + activeCommit} rel="noreferrer" target="_blank">
                    Full diff on nanoversion ↗
                  </a>
                )}
              </div>
            )}
            {diffLoading && <p className="repo-quiet">Loading diff…</p>}
            {diffError && !diffLoading && <p className="repo-quiet">{diffError}</p>}
            {!diffLoading && !diffError && diffFiles && !diffFiles.length && <p className="repo-quiet">No file changes in this commit.</p>}
            {!diffLoading &&
              !diffError &&
              diffFiles?.map((item) => (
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
          </div>
        </div>
      )}
    </div>
  )
}
