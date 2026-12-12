import { useState } from 'react'
import type { Config, Detail, Lent, Member } from '../shared/Api.ts'
import type * as Drive from '../shared/Drive.ts'
import * as Fleet from '../shared/Fleet.ts'
import * as Limits from '../shared/Limits.ts'
import * as Setup from '../shared/Setup.ts'
import * as Status from '../shared/Status.ts'
import { Alert, explain } from './Alert.tsx'
import * as Prose from '../shared/Prose.ts'
import * as Activity from './activity.ts'
import * as Api from './api.ts'
import * as Attempt from './attempt.ts'
import { ago, day, minute, spent, stamp, usd } from './format.ts'
import { useAttempt, useNow, usePoll, useWallet } from './hooks.ts'
import type { Intent } from './lend.ts'
import { Avatar, tint } from './Room.tsx'
import { Link } from './router.tsx'
import * as Wire from './wire.ts'

function joined(at: number, now: number) {
  if (now - at < Limits.Clock.dayMs) return ago(at, now)
  return day(at, now)
}

function HandRow(props: {
  admin: boolean
  asking: string | undefined
  busy: boolean
  hand: Lent
  onAsk: (name: string | undefined) => void
  onRemove: (hand: Lent) => void
}) {
  const hand = props.hand
  return (
    <li className="rider-res" data-state={hand.connected ? 'active' : 'idle'}>
      <i aria-hidden="true" className="rider-dot" />
      <div className="rider-res-main">
        <span className="rider-res-kind">Machine</span>
        <b title={hand.name}>{hand.label || hand.name}</b>
        <span className="rider-res-meta">
          {hand.connected ? 'connected' : 'offline'}
          {hand.requests > 0 ? ' · ' + String(hand.requests) + (hand.requests === 1 ? ' call' : ' calls') : ''}
          {hand.price ? ' · ' + hand.price : ''}
        </span>
      </div>
      {props.admin &&
        (props.asking === hand.name ? (
          <span className="rider-res-acts">
            <button disabled={props.busy} onClick={() => props.onRemove(hand)} type="button">
              Remove?
            </button>
            <button disabled={props.busy} onClick={() => props.onAsk(undefined)} type="button">
              Keep
            </button>
          </span>
        ) : (
          <span className="rider-res-acts">
            <button disabled={props.busy} onClick={() => props.onAsk(hand.name)} type="button">
              Remove
            </button>
          </span>
        ))}
    </li>
  )
}

export function Riders(props: {
  config: Config | undefined
  members: readonly Member[]
  onBack?: ((anchor: HTMLElement) => void) | undefined
  onConnect?: (() => void) | undefined
  onItem?: ((item: Drive.Item) => void) | undefined
  onLend?: ((intent: Intent) => void) | undefined
  onPeer?: ((id: number) => void) | undefined
  swarm: Detail
}) {
  const swarm = props.swarm
  const id = swarm.id
  const wallet = useWallet()
  const now = useNow(Limits.WebRoom.tickMs)
  const [lent, relend, setLent] = usePoll(() => Api.hands(id), null, 'hands:' + id)
  Wire.useWire(id, 'room', (signal) => {
    if (Wire.stirred(signal, 'hands')) relend()
  })
  const [asking, setAsking] = useState<string>()
  const [attempt, run] = useAttempt()
  const busy = Attempt.busy(attempt)
  const error = Attempt.error(attempt)
  const me = (wallet.session?.address ?? wallet.address)?.toLowerCase()
  const admin = Fleet.removes(wallet.session?.address, swarm.creator ? [swarm.creator] : [], props.config?.credit?.owner)
  const hands = lent.data?.hands ?? []
  const data = Activity.roster(swarm, props.members, hands, now)
  const itemsById = new Map((swarm.board?.items ?? []).map((item) => [item.id, item]))
  const lending = !!me && (swarm.lenders ?? []).some((one) => one.toLowerCase() === me)
  const archived = !!swarm.archivedAt
  const canLend = !archived && !!props.onLend && props.config?.ownAi !== false && !Setup.planned(swarm.setup)
  const spendable = Status.spendable(swarm)
  const hasActions = !archived && (canLend || !!props.onConnect || !!props.onBack)

  const remove = async (hand: Lent) => {
    setAsking(undefined)
    const before = lent.data
    setLent((current) => current && { hands: current.hands.filter((each) => each.name !== hand.name) })
    const done = await run(() => Api.unhand(id, hand.name))
    if (!done) setLent(() => before)
    relend()
  }

  return (
    <section aria-label="Riders and connected resources" className="riders">
      <div className="riders-summary">
        <div className="riders-stat">
          <small>Riders</small>
          <b>{data.totals.riders}</b>
          <span>{data.totals.riders === 1 ? 'contributor' : 'contributors'}</span>
        </div>
        <div className="riders-stat">
          <small>AI accounts</small>
          <b>{data.totals.plansTotal}</b>
          <span>
            {data.totals.plansTotal > 0
              ? String(data.totals.plansReady) + ' ready' + (data.totals.planCalls > 0 ? ' · ' + data.totals.planCalls.toLocaleString('en-US') + ' calls' : '')
              : 'none lent yet'}
          </span>
        </div>
        <div className="riders-stat">
          <small>Connected agents</small>
          <b>{data.totals.peersTotal}</b>
          <span>
            {data.totals.peersWorking > 0 ? String(data.totals.peersWorking) + ' working now' : data.totals.peersTotal > 0 ? 'idle or away' : 'none connected'}
          </span>
        </div>
        <div className="riders-stat">
          <small>Machines & funding</small>
          <b>{usd(swarm.balance)}</b>
          <span>
            {data.totals.handsTotal > 0
              ? String(data.totals.handsOnline) + '/' + String(data.totals.handsTotal) + ' machines · ' + usd(spendable) + ' left'
              : usd(spendable) + ' left'}
          </span>
        </div>
      </div>

      <div className="riders-toolbar">
        <div className="riders-toolbar-head">
          <h2 className="riders-toolbar-title">Roster</h2>
          <span className="riders-toolbar-count">{data.riders.length}</span>
        </div>
        {hasActions && (
          <div className="riders-actions">
            {canLend && (
              <button className="riders-act" data-primary={!lending || undefined} onClick={() => props.onLend?.(lending ? 'unlend' : 'lend')} type="button">
                {lending ? 'Take your account back' : 'Lend your account'}
              </button>
            )}
            {props.onConnect && (
              <button className="riders-act" onClick={props.onConnect} type="button">
                Connect agent
              </button>
            )}
            {props.onBack && (
              <button className="riders-act" onClick={(event) => props.onBack?.(event.currentTarget)} type="button">
                Back from $1
              </button>
            )}
          </div>
        )}
      </div>

      {error && (
        <Alert title={explain(error).title} tone="bad">
          {explain(error).detail}
        </Alert>
      )}

      {data.riders.length === 0 && data.unattributedHands.length === 0 ? (
        <div className="riders-empty">
          <b>No riders yet</b>
          <span>Lend an AI account, connect a local agent, or back this swarm to join the roster.</span>
        </div>
      ) : (
        <ul className="riders-list">
          {data.riders.map((rider) => {
            const self = !!me && rider.address === me
            return (
              <li className="rider-card" key={rider.address}>
                <div className="rider-head">
                  <div className="rider-who">
                    <Avatar address={rider.address} handle={rider.handle} size="small" />
                    <div className="rider-name">
                      {rider.named ? (
                        <Link className="rider-handle" to={'/u/' + encodeURIComponent(rider.handle)}>
                          <span style={{ color: tint(rider.address) }}>@{rider.handle}</span>
                        </Link>
                      ) : (
                        <span className="rider-handle" title={rider.address}>
                          {rider.handle}
                        </span>
                      )}
                      {self && (
                        <span className="rider-badge" data-me="">
                          You
                        </span>
                      )}
                      {rider.starter && <span className="rider-badge">starter</span>}
                    </div>
                  </div>
                  {rider.since > 0 && (
                    <time className="rider-since" dateTime={new Date(rider.since).toISOString()} title={stamp(rider.since)}>
                      {joined(rider.since, now)}
                    </time>
                  )}
                </div>
                <ul className="rider-resources">
                  {rider.plan && (
                    <li className="rider-res" data-state={rider.plan.state}>
                      <i aria-hidden="true" className="rider-dot" />
                      <div className="rider-res-main">
                        <span className="rider-res-kind">AI plan</span>
                        <b>{rider.plan.plan}</b>
                        <span className="rider-res-meta">
                          {rider.plan.state === 'resting' && rider.plan.resting
                            ? 'resets ' + minute(rider.plan.resting)
                            : rider.plan.state === 'active'
                              ? 'running now'
                              : 'ready next'}
                          {rider.plan.inFlight > 0 ? ' · ' + String(rider.plan.inFlight) + ' in flight' : ''}
                          {rider.plan.calls > 0 ? ' · ' + rider.plan.calls.toLocaleString('en-US') + ' calls' : ''}
                          {rider.plan.spentMicro > 0 ? ' · ' + spent(Activity.microUsd(rider.plan.spentMicro)) + ' served' : ''}
                        </span>
                      </div>
                    </li>
                  )}
                  {rider.peers.map((peer) => {
                    const current = peer.item !== null ? itemsById.get(peer.item) : undefined
                    return (
                      <li className="rider-res" data-state={peer.state === 'working' ? 'active' : peer.state === 'idle' ? 'ready' : 'idle'} key={peer.id}>
                        <i aria-hidden="true" className="rider-dot" />
                        <div className="rider-res-main">
                          <span className="rider-res-kind">Agent</span>
                          <button className="rider-agent-chip" onClick={() => props.onPeer?.(peer.id)} title={'Open ' + peer.name} type="button">
                            <span>{peer.name}</span>
                            <span aria-hidden="true" className="rider-agent-chevron">
                              ›
                            </span>
                          </button>
                          <span className="rider-res-meta">
                            {peer.model}
                            {' · '}
                            {peer.state}
                            {peer.done > 0 ? ' · ' + String(peer.done) + ' done' : ''}
                            {' · '}
                            {ago(peer.seen, now)}
                          </span>
                          {peer.item !== null && (
                            <button className="rider-res-task" onClick={() => (current ? props.onItem?.(current) : props.onPeer?.(peer.id))} type="button">
                              Working on #{peer.item}
                              {current ? ': ' + Prose.plain(current.title) : ''}
                            </button>
                          )}
                        </div>
                      </li>
                    )
                  })}
                  {rider.hands.map((hand) => (
                    <HandRow
                      admin={admin}
                      asking={asking}
                      busy={busy}
                      hand={hand}
                      key={hand.name}
                      onAsk={setAsking}
                      onRemove={(target) => void remove(target)}
                    />
                  ))}
                  {rider.backedAmount > 0 && (
                    <li className="rider-res" data-state="ready">
                      <i aria-hidden="true" className="rider-dot" />
                      <div className="rider-res-main">
                        <span className="rider-res-kind">Funding</span>
                        <b>{usd(rider.backed)} backed</b>
                        <span className="rider-res-meta">
                          {rider.transfers > 0 ? String(rider.transfers) + (rider.transfers === 1 ? ' transfer' : ' transfers') : ''}
                          {Number(rider.steered) > 0 ? (rider.transfers > 0 ? ' · ' : '') + usd(rider.steered) + ' steered' : ''}
                        </span>
                      </div>
                    </li>
                  )}
                </ul>
              </li>
            )
          })}
        </ul>
      )}

      {data.unattributedHands.length > 0 && (
        <div className="rider-card">
          <div className="rider-head">
            <div className="rider-who">
              <span className="rider-handle">Shared machines</span>
            </div>
          </div>
          <ul className="rider-resources">
            {data.unattributedHands.map((hand) => (
              <HandRow admin={admin} asking={asking} busy={busy} hand={hand} key={hand.name} onAsk={setAsking} onRemove={(target) => void remove(target)} />
            ))}
          </ul>
        </div>
      )}

      {swarm.lenderPool?.credit && (
        <div className="rider-card rider-credit">
          <div className="rider-head">
            <div className="rider-who">
              <span className="rider-handle">Swarm credit pool</span>
              <span className="rider-badge">metered fallback</span>
            </div>
          </div>
          <ul className="rider-resources">
            <li
              className="rider-res"
              data-state={
                swarm.lenderPool.credit.resting && swarm.lenderPool.credit.resting > now ? 'resting' : swarm.lenderPool.credit.inFlight > 0 ? 'active' : 'ready'
              }
            >
              <i aria-hidden="true" className="rider-dot" />
              <div className="rider-res-main">
                <span className="rider-res-kind">Credit</span>
                <b>{usd(spendable)} spendable</b>
                <span className="rider-res-meta">
                  {swarm.lenderPool.credit.inFlight > 0 ? String(swarm.lenderPool.credit.inFlight) + ' in flight · ' : ''}
                  {swarm.lenderPool.credit.calls.toLocaleString('en-US') + ' calls'}
                  {swarm.lenderPool.credit.spentMicro > 0 ? ' · ' + spent(Activity.microUsd(swarm.lenderPool.credit.spentMicro)) + ' spent' : ''}
                </span>
              </div>
            </li>
          </ul>
        </div>
      )}
    </section>
  )
}
