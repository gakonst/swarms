import { useEffect, useState } from 'react'
import { signing, type Config, type OwnAi, type Plan } from '../shared/Api.ts'
import * as Nickname from '../shared/Nickname.ts'
import type { Problem } from '../shared/ResearchBrief.ts'
import * as Api from './api.ts'
import { here } from './boot.ts'
import { ConnectRow } from './Connect.tsx'
import type { Target } from './Contribute.tsx'
import { Fuel } from './Contribute.tsx'
import { message, remember, useWallet } from './hooks.ts'
import { launcher } from './launch.ts'
import * as Names from './names.ts'
import * as Pay from './pay.ts'
import { brief, open, problems } from './research.ts'
import { back, navigate } from './router.tsx'
import * as Wire from './wire.ts'
import * as Limits from '../shared/Limits.ts'
import type { Crew } from '../shared/Drive.ts'

const prefill = { amount: '1', note: '', token: undefined } as const

const templates = { antigravity: 'antigravity', claude: 'frontier-anthropic', codex: 'frontier-openai' } as const

const order: readonly Plan[] = ['claude', 'codex', 'antigravity']

const planNames: Record<Plan, string> = { antigravity: 'Antigravity plan', claude: 'Claude plan', codex: 'ChatGPT plan' }

function starter(name: string | undefined, ask: string | undefined) {
  if (ask !== undefined) return problems.find((problem) => problem.title === ask)
  const asked = name ?? here().searchParams.get('q')
  return asked === null ? undefined : problems.find((problem) => problem.id === asked)
}

async function named(input: Parameters<typeof Api.create>[0]) {
  if (input.nickname) return Api.create(input)
  const cut = Nickname.slug(input.title)
  const name = cut.length < Nickname.most || !cut.includes('-') ? cut : cut.slice(0, cut.lastIndexOf('-'))
  const free = Nickname.usable(name) && (await Names.warm(name).catch(() => undefined)) === null
  if (!free) return Api.create(input)
  return Api.create({ ...input, nickname: name }).catch((reason: unknown) => {
    if (reason instanceof Api.Failure && reason.code === 'conflict') return Api.create(input)
    throw reason
  })
}

function runner(read: OwnAi | undefined) {
  return order.find((plan) => signing(read?.plans[plan], Date.now()).at === 'signed-in')
}

type Input = { crew: Crew; goal: string; nickname?: string; problem?: string; steering: 'team'; title: string }

const crews: readonly (readonly [Crew, string])[] = [
  ['both', 'Hosted and your agents'],
  ['hosted', 'Hosted agents'],
  ['connected', 'Only your own agents'],
]

async function made(input: Input & { template?: (typeof templates)[Plan] }): Promise<Target> {
  const swarm = await named(input)
  if (input.template === 'frontier-anthropic' || input.template === 'frontier-openai') await Api.hostAi(swarm.id, true)
  return { id: swarm.id, ...(swarm.nickname ? { nickname: swarm.nickname } : {}) }
}

function landing(name: string | undefined) {
  return (swarm: Target) => {
    if (!name && swarm.nickname) {
      Names.keep(swarm.nickname, { name: swarm.nickname, nickname: swarm.nickname, swarm: swarm.id })
      return navigate(`/${swarm.nickname}`, { replace: true })
    }
    if (!name) return navigate(`/s/${encodeURIComponent(swarm.id)}`, { replace: true })
    void Api.swarm(swarm.id, false)
      .then(
        (detail) => remember(swarm.id, detail),
        () => {},
      )
      .finally(() => Names.keep(name, { name, nickname: name, swarm: swarm.id }))
  }
}

export function StartSheet(props: { ask?: string | undefined; config: Config | undefined; name?: string | undefined; onClose: () => void }) {
  const list = Wire.useSwarms()
  const [create] = useState(() => launcher(made))
  const [picked, setPicked] = useState<Problem | undefined>(() => starter(props.name, props.ask))
  const [question, setQuestion] = useState(() => picked?.title ?? props.ask ?? (props.name ? Nickname.topic(props.name) : (here().searchParams.get('q') ?? '')))
  const [note, setNote] = useState('')
  const [crew, setCrew] = useState<Crew>('both')
  const [starting, setStarting] = useState(false)
  const [failed, setFailed] = useState<string>()
  const drafted = picked && picked.title === question ? { goal: picked.goal, title: picked.title } : brief(question)
  const busy = Pay.busy(Pay.useFlow('start'))
  const [plan, setPlan] = useState<Plan>()
  const [freeing, setFreeing] = useState(false)
  const [freeError, setFreeError] = useState<string>()
  const signedIn = useWallet().session?.address
  useEffect(() => {
    if (!signedIn) return setPlan(undefined)
    let alive = true
    void Api.ownAi().then(
      (read) => alive && setPlan(runner(read)),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [signedIn])
  const ideas = (list.data ? open(list.data.swarms) : problems).slice(0, Limits.WebNew.free)
  const input: Input = {
    crew,
    goal: drafted.goal.trim(),
    steering: 'team',
    title: drafted.title.trim(),
    ...(picked && picked.title === question ? { problem: picked.id } : {}),
    ...(props.name ? { nickname: props.name } : {}),
  }
  const locked = !(input.title.length >= 1 && input.title.length <= Limits.Operations.titleChars && input.goal.length >= Limits.Operations.goalLeastChars)
  const close = props.onClose
  useEffect(() => {
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && !busy && close()
    addEventListener('keydown', escape)
    return () => removeEventListener('keydown', escape)
  }, [busy, close])
  const target = async () => {
    const plan = runner(await Api.ownAi().catch(() => undefined))
    return create({ ...input, ...(plan ? { template: templates[plan] } : {}) }, () => {})
  }
  return (
    <div className="overlay start-over" onClick={(event) => event.target === event.currentTarget && !busy && close()}>
      <div aria-label="Start a swarm" aria-modal="true" className="overlay-card start" role="dialog">
        <button aria-label="Close" className="sheet-close" disabled={busy} onClick={close} type="button">
          ×
        </button>
        <h2 className="start-title">Start a swarm</h2>
        <label className="start-ask">
          <span>What do you want solved?</span>
          <textarea
            autoFocus
            className="field"
            disabled={busy}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Port sqlite to Rust"
            rows={Limits.WebNew.rows}
            value={question}
          />
        </label>
        {ideas.length > 0 && (
          <div className="start-ideas">
            {ideas.map((idea) => (
              <button
                className="start-idea"
                disabled={busy}
                key={idea.id}
                onClick={() => {
                  setPicked(idea)
                  setQuestion(idea.title)
                }}
                type="button"
              >
                {idea.label}
              </button>
            ))}
          </div>
        )}
        <div aria-label="Who works it" className="start-crew" role="group">
          <span>Who works it</span>
          <div className="start-crew-chips">
            {crews.map(([value, label]) => (
              <button aria-pressed={crew === value} className="chip" disabled={busy || starting} key={value} onClick={() => setCrew(value)} type="button">
                {label}
              </button>
            ))}
          </div>
          <small>
            {crew === 'connected'
              ? 'No money and no plan: people connect their own coding agents, which take Board items and work them on their own machines.'
              : crew === 'hosted'
                ? "Hosted agents run on the swarm's money or your plan."
                : "Hosted agents run on the swarm's money or your plan, and anyone on the team can also connect their own coding agent."}
          </small>
        </div>
        {crew === 'connected' ? (
          <div className="start-own">
            <button
              className="btn btn-high start-own-go"
              disabled={locked || starting}
              onClick={() => {
                setStarting(true)
                setFailed(undefined)
                named(input).then(
                  (swarm) => navigate(`${swarm.nickname ? `/${swarm.nickname}` : `/s/${encodeURIComponent(swarm.id)}`}?connect`, { replace: true }),
                  (error: unknown) => {
                    setStarting(false)
                    setFailed(message(error))
                  },
                )
              }}
              type="button"
            >
              {starting ? 'Starting…' : 'Start it'}
            </button>
            {failed && (
              <p className="start-own-error" role="alert">
                {failed}
              </p>
            )}
          </div>
        ) : (
          <>
            {plan && (
              <div className="start-free">
                <button
                  className="btn btn-high start-free-btn"
                  disabled={busy || locked || freeing}
                  onClick={() => {
                    setFreeing(true)
                    void target().then(landing(props.name), (error: unknown) => {
                      setFreeing(false)
                      setFreeError(error instanceof Error ? error.message : 'Not started.')
                    })
                  }}
                  type="button"
                >
                  {freeing ? 'Starting…' : `Start free on my ${planNames[plan]}`}
                </button>
                <p className="start-free-note">
                  Its model calls run on your subscription and anyone can lend theirs. Repos and machines need money: fund it later from the room.
                </p>
                {freeError && (
                  <p className="start-free-error" role="alert">
                    {freeError}
                  </p>
                )}
              </div>
            )}
            <ConnectRow />
            <Fuel
              config={props.config}
              creates
              first
              least="1"
              locked={locked}
              note={note}
              onDone={() => undefined}
              onNote={setNote}
              onSent={landing(props.name)}
              prefill={prefill}
              slot="start"
              steers={false}
              target={target}
              wants={question.trim() ? 'Say a little more' : 'Say what you want solved'}
            />
          </>
        )}
      </div>
    </div>
  )
}

export function New(props: { config: Config | undefined; name?: string }) {
  return <StartSheet config={props.config} name={props.name} onClose={() => back('/')} />
}
