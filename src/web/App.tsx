import { Component, lazy, type ReactNode, Suspense, useEffect } from 'react'
import type { Config } from '../shared/Api.ts'
import * as Nickname from '../shared/Nickname.ts'
import * as Limits from '../shared/Limits.ts'
import { useConfig, usePoll } from './hooks.ts'
import * as Api from './api.ts'
import { Welcome, useHello } from './Hello.tsx'
import { Join } from './Home.tsx'
import { Base, Link, navigate, usePath, warmer } from './router.tsx'
import { Lost } from './Lost.tsx'
import * as Local from './local.ts'
import * as Names from './names.ts'
import { Cheered } from './Share.tsx'
import { featured, Shell } from './Shell.tsx'
import { Me, Profile } from './Profile.tsx'
import { OwnAi } from './OwnAi.tsx'
import { Authorize } from './Authorize.tsx'
import { page, preload } from './pages.ts'
import { problems } from './research.ts'
import * as Wire from './wire.ts'

const New = page('new', () => import('./New.tsx').then((module) => module.New))

const Docs = page('docs', () => import('./Docs.tsx').then((module) => module.Docs))

const CliLogin = lazy(() => import('./Cli.tsx').then((module) => ({ default: module.CliLogin })))

const Faq = page('faq', () => import('./Faq.tsx').then((module) => module.Faq))

const Swarm = page('swarm', () => import('./Swarm.tsx').then((module) => module.Swarm))

const TreePage = page('tree', () => import('./TreePage.tsx').then((module) => module.TreePage))

function warmDetail(swarm: string, tail = '') {
  Local.warm(swarm, () => Api.swarm(swarm, false))
  Local.warm(`room:${swarm}`, () => Api.room(swarm))
  const nid = /^\/[ntc]\/([^/?#]+)/.exec(tail)?.[1]
  if (!nid || Local.value<{ form?: string }>(swarm)?.form !== 'tree') return
  const node = decodeURIComponent(nid)
  Local.warm(`node:${swarm}:${node}`, () => Api.node(swarm, node))
  Local.warm(`updates:${swarm}:${node}`, () => Api.nodeUpdates(swarm, node))
}

function warmSwarm() {
  return Promise.all([
    import('./Swarm.tsx').then((module) => preload('swarm', module.Swarm)),
    import('./TreePage.tsx').then((module) => preload('tree', module.TreePage)),
  ])
}

if (typeof window !== 'undefined') {
  warmer((path) => {
    const route = path.replace(/[?#].*$/, '').replace(/\/$/, '')
    if (route === '/new') void import('./New.tsx').then((module) => preload('new', module.New))
    if (route === '/about') void import('./About.tsx').then((module) => preload('about', module.About))
    if (route === '/docs') void import('./Docs.tsx').then((module) => preload('docs', module.Docs))
    if (route === '/faq') void import('./Faq.tsx').then((module) => preload('faq', module.Faq))
    const [, id, tail] = /^\/s\/([^/?#]+)(\/chat|\/code|\/results|\/board|\/about|\/[ntc]\/[^/?#]+)?\/?(?:[?#]|$)/.exec(path) ?? []
    const named = Nickname.parse(route)
    if (named)
      void warmSwarm()
        .then(() => Names.warm(named.name))
        .then(
          (found) => found && warmDetail(found.swarm, named.tail),
          () => {},
        )
    if (!id) return
    void warmSwarm()
    warmDetail(decodeURIComponent(id), tail)
  })
  const idle =
    (window as { requestIdleCallback?: (run: () => void) => void }).requestIdleCallback ?? ((run: () => void) => setTimeout(run, Limits.Client.idleMs))
  idle(() => void Promise.all([warmSwarm(), import('./New.tsx').then((module) => preload('new', module.New))]))
}

const About = page('about', () => import('./About.tsx').then((module) => module.About))

const Board = lazy(() => import('./Board.tsx').then((module) => ({ default: module.Board })))

class Caught extends Component<{ children: ReactNode; path: string }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidUpdate(previous: { path: string }) {
    if (this.state.failed && previous.path !== this.props.path) this.setState({ failed: false })
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <Lost title="This page did not load.">
        <button className="lost-row" onClick={() => location.reload()} type="button">
          Try again <span aria-hidden="true">↻</span>
        </button>
      </Lost>
    )
  }
}

function Busy() {
  return <section aria-busy="true" className="page lost" />
}

function Missing() {
  return (
    <Lost title="Not found">
      <Link className="lost-row" replace to="/">
        Home <span aria-hidden="true">→</span>
      </Link>
    </Lost>
  )
}

type Tab = 'chat' | 'board' | 'results' | 'code' | 'about'

function Picked(props: { base: string; config: Config | undefined; id: string; nid: string | undefined; tail: string; view: Tab }) {
  const [detail] = usePoll(() => Api.swarm(props.id, false), null, props.id)
  const data = detail.data
  const nickname = data?.nickname
  useEffect(() => {
    if (nickname === undefined) return
    const wanted = Nickname.path({ id: props.id, nickname })
    if (wanted === props.base || props.base === '/') return
    if (nickname) Names.keep(nickname, { name: nickname, nickname, swarm: props.id })
    navigate(`${wanted}${props.tail}${location.search}`, { keep: true, replace: true })
  }, [nickname])
  useEffect(() => {
    if (props.tail.startsWith('/n/'))
      navigate(`${props.base}/t/${props.tail.slice(Limits.WebApp.nodePrefixChars)}${location.search}`, { keep: true, replace: true })
    else if (props.tail.startsWith('/c/')) navigate(`${props.base}${location.search}`, { keep: true, replace: true })
  }, [props.base, props.tail])
  const page =
    data?.form === 'tree' && !data.archivedAt ? (
      <TreePage config={props.config} detail={data} id={props.id} nid={props.nid} view={props.view} />
    ) : !data && !detail.error ? (
      <Busy />
    ) : (!data && /no swarm/i.test(detail.error ?? '')) || (props.nid && data) ? (
      <Missing />
    ) : (
      <Swarm config={props.config} id={props.id} view={props.view} />
    )
  return <Base value={props.base === '/' && data ? Nickname.path({ id: props.id, nickname: data.nickname }) : props.base}>{page}</Base>
}

function Landing(props: { config: Config | undefined; swarm: string | undefined }) {
  const list = Wire.useSwarms()
  const hello = useHello()
  return (
    <>
      {hello === 'new' && <Welcome />}
      {props.swarm ? (
        <Picked base="/" config={props.config} id={props.swarm} key={props.swarm} nid={undefined} tail="" view="chat" />
      ) : list.data ? (
        <Lost title="No swarms yet">
          <Link className="lost-row" to="/new">
            Start a swarm <span aria-hidden="true">→</span>
          </Link>
        </Lost>
      ) : (
        <Busy />
      )}
    </>
  )
}

const bare = new Set(['/board', '/oauth/authorize', '/cli/login'])

export function App() {
  const path = usePath()
  const config = useConfig()
  const list = Wire.useSwarms()
  const top = path === '/' ? featured(list.data)?.id : undefined
  const matched = /^\/s\/([^/]+)((?:\/chat|\/code|\/results|\/board|\/about)|\/[ntc]\/([^/]+))?\/?$/.exec(path)
  const named = matched ? undefined : Nickname.parse(path)
  const found = Names.useNamed(named?.name)
  const swarm = matched?.[1] ? decodeURIComponent(matched[1]) : typeof found === 'object' && found ? found.swarm : undefined
  const tail = (matched ? matched[2] : named?.tail) ?? ''
  const node = /^\/[nt]\/([^/]+)$/.exec(tail)?.[1]
  const view: Tab = node || tail === '/board' ? 'board' : tail === '/code' ? 'code' : tail === '/results' ? 'results' : tail === '/about' ? 'about' : 'chat'
  const free = !!named && found === null
  const idea = free ? problems.find((each) => each.id === named?.name) : undefined
  const rider = /^\/u\/([^/]+)\/?$/.exec(path)?.[1]

  useEffect(() => {
    if (path === '/join') navigate(`/ideas${location.search}`, { replace: true })
  }, [path])

  useEffect(() => {
    if (free) document.title = `${idea ? idea.title : 'Not found'} · Swarms`
    else if (
      !swarm &&
      !named &&
      path !== '/' &&
      path !== '/board' &&
      !rider &&
      path !== '/me' &&
      path !== '/me/ai' &&
      path !== '/oauth/authorize' &&
      path !== '/cli/login'
    )
      document.title =
        path === '/new'
          ? 'Start a swarm · Swarms'
          : path === '/ideas'
            ? 'All swarms · Swarms'
            : path === '/about'
              ? 'Swarm riders · Swarms'
              : path === '/docs'
                ? 'API and MCP · Swarms'
                : path === '/faq'
                  ? 'Questions · Swarms'
                  : 'Not found · Swarms'
  }, [path, swarm, free])

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.metaKey || event.ctrlKey || event.altKey || target?.closest('input, textarea, select, [contenteditable]')) return
      if (event.key === 'n' || event.key === 'N') navigate('/new')
    }
    addEventListener('keydown', listener)
    return () => removeEventListener('keydown', listener)
  }, [])

  if (path === '/board')
    return (
      <Suspense fallback={null}>
        <Board />
      </Suspense>
    )

  const content = (
    <Caught path={path}>
      <Suspense fallback={<section aria-busy="true" className="page lost" />}>
        {path === '/' ? (
          <Landing config={config} swarm={top} />
        ) : path === '/ideas' || path === '/join' ? (
          <Join />
        ) : path === '/new' ? (
          <New config={config} />
        ) : path === '/about' ? (
          <About />
        ) : path === '/docs' ? (
          <Docs />
        ) : rider ? (
          <Profile key={rider} who={rider} />
        ) : path === '/me' ? (
          <Me config={config} />
        ) : path === '/me/ai' ? (
          <OwnAi config={config} />
        ) : path === '/oauth/authorize' ? (
          <Authorize config={config} />
        ) : path === '/cli/login' ? (
          <CliLogin config={config} />
        ) : path === '/faq' ? (
          <Faq />
        ) : swarm ? (
          <Picked
            base={named ? `/${named.name}` : `/s/${encodeURIComponent(swarm)}`}
            config={config}
            id={swarm}
            key={swarm}
            nid={node && decodeURIComponent(node)}
            tail={tail}
            view={view}
          />
        ) : named && found === undefined ? (
          <Busy />
        ) : idea && !tail ? (
          <New config={config} key={idea.id} name={idea.id} />
        ) : named && found === 'failed' ? (
          <Lost title="This page did not load.">
            <button className="lost-row" onClick={() => void Names.warm(named.name).catch(() => {})} type="button">
              Try again <span aria-hidden="true">↻</span>
            </button>
          </Lost>
        ) : (
          <Missing />
        )}
      </Suspense>
    </Caught>
  )

  return (
    <div className="app" data-shell={!bare.has(path) || undefined}>
      <Cheered />
      <main>
        {bare.has(path) ? (
          content
        ) : (
          <Shell channel={swarm ?? top} config={config}>
            {content}
          </Shell>
        )}
      </main>
    </div>
  )
}
