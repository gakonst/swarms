import { useEffect, useState } from 'react'
import { signing, type Config, type OwnAi, type Plan, type Steering } from '../shared/Api.ts'
import * as Drive from '../shared/Drive.ts'
import * as Nickname from '../shared/Nickname.ts'
import type { Problem } from '../shared/ResearchBrief.ts'
import * as Api from './api.ts'
import { here, site } from './boot.ts'
import { Box } from './Box.tsx'
import { Card, fromProblem, pill } from './Card.tsx'
import type { Target } from './Contribute.tsx'
import { remember, useWallet } from './hooks.ts'
import { launcher } from './launch.ts'
import * as Names from './names.ts'
import * as Pay from './pay.ts'
import { brief, open, problems } from './research.ts'
import { Back, Link, navigate, useCanBack } from './router.tsx'
import { Steered } from './Steering.tsx'
import * as Wire from './wire.ts'
import * as Limits from '../shared/Limits.ts'

const prefill = { amount: '5', note: '', token: undefined } as const

function asked(): Engine | undefined {
  const runs = here().searchParams.get('runs')
  return engines.find(([name]) => name === runs)?.[0]
}

function starter() {
  const asked = here().searchParams.get('q')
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

type Engine = 'claude' | 'codex' | 'credit' | 'antigravity'

const engines: readonly (readonly [Engine, string, string])[] = [
  ['claude', 'My Claude', 'Your Claude Pro or Max plan runs the agents.'],
  ['codex', 'My ChatGPT', 'Your ChatGPT Plus or Pro plan runs the agents, on Codex.'],
  ['credit', 'Credit', "Claude Fable 5.2, paid from what riders put in."],
  ['antigravity', 'My Gemini', 'Gemini on your Antigravity plan.'],
]

const templates = { antigravity: 'antigravity', claude: 'frontier-anthropic', codex: 'frontier-openai' } as const

function hosted(engine: Engine): engine is Plan & Engine {
  return engine === 'claude' || engine === 'codex'
}

function useOwn() {
  const wallet = useWallet()
  const [read, setRead] = useState<OwnAi>()
  useEffect(() => {
    if (wallet.address) void Api.ownAi().then(setRead, () => {})
  }, [wallet.address])
  return read
}

function linked(read: OwnAi | undefined, engine: Engine) {
  if (engine === 'credit') return true
  return signing(read?.plans[engine], Date.now()).at === 'signed-in'
}

function useEngine(read: OwnAi | undefined) {
  const [picked, setPicked] = useState<Engine | undefined>(asked)
  const mine = (['claude', 'codex'] as const).find((plan) => linked(read, plan))
  return [picked ?? mine ?? 'credit', setPicked] as const
}

function waiting(read: OwnAi | undefined, engine: Engine) {
  if (!read || linked(read, engine) || engine === 'antigravity') return undefined
  return `Connect your ${Drive.planName(engine === 'credit' ? 'claude' : engine)} plan first`
}

function Runs(props: { disabled?: boolean; engine: Engine; onPick: (engine: Engine) => void; read: OwnAi | undefined }) {
  const hint = engines.find(([name]) => name === props.engine)?.[2]
  const off = !linked(props.read, props.engine)
  return (
    <div className="runs-on">
      <div aria-label="Runs on" className="runs-chips" role="radiogroup">
        {engines.map(([name, label]) => (
          <label data-on={props.engine === name} data-linked={name !== 'credit' && linked(props.read, name)} key={name}>
            <input checked={props.engine === name} disabled={props.disabled} name="engine" onChange={() => props.onPick(name)} type="radio" value={name} />
            {label}
          </label>
        ))}
      </div>
      <p className="runs-note">
        {hint}
        {props.engine !== 'credit' && (off ? <> <Link to={Drive.ownAi}>Connect it →</Link></> : ' Riders’ money pays only for machines and tools.')}
      </p>
    </div>
  )
}

function Steer(props: { disabled?: boolean; onPick: (steering: Steering) => void; steering: Steering }) {
  return (
    <details className="steer-more">
      <summary>{props.steering === 'team' ? 'Steered by you and whoever you add' : 'Steered by every rider'}</summary>
      <Steered disabled={!!props.disabled} onPick={props.onPick} steering={props.steering} />
    </details>
  )
}

const recall = `Read my recent prompts in ~/.claude/history.jsonl and ~/.codex/history.jsonl (whichever exist, the last few hundred lines). Find the 3 to 5 themes I keep coming back to. For each, propose one open problem a public swarm of AI agents could work on in the open: a benchmark, a proof, a faster tool or a dataset. Leave out names, secrets, code and anything private. Reply with one line per idea: the theme, then a link ${site()}/new?q= followed by a URL-encoded one-sentence goal.`

function Recall() {
  const [copied, setCopied] = useState(false)
  const copy = () => void navigator.clipboard.writeText(recall).then(() => setCopied(true), () => setCopied(false))
  return (
    <p className="own-recall">
      <button className="btn btn-medium" onClick={copy} type="button">{copied ? 'Copied ✓' : 'Copy prompt'}</button>
      <span>Out of ideas? Paste it into Claude Code or Codex: it reads your own history and suggests swarms.</span>
    </p>
  )
}

async function host(engine: Engine, swarm: { id: string }) {
  if (hosted(engine)) await Api.hostAi(swarm.id, true)
}

function useLaunch(slot: string, title: string, goal: string, problem: string | undefined, steering: Steering, nickname: string | undefined, engine: Engine) {
  const [launch] = useState(() =>
    launcher((input: Parameters<typeof Api.create>[0]) =>
      named(input).then(async (swarm): Promise<Target> => {
        await host(input.template === 'frontier-openai' ? 'codex' : input.template === 'frontier-anthropic' ? 'claude' : 'credit', swarm)
        return { id: swarm.id, ...(swarm.nickname ? { nickname: swarm.nickname } : {}) }
      }),
    ),
  )
  const input = { steering, goal: goal.trim(), title: title.trim(), ...(problem ? { problem } : {}), ...(nickname ? { nickname } : {}), ...(engine === 'credit' ? {} : { template: templates[engine] }) }
  return {
    busy: Pay.busy(Pay.useFlow(slot)),
    locked: !(input.title.length >= 1 && input.title.length <= Limits.Operations.titleChars && input.goal.length >= Limits.Operations.goalLeastChars),
    target: () => launch(input, () => {}),
  }
}

function landing(name: string | undefined) {
  return (swarm: Target) => {
    if (!name && swarm.nickname) {
      Names.keep(swarm.nickname, { name: swarm.nickname, nickname: swarm.nickname, swarm: swarm.id })
      return navigate(`/${swarm.nickname}`, { replace: true })
    }
    if (!name) return navigate(`/s/${encodeURIComponent(swarm.id)}`, { replace: true })
    void Api.swarm(swarm.id, false)
      .then((detail) => remember(swarm.id, detail), () => {})
      .finally(() => Names.keep(name, { name, nickname: name, swarm: swarm.id }))
  }
}

function Address(props: { name: string | undefined }) {
  if (!props.name) return null
  return <p className="new-name">{site().replace(/^https?:\/\//, '')}/<b>{props.name}</b></p>
}

export function New(props: { config: Config | undefined; name?: string }) {
  const [picked] = useState(() => (props.name ? problems.find((problem) => problem.id === props.name) : starter()))
  return picked ? <Seed config={props.config} name={props.name} problem={picked} /> : <Own config={props.config} name={props.name} />
}

function Seed(props: { config: Config | undefined; name: string | undefined; problem: Problem }) {
  const problem = props.problem
  const [note, setNote] = useState('')
  const [steering, setSteering] = useState<Steering>('team')
  const read = useOwn()
  const [engine, setEngine] = useEngine(read)
  const id = `idea:${problem.id}`
  const launch = useLaunch(id, problem.title, problem.goal, problem.id, steering, props.name, engine)
  const backed = useCanBack()

  return (
    <article className="page idea-page">
      <div className="idea">
        <Back className="idea-back" to="/ideas">{backed ? '← Back' : '← All swarms'}</Back>
        <div className="idea-head idea-seed">
          <header className="idea-info">
            <h1>{problem.title}</h1>
            <p className="idea-kind" data-mood="new"><i />{pill('Not started')}</p>
            <p className="idea-pitch">{problem.hint}</p>
            <p className="idea-brief">{problem.goal}</p>
            <Address name={props.name} />
          </header>
          <Box
            config={props.config}
            creates
            extra={
              <>
                <Runs disabled={launch.busy} engine={engine} onPick={setEngine} read={read} />
                <Steer disabled={launch.busy} onPick={setSteering} steering={steering} />
              </>
            }
            first
            focus={0}
            least="1"
            locked={launch.locked || !!waiting(read, engine)}
            members={[]}
            note={note}
            onDone={() => undefined}
            onNote={setNote}
            onOpen={() => undefined}
            onSent={landing(props.name)}
            open
            prefill={prefill}
            shared={false}
            swarm={{ balance: '0', contributors: 0, id, remaining: '0', status: 'funding', title: problem.title, why: null }}
            target={launch.target}
            wants={waiting(read, engine)}
          />
        </div>
      </div>
    </article>
  )
}

function Own(props: { config: Config | undefined; name: string | undefined }) {
  const list = Wire.useSwarms()
  const [question, setQuestion] = useState(() => (props.name ? Nickname.topic(props.name) : (here().searchParams.get('q') ?? '')))
  const [note, setNote] = useState('')
  const drafted = brief(question)
  const [steering, setSteering] = useState<Steering>('team')
  const read = useOwn()
  const [engine, setEngine] = useEngine(read)
  const launch = useLaunch('own', drafted.title, drafted.goal, undefined, steering, props.name, engine)
  const free = (list.data ? open(list.data.swarms) : problems).slice(0, Limits.WebNew.free)

  return (
    <div className="page own-page">
      <h1>What breakthrough are you after?</h1>
      <Address name={props.name} />
      <label className="own-ask">
        <span className="sr-only">Your problem</span>
        <textarea autoFocus disabled={launch.busy} id="question" onChange={(event) => setQuestion(event.target.value)} placeholder="e.g. Find the cheapest way to make clean drinking water at home" rows={Limits.WebNew.rows} value={question} />
      </label>
      <Recall />
      <div className="own-box">
        <Box
            config={props.config}
            creates
            extra={
              <>
                <Runs disabled={launch.busy} engine={engine} onPick={setEngine} read={read} />
                <Steer disabled={launch.busy} onPick={setSteering} steering={steering} />
              </>
            }
            first
            focus={0}
            least="1"
            locked={launch.locked || !!waiting(read, engine)}
            members={[]}
            note={note}
            onDone={() => undefined}
            onNote={setNote}
            bare
            onOpen={() => undefined}
            onSent={landing(props.name)}
            open
            prefill={prefill}
            shared={false}
            swarm={{ balance: '0', contributors: 0, id: 'own', remaining: '0', status: 'funding', title: drafted.title, why: null }}
            target={launch.target}
            wants={waiting(read, engine) ?? (question.trim() ? 'Say a little more first' : "Say what you're after first")}
          />
      </div>
      {free.length > 0 && (
        <section className="own-ideas">
          <h2>Or ride one of these</h2>
          <ul className="cards cards-small">{free.map((problem) => <Card idea={fromProblem(problem)} key={problem.id} />)}</ul>
        </section>
      )}
    </div>
  )
}
