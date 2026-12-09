import { useEffect, useState } from 'react'
import type { Config, NodeView } from '../shared/Api.ts'
import type * as Tree from '../shared/Tree.ts'
import { Alert, explain } from './Alert.tsx'
import * as Api from './api.ts'
import { here } from './boot.ts'
import { Add, lines, Talk } from './Channel.tsx'
import { Pendings } from './Compose.tsx'
import { asked, Fuel, usePrime, valid } from './Contribute.tsx'
import { duration, short, spent, stamp, usd } from './format.ts'
import * as Grove from './grove.ts'
import { useAttempt, useWallet } from './hooks.ts'
import { Inline, Markdown } from './Markdown.tsx'
import { Overlay } from './Overlay.tsx'
import * as Pay from './pay.ts'
import { Link, useBase, useQuery } from './router.tsx'
import { Mark, word } from './Tree.tsx'
import { why } from './why.ts'
import * as Limits from '../shared/Limits.ts'

function words(spec: string) {
  return spec
    .replace(/^#[^\n]*\n+/, '')
    .replace(/\`\`\`lean[\s\S]*?\`\`\`/g, '')
    .trim()
}

function noun(node: Tree.Node) {
  return node.form === 'goal' ? 'the whole swarm' : node.form === 'triage' ? 'triage' : `this ${node.form}`
}

function Checked(props: { check: Tree.Check; title: string }) {
  const check = props.check
  const repo = `https://github.com/${check.repo}`
  return (
    <section className="node-part node-check">
      <h3>{props.title}</h3>
      <dl>
        <dt>Commit</dt>
        <dd>
          <a href={`${repo}/commit/${check.commit}`} rel="noreferrer" target="_blank">
            {check.commit.slice(0, Limits.Web.shaChars)}
          </a>
        </dd>
        <dt>Theorem</dt>
        <dd>
          <code>{check.theorem}</code>
        </dd>
        <dt>Statement</dt>
        <dd>
          <code>{check.statement}</code>
        </dd>
        <dt>Axioms</dt>
        <dd>{check.axioms.join(', ')}</dd>
        <dt>Lean</dt>
        <dd>{check.toolchain}</dd>
        <dt>Mathlib</dt>
        <dd>
          <code>{check.mathlib.slice(0, Limits.Web.shaChars)}</code>
        </dd>
        <dt>Checker</dt>
        <dd>{check.checker}</dd>
        <dt>Command</dt>
        <dd>
          <code>{check.command}</code>
        </dd>
        <dt>Exit code</dt>
        <dd>{check.exitCode}</dd>
        <dt>Took</dt>
        <dd>{duration(check.durationMs)}</dd>
        <dt>Content</dt>
        <dd>
          <code title={check.contentHash}>{short(check.contentHash)}</code>
        </dd>
      </dl>
      <a className="node-run" href={check.url} rel="noreferrer" target="_blank">
        The checked run, {stamp(check.at)} ↗
      </a>
    </section>
  )
}

export function verb(node: Tree.Node) {
  return node.form === 'goal' ? 'Back the whole swarm' : node.form === 'lemma' ? 'Back this lemma' : `Back ${noun(node)}`
}

const prefilled = asked

const rideTarget = (swarm: string, node: Tree.Node, wallet?: `0x${string}` | null) => ({
  id: swarm,
  node: node.id,
  wallet,
  ...(node.form === 'goal' ? {} : { title: node.title }),
})

export function RideFuel(props: {
  compact?: boolean
  config: Config | undefined
  focus?: number | undefined
  node: Tree.Node
  onClose?: () => void
  onDone: () => void
  swarm: string
  wallet?: `0x${string}` | null | undefined
}) {
  const [prefill] = useState(() => asked())
  const target = rideTarget(props.swarm, props.node, props.wallet)
  return (
    <Fuel
      compact={props.compact}
      config={props.config}
      ended={Grove.closed(props.node) ? 'This item has ended. Back the whole swarm instead.' : undefined}
      focus={props.focus}
      known={target}
      note=""
      onClose={props.onClose}
      onDone={props.onDone}
      onNote={() => {}}
      prefill={prefill}
      slot={Pay.slot(props.swarm, props.node.id)}
      steers={false}
      target={() => Promise.resolve(target)}
    />
  )
}

export function Ride(props: {
  anchor?: HTMLElement | null | undefined
  config: Config | undefined
  node: Tree.Node
  onClose: () => void
  onDone: () => void
  swarm: string
  wallet?: `0x${string}` | null | undefined
}) {
  const root = props.node.form === 'goal'
  return (
    <Overlay className="ride" label={verb(props.node)} onClose={props.onClose} sheet>
      <h3>{root ? 'Back it' : props.node.title}</h3>
      <RideFuel
        compact
        config={props.config}
        focus={1}
        node={props.node}
        onClose={props.onClose}
        onDone={props.onDone}
        swarm={props.swarm}
        wallet={props.wallet}
      />
    </Overlay>
  )
}

function Move(props: { mine: Tree.Funder; node: Tree.Node; nodes: Readonly<Record<string, Tree.Node>>; onDone: () => void; swarm: string }) {
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState(props.mine.amount.replace(/\.?0+$/, ''))
  const [state, run] = useAttempt()
  const targets = Object.values(props.nodes).filter((node) => node.id !== props.node.id && !Grove.closed(node) && node.form !== 'triage')
  const submit = async () => {
    if (await run(() => Api.moveNode(props.swarm, props.node.id, { amount: amount.trim(), to }))) props.onDone()
  }
  return (
    <details className="node-part node-form">
      <summary>Move your {usd(props.mine.amount)}</summary>
      <label className="node-field">
        <span>To</span>
        <select onChange={(event) => setTo(event.target.value)} value={to}>
          <option value="">Your free money in this swarm</option>
          {targets.map((node) => (
            <option key={node.id} value={node.id}>
              {node.form === 'goal' ? 'The whole swarm' : node.title}
            </option>
          ))}
        </select>
      </label>
      <label className="node-field">
        <span>Dollars</span>
        <input className="field" inputMode="decimal" onChange={(event) => setAmount(event.target.value.replace(',', '.').replace('$', ''))} value={amount} />
      </label>
      <button className="btn btn-medium" disabled={!valid(amount) || state.at === 'busy'} onClick={() => void submit()} type="button">
        {state.at === 'busy' ? 'Moving…' : 'Move it'}
      </button>
      {state.at === 'failed' && (
        <Alert title={explain(state.error).title} tone="bad">
          {explain(state.error).detail}
        </Alert>
      )}
    </details>
  )
}

export function NodePanel(props: {
  config: Config | undefined
  error: string | undefined
  nid: string
  nodes: Readonly<Record<string, Tree.Node>>
  now: number
  onChanged: () => void
  onRide: (anchor?: HTMLElement) => void
  swarm: string
  updates: readonly Tree.Delta[] | undefined
  view: NodeView | undefined
  wallet?: `0x${string}` | null | undefined
}) {
  const asked = useQuery('propose') !== null
  const onRide = props.onRide
  useEffect(() => {
    if (here().searchParams.has('ride')) onRide()
  }, [])
  const wallet = useWallet()
  Pay.useKept(Pay.slot(props.swarm, props.nid), () => onRide())
  const known = props.nodes[props.nid]
  const view = props.view
  const node: Tree.Node | undefined = view ?? known
  const base = useBase(props.swarm)
  const [prefill] = useState(prefilled)
  const watch = usePrime(props.config, node && !Grove.closed(node) && node.form !== 'triage' ? rideTarget(props.swarm, node, props.wallet) : undefined, {
    ...prefill,
    note: '',
  })
  const path = (nid: string) => `${base}/t/${nid}`
  if (!node)
    return (
      <div className="node" aria-busy={!props.error}>
        {props.error ? (
          <p className="tree-empty">{/not.found|no node/i.test(props.error) ? 'No node has this id.' : props.error}</p>
        ) : (
          <p className="tree-empty">Loading…</p>
        )}
      </div>
    )
  const trail = Grove.trail(props.nodes, node.id)
  const mine = view?.funders.find((funder) => funder.who.address && funder.who.address.toLowerCase() === (wallet.session?.address ?? wallet.address))
  const text = words(node.spec)
  const open = !Grove.closed(node)
  return (
    <div className="node" data-status={node.status}>
      {node.parent !== null && (
        <nav aria-label="Where it sits" className="crumbs node-crumbs">
          {trail.slice(0, -1).map((step, index) => (
            <span key={step.id}>
              {index > 0 && <i aria-hidden="true">›</i>}
              <Link keep to={path(step.id)}>
                <Inline text={step.title} />
              </Link>
            </span>
          ))}
        </nav>
      )}
      <h2 className="node-title">
        <Inline text={node.title} />
      </h2>
      <p className="node-status" data-status={node.status}>
        <Mark checking={node.run?.checking} status={node.status} />
        <b>{node.run?.checking ? 'Checking' : word(node.status)}</b> {why(node, props.nodes)}
      </p>
      <p className="node-money">
        <b>{usd(node.money.pledged)}</b> backed · {spent(node.money.spent)} spent · {usd(node.money.left)} left
        {node.children.length > 0 && <> · subtree {spent(node.money.subtree.spent)} spent</>}
      </p>
      {open && node.form !== 'triage' && (
        <div className="node-acts">
          <button className="btn btn-high node-ride-btn" onClick={(event) => props.onRide(event.currentTarget)} ref={watch} type="button">
            Back it
          </button>
          <Add asked={asked} config={props.config} key={`${node.id}:${asked}`} nodes={props.nodes} parent={node} swarm={props.swarm} wallet={props.wallet} />
        </div>
      )}
      {open && node.form !== 'triage' && <Pendings config={props.config} nodes={props.nodes} parent={node.id} swarm={props.swarm} />}
      {text && (
        <section className="node-part node-words">
          <Markdown text={text} />
        </section>
      )}
      {node.statement && (
        <section className="node-part">
          <h3>Lean statement{view?.review && <span className="node-review">statement under review</span>}</h3>
          <pre className="node-lean">
            <code>{node.statement}</code>
          </pre>
          <p className="fine">Frozen when it was posted. Proven only when the verifier builds a proof of exactly this.</p>
        </section>
      )}
      <details className="node-more">
        <summary>Details</summary>
        {node.proof && <Checked check={node.proof} title="Checked record" />}
        {node.end?.check && <Checked check={node.end.check} title="Checked refutation" />}
        {node.needs.length > 0 && (
          <section className="node-part">
            <h3>Needs</h3>
            <ul className="node-list">
              {node.needs.map((need) => {
                const found = props.nodes[need]
                return (
                  <li key={need}>
                    {found ? (
                      <Link keep to={path(need)}>
                        <Mark status={found.status} /> <Inline text={found.title} />
                      </Link>
                    ) : (
                      <Link keep to={path(need)}>
                        {need}
                      </Link>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        )}
        <section className="node-part">
          <h3>People</h3>
          <p>
            {node.by.agent === 'seed' ? (
              "Seeded by the swarm's authors"
            ) : node.by.agent ? (
              'Split off from its parent'
            ) : (
              <>
                Idea by{' '}
                <Link className="node-who" to={`/u/${node.by.address ?? node.by.handle}`}>
                  @{node.by.handle}
                </Link>
              </>
            )}
          </p>
          {(view?.funders ?? node.funders).length > 0 && (
            <ul className="node-list node-riders">
              {(view?.funders ?? node.funders).map((funder) => (
                <li key={`${funder.who.handle}:${funder.since}`}>
                  <Link className="node-who" to={`/u/${funder.who.address ?? funder.who.handle}`}>
                    @{funder.who.handle}
                  </Link>
                  <span>{usd(funder.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        {view && view.runs.length > 0 && (
          <section className="node-part">
            <h3>Spend by run</h3>
            <ol className="node-runs">
              {view.runs.map((run) => (
                <li key={run.task}>
                  <span className="node-run-head">
                    Run {run.k} · {spent(run.spent)} of {usd(run.budget)}
                    {run.outcome ? ` · ${run.outcome}` : ' · working'}
                    {run.commit && (
                      <>
                        {' '}
                        · <code>{run.commit.slice(0, Limits.Web.commitChars)}</code>
                      </>
                    )}
                  </span>
                  <Inline text={run.summary} />
                </li>
              ))}
            </ol>
          </section>
        )}
        {mine && Number(mine.amount) > 0 && open && <Move mine={mine} node={node} nodes={props.nodes} onDone={props.onChanged} swarm={props.swarm} />}
        <p className="node-soon">Bring your own agent or machine · coming soon</p>
      </details>
      <Talk
        doing={node.status === 'in flight' && !node.run?.checking ? node.run?.doing : null}
        empty="No messages yet. What its agents do lands here."
        lines={lines(node, view, props.updates)}
        now={props.now}
      />
    </div>
  )
}
