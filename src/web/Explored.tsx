import { useState } from 'react'
import type { Branch } from '../shared/Api.ts'
import * as Crew from '../shared/Crew.ts'
import type * as Progress from '../shared/Progress.ts'
import * as Prose from '../shared/Prose.ts'
import { Inline } from './Markdown.tsx'
import * as Limits from '../shared/Limits.ts'

function tidy(text: string) {
  return text
    .replace(/\b(?:best |retained |verified )?commit [0-9a-f]{7,40}\b[.:,;]?\s*/gi, '')
    .replace(/\s*\(?\/w\/[\w./-]+\)?/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function sentence(text: string) {
  const plain = tidy(Prose.line(text))
  return plain ? plain.charAt(0).toUpperCase() + plain.slice(1) : ''
}

function amount(value: number, metric: string) {
  if (/speed ?up|faster|times/i.test(metric)) return `${value.toFixed(2)}×`
  return String(Number(value.toPrecision(Limits.WebExplored.digits)))
}

function change(value: number, before: number, better: Progress.Progress['better']) {
  const gain = better === 'lower' ? before / value - 1 : value / before - 1
  if (!Number.isFinite(gain) || Math.abs(gain) < Limits.WebExplored.gainLeast) return undefined
  return `${gain > 0 ? '+' : '−'}${Math.abs(gain * Limits.Web.percent).toFixed(gain > Limits.WebExplored.wholeGain || gain < -Limits.WebExplored.wholeGain ? 0 : 1)}%`
}

type Row =
  | { kind: 'merge'; branch: Progress.Line | undefined; key: string; name: string; step: Progress.Step; was: number | undefined }
  | { kind: 'main'; key: string; step: Progress.Step; was: number | undefined }
  | { kind: 'start'; key: string; step: Progress.Step }
  | { kind: 'tried'; branch: Progress.Line; key: string }
  | { kind: 'live'; branch: Progress.Line; key: string }
  | { count: number; kind: 'tweaks'; key: string }

function rows(progress: Progress.Progress): Row[] {
  const kept = progress.main.filter((step) => step.kept)
  const where = (name: string) => kept.findIndex((step) => step.merged === name)
  const tried = new Map<number, Progress.Line[]>()
  const live: Progress.Line[] = []
  let at = 0
  for (const branch of progress.branches) {
    const merged = where(branch.name)
    if (merged >= 0) {
      at = Math.max(at, merged)
      continue
    }
    if (branch.state === 'exploring' || branch.state === 'promising') {
      live.push(branch)
      continue
    }
    if (branch.merged) continue
    const forked = branch.from ? kept.findIndex((step) => step.commit === branch.from) : -1
    const place = forked >= 0 ? forked : at
    tried.set(place, [...(tried.get(place) ?? []), branch])
  }
  const tweaks = new Map<number, number>()
  let index = -1
  for (const step of progress.main) {
    if (step.kept) index += 1
    else if (index >= 0) tweaks.set(index, (tweaks.get(index) ?? 0) + 1)
  }
  const before = (position: number) => {
    for (let back = position - 1; back >= 0; back--) if (kept[back]?.value !== null && kept[back]?.value !== undefined) return kept[back]?.value ?? undefined
    return undefined
  }
  const out: Row[] = live.map((branch) => ({ branch, key: `l-${branch.name}`, kind: 'live' as const }))
  for (let position = kept.length - 1; position >= 0; position--) {
    const step = kept[position]!
    const was = before(position)
    const count = tweaks.get(position) ?? 0
    if (count) out.push({ count, key: `w-${position}`, kind: 'tweaks' })
    for (const branch of [...(tried.get(position) ?? [])].reverse()) out.push({ branch, key: `t-${branch.name}`, kind: 'tried' })
    if (position === 0 && !step.merged) out.push({ key: `s-${step.commit}`, kind: 'start', step })
    else if (step.merged)
      out.push({
        branch: progress.branches.find((branch) => branch.name === step.merged),
        key: `m-${step.commit}`,
        kind: 'merge',
        name: step.merged,
        step,
        was,
      })
    else out.push({ key: `c-${step.commit}`, kind: 'main', step, was })
  }
  return out
}

function Chart(props: { progress: Progress.Progress }) {
  const kept = props.progress.main.flatMap((step) => (step.kept && step.value !== null ? [{ merged: !!step.merged, value: step.value }] : []))
  if (kept.length < 2) return null
  const values = kept.map((step) => step.value)
  const goal = props.progress.goal
  const top = Math.max(...values)
  const bottom = Math.min(...values)
  const shownGoal = goal !== null && goal >= bottom && goal <= top + (top - bottom) * Limits.WebExplored.goalHeadroom ? goal : null
  const high = Math.max(top, shownGoal ?? top)
  const low = Math.min(bottom, shownGoal ?? bottom)
  const span = high - low || 1
  const lower = props.progress.better === 'lower'
  const width = Limits.WebExplored.width
  const height = Limits.WebExplored.height
  const x = (index: number) => Limits.WebExplored.inset + (index / (kept.length - 1)) * (width - Limits.WebExplored.inset * 2)
  const y = (value: number) => {
    const share = (value - low) / span
    return Limits.WebExplored.inset + (lower ? share : 1 - share) * (height - Limits.WebExplored.inset * 2)
  }
  const path = kept.map((step, index) => (index === 0 ? `M${x(0)},${y(step.value)}` : `H${x(index)}V${y(step.value)}`)).join('')
  return (
    <svg aria-hidden="true" className="flow-chart" preserveAspectRatio="none" viewBox={`0 0 ${width} ${height}`}>
      {shownGoal !== null && <line className="flow-goal" x1="0" x2={width} y1={y(shownGoal)} y2={y(shownGoal)} />}
      <path className="flow-area" d={`${path}V${height}H${x(0)}Z`} />
      <path className="flow-line" d={path} vectorEffect="non-scaling-stroke" />
      {kept.map((step, index) => (
        <circle
          className="flow-point"
          cx={x(index)}
          cy={y(step.value)}
          data-merged={step.merged}
          key={index}
          r={step.merged ? Limits.WebExplored.mergedRadius : Limits.WebExplored.radius}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  )
}

function Node(props: { archived: boolean; row: Row; progress: Progress.Progress }) {
  const row = props.row
  const progress = props.progress
  const [open, setOpen] = useState(false)
  if (row.kind === 'tweaks')
    return (
      <li className="flow-row" data-kind="tweaks">
        <i aria-hidden="true" className="flow-dot" />
        <p className="flow-quiet">
          {row.count} small tweak{row.count === 1 ? '' : 's'} on main, not kept
        </p>
      </li>
    )
  const value = row.kind === 'merge' || row.kind === 'main' || row.kind === 'start' ? row.step.value : null
  const delta = (row.kind === 'merge' || row.kind === 'main') && value !== null && row.was !== undefined ? change(value, row.was, progress.better) : undefined
  const branch = row.kind === 'merge' || row.kind === 'tried' || row.kind === 'live' ? row.branch : undefined
  const name = row.kind === 'merge' ? row.name : branch?.name
  const said =
    row.kind === 'merge'
      ? sentence(row.step.text.replace(/^merg(?:e|ed)\s+[\w.-]+\s*[:,-]?\s*/i, '')) || sentence(branch?.explores ?? '')
      : row.kind === 'main'
        ? sentence(row.step.text)
        : row.kind === 'start'
          ? sentence(row.step.text.replace(/^baseline\s*[:,-]?\s*/i, '')) || 'The baseline'
          : row.kind === 'tried'
            ? sentence(branch?.found || branch?.explores || '')
            : sentence(branch?.explores ?? '')
  const title =
    row.kind === 'merge'
      ? 'Merged into main'
      : row.kind === 'main'
        ? 'On main'
        : row.kind === 'start'
          ? 'Started here'
          : row.kind === 'tried'
            ? progress.source === 'git'
              ? 'Tried, not merged'
              : "Tried, didn't beat main"
            : props.archived
              ? 'Stopped'
              : 'Exploring now'
  const more = branch && (row.kind === 'merge' ? branch.found : row.kind === 'tried' ? branch.explores : '')
  return (
    <li className="flow-row" data-kind={props.archived && row.kind === 'live' ? 'tried' : row.kind}>
      <i aria-hidden="true" className="flow-dot" />
      <button aria-expanded={more ? open : undefined} className="flow-card" disabled={!more} onClick={() => setOpen(!open)} type="button">
        <span className="flow-top">
          {name && <span className="flow-name">{name}</span>}
          <b>{title}</b>
          {value !== null && (
            <span className="flow-value">
              {amount(value, progress.metric)}
              {delta && <small>{delta}</small>}
            </span>
          )}
        </span>
        {said && <Inline className="flow-said" text={Prose.clip(said, open ? Limits.WebExplored.openChars : Limits.WebExplored.saidChars)} />}
        {open && more && <Inline className="flow-more" text={sentence(more)} />}
      </button>
    </li>
  )
}

function Tree(props: { archived: boolean; progress: Progress.Progress; running: boolean }) {
  const progress = props.progress
  const kept = progress.main.filter((step) => step.kept)
  const valued = kept.filter((step) => step.value !== null)
  const first = valued[0]?.value ?? null
  const now = valued.at(-1)?.value ?? null
  const merged = kept.filter((step) => step.merged).length
  const tried = progress.branches.filter((branch) => !branch.merged && branch.state !== 'exploring' && branch.state !== 'promising').length
  const live = progress.branches.filter((branch) => branch.state === 'exploring' || branch.state === 'promising').length
  const goal = progress.goal
  const reach = goal !== null && first !== null && now !== null && goal !== first ? Math.max(0, Math.min(1, (now - first) / (goal - first))) : null
  const listed = rows(progress)
  return (
    <div className="flow">
      <div className="flow-head" data-live={props.running}>
        {now !== null ? (
          <p className="flow-now">
            <b>{amount(now, progress.metric)}</b>
            <span>{progress.title || progress.metric}</span>
          </p>
        ) : (
          <p className="flow-now flow-now-plain">
            <span>
              main has {kept.length} change{kept.length === 1 ? '' : 's'}
            </span>
          </p>
        )}
        <p className="flow-stats">
          {[
            `${merged} merged into main`,
            tried ? `${tried} tried and not merged` : '',
            live ? `${live} ${props.archived ? 'stopped' : 'exploring now'}` : '',
            goal !== null ? `goal ${amount(goal, progress.metric)}` : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {reach !== null && (
          <span aria-hidden="true" className="flow-reach">
            <i style={{ width: `${Math.round(reach * 1000) / Limits.Web.tenths}%` }} />
          </span>
        )}
        <Chart progress={progress} />
      </div>
      <ol className="flow-list">
        {listed.map((row) => (
          <Node archived={props.archived} key={row.key} progress={progress} row={row} />
        ))}
      </ol>
    </div>
  )
}

type Look = 'exploring' | 'done' | 'dead' | 'stopped'

const looks: Record<Look, string> = { dead: "Didn't finish", done: 'Done', exploring: 'Exploring now', stopped: 'Stopped' }

function look(branch: Branch, archived: boolean): Look {
  if (branch.state === 'pending' || branch.state === 'running') return archived ? 'stopped' : 'exploring'
  if (branch.result && branch.state !== 'failed') return 'done'
  if (branch.state === 'failed' || branch.error) return 'dead'
  return 'stopped'
}

function named(role: string) {
  const bare = role.replace(/^\s*(?:auto\s*research|research)?\s*branch\s*:\s*/i, '').trim()
  return sentence(bare.replace(/[-_]+/g, ' ')) || 'A direction'
}

function Flat(props: { archived: boolean; branches: readonly Branch[]; running: boolean }) {
  const branches = [...props.branches].sort((a, b) => b.id - a.id)
  const live = branches.filter((branch) => look(branch, props.archived) === 'exploring').length
  if (!branches.length)
    return (
      <p className="result-quiet">{props.running ? 'The AI is working on it directly. Directions it splits off show up here.' : 'No directions tried yet.'}</p>
    )
  return (
    <div className="flow">
      <p className="flow-stats">
        {branches.length} direction{branches.length === 1 ? '' : 's'} tried{live ? `, ${live} still going` : ''}
      </p>
      <ol className="flow-list">
        {branches.map((branch) => {
          const state = look(branch, props.archived)
          const said =
            state === 'done'
              ? (Crew.member(branch).told ?? '')
              : state === 'exploring'
                ? branch.task
                    .replace(/^\s*CONTEXT[:.][\s\S]*?(?:\n\n|\b(?:TASK|GOAL|ASSIGNMENT):\s*)/i, '')
                    .replace(/^\s*CONTEXT:\s*You work in a public swarm repo[^\n]*(?:\n+|$)/i, '')
                : ''
          return (
            <li className="flow-row" data-kind={state === 'exploring' ? 'live' : state === 'done' ? 'branch' : 'tried'} key={branch.id}>
              <i aria-hidden="true" className="flow-dot" />
              <div className="flow-card">
                <span className="flow-top">
                  <b>{named(branch.role)}</b>
                  <span className="flow-state">{looks[state]}</span>
                </span>
                {said && <Inline className="flow-said" text={Prose.clip(sentence(said), Limits.WebExplored.saidChars)} />}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

export function Explored(props: {
  archived: boolean
  branches: readonly Branch[] | undefined
  progress: Progress.Progress | null | undefined
  running: boolean
}) {
  if (props.progress) return <Tree archived={props.archived} progress={props.progress} running={props.running} />
  if (props.progress === undefined || !props.branches) return <div aria-busy="true" className="explored-wait" />
  return <Flat archived={props.archived} branches={props.branches} running={props.running} />
}
