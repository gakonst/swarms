import { useCallback, useEffect, useRef, useState } from 'react'
import { signing, type Config, type OwnAi, type Plan } from '../shared/Api.ts'
import type { Crew } from '../shared/Drive.ts'
import * as Limits from '../shared/Limits.ts'
import { decimal, units } from '../shared/Memo.ts'
import * as Nickname from '../shared/Nickname.ts'
import type { Problem } from '../shared/ResearchBrief.ts'
import type { Chosen } from '../shared/Setup.ts'
import { Alert, explain } from './Alert.tsx'
import { AmountPick } from './AmountPick.tsx'
import * as Amount from './amount.ts'
import * as Api from './api.ts'
import { here } from './boot.ts'
import { ConnectRow } from './Connect.tsx'
import { choose, pay, type Target } from './Contribute.tsx'
import { usd } from './format.ts'
import { message, remember, useFunding, useWallet } from './hooks.ts'
import { launcher } from './launch.ts'
import * as Names from './names.ts'
import { useDialog, useLayer } from './Overlay.tsx'
import * as Pay from './pay.ts'
import { brief, open, problems } from './research.ts'
import { back, navigate } from './router.tsx'
import * as Start from './start.ts'
import * as Wallet from './wallet.ts'
import * as Wire from './wire.ts'
import './plain.css'

const order: readonly Plan[] = ['claude', 'codex', 'antigravity']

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
  return order.find((plan) => signing(read?.plans[plan], Date.now()).at === 'signed-in') ?? null
}

type Input = { crew: Crew; goal: string; nickname?: string; problem?: string; template?: Chosen; title: string }

async function made(input: Input): Promise<Target> {
  const swarm = await named(input)
  if (input.template === 'frontier-anthropic' || input.template === 'frontier-openai') await Api.hostAi(swarm.id, true)
  return { id: swarm.id, ...(swarm.nickname ? { nickname: swarm.nickname } : {}), ...(swarm.wallet ? { wallet: swarm.wallet } : {}) }
}

function landing(name: string | undefined) {
  return (swarm: Target) => {
    if (!name && swarm.nickname) {
      Names.keep(swarm.nickname, { name: swarm.nickname, nickname: swarm.nickname, swarm: swarm.id })
      return navigate('/' + swarm.nickname, { replace: true })
    }
    if (!name) return navigate('/s/' + encodeURIComponent(swarm.id), { replace: true })
    void Api.swarm(swarm.id, false)
      .then(
        (detail) => remember(swarm.id, detail),
        () => {},
      )
      .finally(() => Names.keep(name, { name, nickname: name, swarm: swarm.id }))
  }
}

function home(swarm: Target) {
  return swarm.nickname ? '/' + swarm.nickname : '/s/' + encodeURIComponent(swarm.id)
}

function drafted(ask: string, picked: Problem | undefined) {
  return picked && picked.title === ask ? { goal: picked.goal.trim(), problem: picked.id, title: picked.title.trim() } : { ...brief(ask), problem: undefined }
}

function valid(ask: string, picked: Problem | undefined) {
  const { goal, title } = drafted(ask, picked)
  return title.trim().length >= 1 && title.trim().length <= Limits.Operations.titleChars && goal.trim().length >= Limits.Operations.goalLeastChars
}

function tell(error: unknown): Start.Told {
  const told = explain(message(error))
  return { title: told.why === 'other' && told.detail ? told.detail : told.title, why: told.why }
}

const prefill = { amount: String(Number(Amount.rideLeast)), token: undefined } as const

export function StartSheet(props: { ask?: string | undefined; config: Config | undefined; name?: string | undefined; onClose: () => void }) {
  const list = Wire.useSwarms()
  const wallet = useWallet()
  const [create] = useState(() => launcher(made))
  const [picked, setPicked] = useState<Problem | undefined>(() => starter(props.name, props.ask))
  const [now, setNow] = useState<Start.State>(() => {
    const ask = picked?.title ?? props.ask ?? (props.name ? Nickname.topic(props.name) : (here().searchParams.get('q') ?? ''))
    return Start.draft({ amount: prefill.amount, ask, open: true, plan: null, priced: true, signed: !!Wallet.snapshot().session, valid: valid(ask, picked) })
  })
  const [, add, reset] = useFunding(props.config)
  const live = useRef(now)
  const swarm = useRef<Target | undefined>(undefined)
  const enter = useRef<(from: Start.State, to: Start.State) => void>(() => {})
  const send = useCallback((event: Start.Event) => {
    const from = live.current
    const to = Start.next(from, event)
    if (!to) return
    live.current = to
    setNow(to)
    enter.current(from, to)
  }, [])
  const form = now.form
  const input = (form: Start.Form): Input => {
    const { goal, problem, title } = drafted(form.ask, picked)
    const template = Start.template(form)
    return {
      crew: Start.crew(form),
      goal,
      title,
      ...(problem ? { problem } : {}),
      ...(props.name ? { nickname: props.name } : {}),
      ...(template ? { template } : {}),
    }
  }
  const build = async (form: Start.Form) => {
    const made = await create(input(form), () => {})
    swarm.current = made
    send({ swarm: made.id, type: 'made' })
    return made
  }
  enter.current = (from, to) => {
    const config = props.config
    if (!config) return
    const asked = from.at === 'choosing' || from.at === 'failed'
    if (to.form.way === 'money') {
      if (asked && (to.at === 'signing' || to.at === 'creating')) {
        reset()
        void pay({
          add: async () => {
            send({ type: 'funding' })
            const done = await add()
            if (done?.at === 'added') send({ type: 'funded' })
            return done
          },
          amount: to.form.amount,
          config,
          creates: true,
          note: '',
          picked: undefined,
          slot: 'start',
          target: () => build(to.form),
        })
      }
      if (from.at === 'failed' && to.at === 'counting' && Pay.can(to.swarm, { type: 'retry' })) void Pay.retry(to.swarm)
      return
    }
    if (asked && to.at === 'signing')
      void Wallet.signIn(config)
        .then(() => Api.ownAi().catch(() => undefined))
        .then(
          (read) => send({ plan: runner(read), type: 'signed' }),
          (error: unknown) => {
            const told = tell(error)
            send({ error: told.title, type: 'failed', why: told.why })
          },
        )
    if (to.at === 'creating' && from.at !== 'creating')
      void build(to.form).catch((error: unknown) => {
        const told = tell(error)
        send({ error: told.title, type: 'failed', why: told.why })
      })
  }
  const signed = wallet.session?.address
  useEffect(() => {
    send({ signed: !!signed, type: 'session' })
    if (!signed) return send({ plan: null, type: 'plan' })
    let alive = true
    void Api.ownAi().then(
      (read) => alive && send({ plan: runner(read), type: 'plan' }),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [signed])
  useEffect(
    () =>
      Pay.listen((slot, act) => {
        const at = live.current
        const recount = at.at === 'failed' && at.fix === 'recount' && at.swarm === slot
        if (at.form.way !== 'money' || (!Start.busy(at) && !recount)) return
        if (slot !== 'start' && !('swarm' in at && slot === at.swarm)) return
        const event = Start.heard(act, act.at === 'failed' ? tell(act.error) : { title: '', why: 'other' })
        if (event) send(event)
      }),
    [],
  )
  useEffect(() => {
    if (now.at !== 'started') return
    const made = swarm.current ?? { id: now.swarm }
    const own = now.form.way === 'own'
    const timer = setTimeout(() => (own ? navigate(home(made) + '?connect', { replace: true }) : landing(props.name)(made)), Limits.WebNew.startedMs)
    return () => clearTimeout(timer)
  }, [now.at])
  const busy = Start.busy(now)
  const locked = !Start.editable(now)
  const close = props.onClose
  const card = useDialog(() => !busy && close())
  useLayer(props.ask !== undefined, close)
  const ideas = (list.data ? open(list.data.swarms) : problems).slice(0, Limits.WebNew.free)
  const ways = Start.ways.filter(([way]) => way !== 'plan' || props.config?.ownAi !== false)
  const view = Start.view(now)
  const token = choose(form.amount, wallet.balances)
  const held = wallet.balances[token]
  const source =
    form.way !== 'money' || locked
      ? undefined
      : !signed
        ? 'Pays with Tempo ID'
        : held === undefined
          ? undefined
          : form.priced && held < units(form.amount)
            ? 'You have ' + usd(decimal(held)) + '. Adds funds first.'
            : 'From your ' + usd(decimal(held)) + ' balance'
  const showConnect = (form.way === 'plan' || now.at === 'connecting') && props.config?.ownAi !== false
  const hint = form.way === 'plan' && !form.plan ? 'Free: model calls run on your Claude, OpenAI, or Gemini plan. Connect one below.' : Start.said(form)
  const short = form.way === 'money' && !locked && !!signed && held !== undefined && form.priced && held < units(form.amount)
  useEffect(() => {
    if (short && props.config) Wallet.primeFunds(props.config)
  }, [short])
  const press = () => {
    if (now.at === 'choosing') return send({ type: 'start' })
    if (now.at !== 'failed') return
    if (now.fix === 'open' && now.swarm) return navigate(home(swarm.current ?? { id: now.swarm }), { replace: true })
    send({ type: 'retry' })
  }
  return (
    <div className="overlay start-over" onClick={(event) => event.target === event.currentTarget && !busy && close()}>
      <div aria-label="Start a swarm" aria-modal="true" className="overlay-card start" data-at={now.at} ref={card} role="dialog">
        <button aria-label="Close" className="sheet-close" disabled={busy} onClick={close} type="button">
          ×
        </button>
        <div className="start-head">
          <h2 className="start-title">Start a swarm</h2>
          <p className="start-sub">Lend your AI plan's spare tokens, plug in your own agent, or chip in $1+.</p>
        </div>
        <label className="start-ask">
          <span>What do you want solved?</span>
          <textarea
            autoFocus
            className="field"
            disabled={locked}
            onChange={(event) => send({ ask: event.target.value, type: 'ask', valid: valid(event.target.value, picked) })}
            placeholder="Port sqlite to Rust"
            rows={Limits.WebNew.rows}
            value={form.ask}
          />
        </label>
        {!form.ask.trim() && ideas.length > 0 && (
          <div className="start-ideas">
            {ideas.map((idea) => (
              <button
                className="start-idea"
                key={idea.id}
                onClick={() => {
                  setPicked(idea)
                  send({ ask: idea.title, type: 'ask', valid: valid(idea.title, idea) })
                }}
                type="button"
              >
                {idea.label}
              </button>
            ))}
          </div>
        )}
        <fieldset className="start-how" disabled={locked}>
          <legend>How it runs</legend>
          <div aria-label="How it runs" className="start-ways" role="radiogroup">
            {ways.map(([way, label]) => (
              <button aria-checked={form.way === way} className="start-way" key={way} onClick={() => send({ type: 'way', way })} role="radio" type="button">
                {label}
              </button>
            ))}
          </div>
          {now.at === 'connecting' && view.note ? <Alert title={view.note.title} tone={view.note.tone} /> : <p className="start-said">{hint}</p>}
          {form.way === 'money' && (
            <AmountPick
              disabled={busy}
              onChange={(amount) => send({ amount, priced: Amount.valid(amount, Amount.rideLeast), type: 'amount' })}
              value={form.amount}
            />
          )}
          {showConnect && <ConnectRow heading={null} onLinked={(read) => send({ plan: runner(read), type: 'plan' })} />}
          {form.way !== 'own' && now.at !== 'connecting' && (
            <label className="start-open">
              <input checked={form.open} onChange={(event) => send({ open: event.target.checked, type: 'open' })} type="checkbox" />
              <span>Let people connect their own agents too</span>
            </label>
          )}
        </fieldset>
        {view.note && now.at !== 'connecting' && <Alert title={view.note.title} tone={view.note.tone} />}
        {view.button ? (
          <button aria-busy={busy || undefined} className="btn btn-high start-go" disabled={!view.button.live || !props.config} onClick={press} type="button">
            {!props.config && view.button.live ? 'Loading…' : view.button.label}
          </button>
        ) : (
          <button className="start-back" onClick={() => send({ type: 'cancel' })} type="button">
            Not now
          </button>
        )}
        {source && <p className="start-source">{source}</p>}
      </div>
    </div>
  )
}

export function New(props: { config: Config | undefined; name?: string }) {
  return <StartSheet config={props.config} name={props.name} onClose={() => back('/')} />
}
