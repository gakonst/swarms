import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import type { Config, Detail, Me, Member, Room as RoomState, Said } from '../shared/Api.ts'
import * as Site from '../shared/Site.ts'
import * as Api from './api.ts'
import { useWishes, Viewer } from './Artifacts.tsx'
import { here, seeded } from './boot.ts'
import { Box } from './Box.tsx'
import * as Prose from '../shared/Prose.ts'
import { Code, warmCode } from './Repo.tsx'
import { asked, usePrime } from './Contribute.tsx'
import { Plus } from './Plus.tsx'
import { LendSheet } from './LendSheet.tsx'
import type { Intent } from './lend.ts'
import { usePoll, useWallet } from './hooks.ts'
import { Lost } from './Lost.tsx'
import { Machines } from './Machines.tsx'
import { Overlay } from './Overlay.tsx'
import * as Now from './now.ts'
import * as Setup from '../shared/Setup.ts'
import * as Activity from './activity.ts'
import { published, Results } from './Results.tsx'
import { Riders } from './Riders.tsx'
import { crewStatus, Room } from './Room.tsx'
import * as Pay from './pay.ts'
import { at, Explainer, Head, type Tab } from './Strip.tsx'
import { back, Link, navigate, useBase, useQuery, useThread } from './router.tsx'
import { AgentThread, ChatThread, ItemThread, PeerThread } from './Thread.tsx'
import * as Drive from '../shared/Drive.ts'
import { JoinSheet } from './Join.tsx'
import { Lead, prefetch as prefetchTraces, Traces } from './Traces.tsx'
import * as Local from './local.ts'
import * as Wire from './wire.ts'
import * as Limits from '../shared/Limits.ts'

const Edit = lazy(() => import('./Edit.tsx').then((module) => ({ default: module.Edit })))

const detailMs = Limits.WebSwarm.detailMs

const shelfMs = Limits.WebSwarm.shelfMs

export function Swarm(props: {
  config: Config | undefined
  focusMsg?: number | undefined
  id: string
  itemId?: number | undefined
  threadId?: number | undefined
  view: Tab
}) {
  const id = props.id
  const view = props.view === 'board' ? 'chat' : props.view
  const base = useBase(id)
  const results = view === 'results'
  const shelfOpen = results || view === 'chat'
  const crewOpen = shelfOpen || view === 'traces'
  const wired = Wire.useWire(id, 'room', (signal) => {
    if (signal.type === 'pulse') setDetail((data) => Wire.pulsed(data, signal))
    if (signal.type === 'artifacts')
      setShelf(() => ({
        artifacts: signal.artifacts.map((artifact) =>
          artifact.url.startsWith('/') ? { ...artifact, url: location.origin + Site.at(artifact.url) } : artifact,
        ),
      }))
    if (Wire.stirred(signal, 'detail')) reload()
    if (Wire.stirred(signal, 'artifacts')) {
      if (shelfOpen) reshelve()
      else Local.chill(`artifacts:${id}`)
      if (results) reprogress()
      else Local.chill(`progress:${id}`)
    }
    if (Wire.stirred(signal, 'branches')) {
      if (crewOpen) rebranch()
      else Local.chill(`branches:${id}`)
    }
    if (Wire.stirred(signal, 'feed')) setStir((count) => count + 1)
  })
  const [detail, reload, setDetail] = usePoll(() => Api.swarm(id, false), wired === 'down' ? detailMs : null, id)
  const [shelf, reshelve, setShelf] = usePoll(() => Api.artifacts(id), wired === 'down' ? shelfMs : null, `artifacts:${id}`, shelfOpen)
  const [news, renews] = usePoll(() => Api.updates(id), null, `updates:${id}`, view === 'results' || props.threadId !== undefined)
  const [progress, reprogress] = usePoll(() => Api.progress(id), null, `progress:${id}`, results)
  const [tree, rebranch] = usePoll(
    () => Api.branches(id),
    wired === 'down' && detail.data?.status === 'running' ? Limits.WebSwarm.downMs : null,
    `branches:${id}`,
    crewOpen,
  )
  const wishes = useWishes(shelf.data?.artifacts)
  const opened = useQuery('r')
  const [prefill] = useState(() => asked())
  const [note, setNote] = useState(prefill.note)
  const [focus, setFocus] = useState(0)
  const [riding, setRiding] = useState<{ anchor?: HTMLElement | undefined } | undefined>(() =>
    prefill.note || here().searchParams.has('fund') ? {} : undefined,
  )
  const [stir, setStir] = useState(0)
  const [lending, setLending] = useState<Intent>()
  const [agent, setAgent] = useState<number>()
  const [pickedItem, setPickedItem] = useState<Drive.Item>()
  const [peer, setPeer] = useState<number>()
  const [leading, setLeading] = useState(false)
  const [joining, setJoining] = useState(() => here().searchParams.has('connect'))
  const [members, setMembers] = useState<readonly Member[]>(() => seeded<RoomState>(`room:${id}`)?.members ?? [])
  const wallet = useWallet()
  const [queryThread] = useThread()
  const replying = props.threadId ?? queryThread
  const setReplying = useCallback((next: number) => navigate(`${base}/t/${next}`, { keep: true }), [base])
  const unthread = useCallback(() => navigate(base, { keep: true }), [base])
  const setItem = useCallback(
    (next: Drive.Item | undefined) => {
      setPickedItem(next)
      navigate(next ? `${base}/i/${next.id}` : base, { keep: true })
    },
    [base],
  )
  useEffect(() => {
    if (queryThread !== undefined && props.threadId === undefined) navigate(`${base}/t/${queryThread}`, { keep: true, replace: true })
  }, [base, props.threadId, queryThread])
  const item =
    props.itemId !== undefined
      ? (detail.data?.board?.items.find((each) => each.id === props.itemId) ?? (pickedItem?.id === props.itemId ? pickedItem : undefined))
      : undefined
  const steers = true
  const backable = !!detail.data && !detail.data.archivedAt
  const watch = usePrime(props.config, backable ? { id, wallet: detail.data?.wallet } : undefined, { ...prefill, note: steers ? note : '' })

  useEffect(() => {
    if (location.hash === '#room') navigate(base, { replace: true })
    else if (location.hash) history.replaceState(history.state, '', location.pathname + location.search)
  }, [base])

  const panel = agent !== undefined || item !== undefined || peer !== undefined || leading || replying !== undefined
  useEffect(() => {
    if (!panel) return
    const shut = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || riding || lending || joining) return
      setAgent(undefined)
      setItem(undefined)
      setPeer(undefined)
      setLeading(false)
      if (replying !== undefined) unthread()
    }
    addEventListener('keydown', shut)
    return () => removeEventListener('keydown', shut)
  }, [panel, riding, lending, joining, replying])

  const answered = detail.data?.answer?.at
  const [heardAnswer, setHeardAnswer] = useState(answered)
  useEffect(() => {
    if (!answered || answered === heardAnswer) return
    setHeardAnswer(answered)
    renews()
    rebranch()
    reprogress()
  }, [answered])

  useEffect(() => {
    if (detail.data) document.title = `${Prose.plain(detail.data.title)} · Swarms`
  }, [detail.data?.title])

  useEffect(() => {
    if (view !== 'chat' || !tree.data?.branches) return
    const timer = setTimeout(() => prefetchTraces(id, tree.data?.branches ?? []), Limits.WebSwarm.prefetchMs)
    return () => clearTimeout(timer)
  }, [id, view, tree.data?.branches])

  const heard = useCallback((_said: readonly Said[], _me: Me | null, list: readonly Member[]) => setMembers(list), [])

  Wire.useListed(detail.data)
  Pay.useKept(id, () => setRiding((current) => current ?? {}))

  const steer = (text: string, anchor?: HTMLElement) => {
    if (detail.data?.archivedAt) return
    if (text && steers) setNote(text)
    setFocus(Date.now())
    setRiding({ anchor })
  }

  if (!detail.data)
    return detail.error ? (
      <Lost title={/no swarm/i.test(detail.error) ? 'This swarm is gone.' : "Can't reach Swarms."}>
        {!/no swarm/i.test(detail.error) && (
          <button className="lost-row" onClick={() => location.reload()} type="button">
            Try again <span aria-hidden="true">↻</span>
          </button>
        )}
        <Link className="lost-row" replace to="/ideas">
          All swarms <span aria-hidden="true">→</span>
        </Link>
      </Lost>
    ) : (
      <section className="page lost" aria-busy="true">
        <span className="lost-orbit" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </section>
    )

  const swarm: Detail = detail.data
  const archived = !!swarm.archivedAt
  const board = swarm.board
  const welcomes = !!board && !archived && Drive.welcomes(board.crew ?? 'both')
  const hosted = Drive.hosts(board?.crew ?? 'both')
  const now = Now.describe(swarm, {
    agents: tree.data?.branches,
    archived,
    canSteer: steers,
    me: wallet.session?.address ?? wallet.address,
    ownAi: props.config?.ownAi,
  })
  const crew = crewStatus(now)
  const skipChip = now.cta?.action === 'ai' ? 'answer' : now.cta?.action === 'back' ? 'back' : now.cta?.action === 'lend' ? 'lend' : undefined
  const artifacts = shelf.data?.artifacts ?? []
  const viewing = opened ? artifacts.find((artifact) => artifact.slug === opened) : undefined
  const show = (next: Tab) => {
    if (next !== view || replying !== undefined) navigate(at(base, next), { keep: true, replace: true })
  }
  const runAction = (action: Now.Action, anchor: HTMLElement) => {
    if (action === 'back') steer('', anchor)
    else if (action === 'lend' || action === 'unlend') setLending(action)
    else if (action === 'connect') setJoining(true)
    else if (action === 'traces') show('traces')
    else if (action === 'own-ai') navigate('/me/ai')
  }
  const share = () => {
    const link = new URL(location.pathname, location.origin)
    const params = new URLSearchParams(location.search)
    for (const key of ['file', 'branch', 'commit', 'tab', 'r']) {
      const value = params.get(key)
      if (value) link.searchParams.set(key, value)
    }
    const url = link.href
    if (navigator.share) void navigator.share({ title: Prose.plain(swarm.title), url }).catch(() => {})
    else void navigator.clipboard?.writeText(url).catch(() => {})
  }

  return (
    <article className="swarm" data-view={view}>
      <Head
        nav={{
          artifacts: published(artifacts).length,
          base,
          code: !!swarm.code,
          onPrefetch: (next) => {
            if (next === view) return
            if (next === 'traces') prefetchTraces(id, tree.data?.branches ?? [])
            else if (next === 'code') {
              warmCode()
              void Api.code(id).catch(() => {})
            } else if (next === 'results') {
              Local.warm(`artifacts:${id}`, () => Api.artifacts(id))
              Local.warm(`updates:${id}`, () => Api.updates(id))
              Local.warm(`progress:${id}`, () => Api.progress(id))
            } else if (next === 'chat') Local.warm(`room:${id}`, () => Api.room(id))
            else if (next === 'riders') Local.warm(`hands:${id}`, () => Api.hands(id))
          },
          onShow: show,
          riders: Activity.roster(swarm, members, []).totals.riders,
          view,
        }}
        now={now}
        onBack={archived || !hosted ? undefined : (anchor) => steer('', anchor)}
        swarm={swarm}
      >
        <button className="head-item" onClick={share} role="menuitem" type="button">
          Share
        </button>
        {!archived && wallet.session && wallet.session.address.toLowerCase() === swarm.creator?.toLowerCase() && (
          <Suspense fallback={null}>
            <Edit swarm={swarm} />
          </Suspense>
        )}
      </Head>
      {view === 'chat' ? (
        <div className="swarm-body">
          <Room
            agent={agent}
            agents={tree.data?.branches}
            config={props.config}
            focus={replying === undefined && props.itemId === undefined ? props.focusMsg : undefined}
            item={props.itemId ?? item?.id}
            now={now}
            onAction={runAction}
            onArtifact={(slug) => navigate(`${base}/results?r=${encodeURIComponent(slug)}`)}
            onAgent={(next) => {
              setItem(undefined)
              setPeer(undefined)
              setLeading(false)
              setAgent(next)
            }}
            onItem={(next) => {
              setAgent(undefined)
              setPeer(undefined)
              setLeading(false)
              setItem(next)
            }}
            onLead={() => {
              setAgent(undefined)
              setItem(undefined)
              setPeer(undefined)
              setLeading(true)
            }}
            onPeer={(next) => {
              setAgent(undefined)
              setItem(undefined)
              setLeading(false)
              setPeer(next)
            }}
            peer={peer}
            onBack={steer}
            onMessages={heard}
            onReload={reload}
            onResults={() => show('results')}
            onThread={setReplying}
            tray={({ ai, note, stuck }) => (
              <Plus
                config={props.config}
                onAi={ai}
                onBack={archived || !hosted ? undefined : (anchor) => steer(note, anchor)}
                onConnect={welcomes ? () => setJoining(true) : undefined}
                onLend={archived || !hosted ? undefined : setLending}
                primed={watch}
                skipChip={skipChip}
                stuck={stuck}
                swarm={swarm}
              />
            )}
            swarm={swarm}
            thread={replying}
            visible
          />
        </div>
      ) : view === 'traces' ? (
        <div className="swarm-traces">
          <Traces branches={tree.data?.branches} crew={crew} id={swarm.id} label={now.badge} setup={swarm.setup} stir={stir} visible />
        </div>
      ) : (
        <div className="swarm-page">
          {view === 'results' && (
            <Results
              artifacts={shelf.data?.artifacts}
              branches={tree.data?.branches}
              crew={crew}
              progress={progress.data ? progress.data.progress : undefined}
              members={members}
              onChat={() => show('chat')}
              onOpen={(slug) => navigate(`${base}/results?r=${encodeURIComponent(slug)}`, { keep: true })}
              onSteer={steers ? steer : undefined}
              swarm={swarm}
              updates={news.data?.updates}
              wishes={wishes}
            />
          )}
          {view === 'code' && <Code repo={swarm.code} swarm={swarm.id} />}
          {view === 'riders' && (
            <Riders
              config={props.config}
              members={members}
              onBack={hosted && !archived ? (anchor) => steer('', anchor) : undefined}
              onConnect={welcomes && !archived ? () => setJoining(true) : undefined}
              onItem={(picked) => {
                setAgent(undefined)
                setLeading(false)
                setPeer(undefined)
                setItem(picked)
              }}
              onLend={!archived && hosted && !Setup.planned(swarm.setup) ? (intent) => setLending(intent) : undefined}
              onPeer={(next) => {
                setAgent(undefined)
                setItem(undefined)
                setLeading(false)
                setPeer(next)
              }}
              swarm={swarm}
            />
          )}
          {view === 'about' && (
            <>
              <Explainer swarm={swarm} />
              {!archived && <Machines config={props.config} swarm={swarm} />}
            </>
          )}
        </div>
      )}
      {replying !== undefined && (
        <div className="swarm-thread">
          <button aria-label="Close the thread" className="swarm-scrim" onClick={unthread} type="button" />
          <ChatThread
            config={props.config}
            focus={props.focusMsg}
            id={replying}
            key={replying}
            link={`${base}/t/${replying}`}
            onClose={unthread}
            swarm={id}
            updates={news.data?.updates}
          />
        </div>
      )}
      {agent !== undefined && tree.data && (
        <div className="swarm-thread">
          <button aria-label="Close the agent" className="swarm-scrim" onClick={() => setAgent(undefined)} type="button" />
          <AgentThread
            crew={crew}
            branches={tree.data.branches}
            config={props.config}
            id={agent}
            key={agent}
            onClose={() => setAgent(undefined)}
            root={board?.root}
            setup={swarm.setup}
            swarm={id}
          />
        </div>
      )}
      {item !== undefined && board && (
        <div className="swarm-thread">
          <button aria-label="Close the thread" className="swarm-scrim" onClick={() => setItem(undefined)} type="button" />
          <ItemThread
            crew={crew}
            config={props.config}
            focus={props.focusMsg}
            item={board.items.find((each) => each.id === item.id) ?? item}
            items={board.items}
            key={item.id}
            link={`${base}/i/${item.id}`}
            members={members}
            onClose={() => setItem(undefined)}
            root={board.root}
            swarm={id}
          />
        </div>
      )}
      {leading && (
        <div className="swarm-thread">
          <button aria-label="Close the AI's steps" className="swarm-scrim" onClick={() => setLeading(false)} type="button" />
          <Lead crew={crew} branches={tree.data?.branches} id={id} label={now.badge} onClose={() => setLeading(false)} setup={swarm.setup} stir={stir} />
        </div>
      )}
      {lending && !archived && (
        <LendSheet config={props.config} intent={lending} onChange={() => void reload()} onClose={() => setLending(undefined)} swarm={swarm} />
      )}
      {peer !== undefined && board && (
        <div className="swarm-thread">
          <button aria-label="Close the agent" className="swarm-scrim" onClick={() => setPeer(undefined)} type="button" />
          <PeerThread
            crew={crew}
            config={props.config}
            id={peer}
            key={`p${peer}`}
            onClose={() => setPeer(undefined)}
            peer={board.peers?.find((each) => each.id === peer)}
            root={board.root}
            swarm={id}
          />
        </div>
      )}
      {joining && welcomes && <JoinSheet onClose={() => setJoining(false)} swarm={swarm} />}
      {riding && !archived && (
        <Overlay className="ride ride-box" label="Back it" onClose={() => setRiding(undefined)} sheet>
          <Box
            config={props.config}
            focus={focus}
            known={{ id: swarm.id, wallet: swarm.wallet }}
            note={steers ? note : ''}
            onClose={() => setRiding(undefined)}
            onDone={reload}
            onNote={setNote}
            onOpen={() => steer('')}
            open
            prefill={prefill}
            swarm={swarm}
            target={() => Promise.resolve({ id: swarm.id, wallet: swarm.wallet })}
          />
        </Overlay>
      )}
      {viewing && <Viewer artifact={viewing} onClose={() => back(at(base, view))} />}
    </article>
  )
}
