import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import type { Config, Currency } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import { decimal, units } from '../shared/Memo.ts'
import { here } from './boot.ts'
import { usd } from './format.ts'
import { message, useFunding, useWallet } from './hooks.ts'
import { Alert, explain } from './Alert.tsx'
import { AmountPick } from './AmountPick.tsx'
import * as Amount from './amount.ts'
import * as Back from './back.ts'
import type * as Funding from './funding.ts'
import * as Pay from './pay.ts'
import * as Wallet from './wallet.ts'

const preferred: readonly Currency[] = ['mach', 'ousd', 'usdce', 'pathusd']

const defaultBuys = 'Pays for machines, repos, and model calls when no plan is lent.'

export { valid } from './amount.ts'

export const dollars = Amount.dollars

export type Target = {
  id: string
  nickname?: string | undefined
  node?: string | undefined
  parent?: string | undefined
  title?: string | undefined
  wallet?: `0x${string}` | null | undefined
}

export type Prefill = { amount: string; note: string; token: Currency | undefined }

export function asked(): Prefill {
  const query = here().searchParams
  const token = query.get('token')?.toLowerCase()
  const amount = query.get('amount')?.trim()
  return {
    amount: amount && /^\d+(\.\d{1,6})?$/.test(amount) ? amount : String(Number(Amount.rideLeast)),
    note: query.get('note') ?? '',
    token: token && (preferred as readonly string[]).includes(token) ? (token as Currency) : undefined,
  }
}

function needed(amount: string) {
  return /^(\d+\.?\d{0,6}|\.\d{1,6})$/.test(amount.trim()) ? units(amount.trim()) : 0n
}

export function choose(amount: string, balances: Partial<Record<Currency, bigint>>): Currency {
  const need = needed(amount)
  const enough = preferred.find((token) => (balances[token] ?? 0n) >= need && (balances[token] ?? 0n) > 0n)
  return enough ?? preferred.reduce((best, token) => ((balances[token] ?? 0n) > (balances[best] ?? 0n) ? token : best))
}

async function payment(config: Config, target: Target, amount: bigint, note: string, token: Currency) {
  if (!config.credit) throw new Error('Paying is not available right now.')
  if (token === 'mach' && config.machChannel && !target.wallet) throw new Error('Nothing was sent or charged: this swarm wallet is unavailable.')
  const { memo } = await import('../shared/Credit.ts')
  return {
    amount,
    memo: memo(config.credit.owner, target.id, target.node ? `n:${target.node}` : note),
    to: target.wallet ?? config.credit.recipient,
    token,
  }
}

function prime(config: Config, target: Target, amount: bigint, note: string, token: Currency) {
  void payment(config, target, amount, note, token).then(
    (input) => Wallet.primePay(config, input),
    () => {},
  )
}

export function usePrime(config: Config | undefined, target: Target | undefined, prefill: Prefill) {
  const wallet = useWallet()
  const [seen, setSeen] = useState(false)
  const watcher = useRef<IntersectionObserver | undefined>(undefined)
  const watch = useCallback((node: HTMLElement | null) => {
    watcher.current?.disconnect()
    if (!node || typeof IntersectionObserver === 'undefined') return
    watcher.current = new IntersectionObserver(([entry]) => entry?.isIntersecting && setSeen(true))
    watcher.current.observe(node)
  }, [])
  const token = prefill.token ?? choose(prefill.amount, wallet.balances)
  const held = wallet.balances[token]
  const need = needed(prefill.amount)
  const key =
    seen && config?.credit && target && wallet.session && need > 0n && held !== undefined && held >= need
      ? JSON.stringify([prefill.amount, prefill.note.trim(), target, token, wallet.session.address])
      : undefined
  useEffect(() => {
    if (key && config && target) prime(config, target, need, prefill.note.trim(), token)
  }, [key])
  const short = seen && !!config && !!wallet.session && need > 0n && held !== undefined && held < need
  useEffect(() => {
    if (short && config) Wallet.primeFunds(config)
  }, [short])
  return watch
}

async function transfer(config: Config, target: Target, amount: bigint, note: string, token: Currency, started: boolean): Promise<Pay.Owed> {
  const hash = await Wallet.send(config, await payment(config, target, amount, note, token))
  return {
    amount: decimal(amount),
    hash,
    note,
    swarm: target.id,
    ...(target.node ? { node: target.node } : {}),
    ...(target.parent ? { parent: target.parent } : {}),
    ...(target.title ? { title: target.title } : {}),
    ...(started ? { started } : {}),
  }
}

export type Run = {
  add: () => Promise<Funding.Funding | undefined>
  amount: string
  config: Config | undefined
  creates: boolean
  note: string
  onSent?: ((target: Target) => void) | undefined
  picked: Currency | undefined
  slot: string
  target: () => Promise<Target>
}

export async function pay(run: Run) {
  const config = run.config
  const start = {
    creates: run.creates,
    signed: !!Wallet.snapshot().session,
    type: 'start',
  } as const
  if (!config || !Pay.can(run.slot, start)) return
  Pay.move(run.slot, start)
  try {
    if (!start.signed) {
      await Wallet.signIn(config)
      if (start.creates) Pay.move(run.slot, { type: 'signed' })
    }
    const need = units(run.amount)
    const pick = () => run.picked ?? choose(run.amount, Wallet.snapshot().balances)
    if (Wallet.snapshot().balances[pick()] === undefined) await Wallet.refresh(config)
    if ((Wallet.snapshot().balances[pick()] ?? 0n) < need) {
      const added = await run.add()
      if (added?.at === 'failed') throw new Error(added.error)
      if (added?.at !== 'added') throw new Error('You closed the funding window.')
      if ((Wallet.snapshot().balances[pick()] ?? 0n) < need) await Wallet.refresh(config)
      if ((Wallet.snapshot().balances[pick()] ?? 0n) < need) throw new Error('Your balance is less than the amount.')
    }
    const target = await run.target()
    if (start.creates) Pay.move(run.slot, { type: 'created' })
    const owed = await transfer(config, target, need, run.note, pick(), start.creates)
    void Pay.record(owed, run.slot)
    run.onSent?.(target)
  } catch (error) {
    const failed = { error: message(error), type: 'failed' } as const
    if (Pay.can(run.slot, failed)) Pay.move(run.slot, failed)
  }
}

function Backed(props: { buys: string; chip?: ReactNode; onDone: () => void; title: string }) {
  return (
    <div className="backed" role="status">
      <h3>{props.title}</h3>
      {props.chip}
      <p className="fuel-buys">{props.buys}</p>
      <button autoFocus className="btn btn-high fuel-go" onClick={props.onDone} type="button">
        Done
      </button>
    </div>
  )
}

export function Fuel(props: {
  buys?: string | undefined
  chip?: ReactNode
  compact?: boolean | undefined
  config: Config | undefined
  creates?: boolean | undefined
  ended?: string | undefined
  extra?: ReactNode
  first?: boolean | undefined
  focus?: number | undefined
  least?: string | undefined
  locked?: boolean | undefined
  note: string
  onClose?: (() => void) | undefined
  onDone: (target: Target) => void
  onNote: (note: string) => void
  onSent?: ((target: Target) => void) | undefined
  prefill: Prefill
  slot: string
  steers?: boolean | undefined
  target: () => Promise<Target>
  known?: Target | undefined
  verb?: string | undefined
  wants?: string | undefined
}) {
  const wallet = useWallet()
  const [amount, setAmount] = useState(props.prefill.amount)
  const [picked] = useState<Currency | undefined>(props.prefill.token)
  const [funding, add, reset] = useFunding(props.config)
  const act = Pay.useFlow(props.slot)
  const was = useRef(act.at)
  const done = useRef(props.onDone)
  done.current = props.onDone
  useEffect(() => {
    const moved = was.current !== act.at
    was.current = act.at
    if (moved && act.at === 'counted')
      done.current({
        id: act.swarm,
        ...(act.node ? { node: act.node } : {}),
        ...(act.parent ? { parent: act.parent } : {}),
        ...(act.title ? { title: act.title } : {}),
      })
  }, [act])
  useEffect(() => {
    if (!props.config) return
    Wallet.warm(props.config)
    void import('../shared/Credit.ts')
  }, [props.config])
  const minimum = Amount.floor(props.least)
  const token = picked ?? choose(amount, wallet.balances)
  const ok = Amount.valid(amount, minimum)
  const signed = !!wallet.session
  const held = wallet.balances[token]
  const low = signed && ok && held !== undefined && held < units(amount)
  const told = act.at === 'failed' ? explain(act.error) : undefined
  const buys = props.buys ?? defaultBuys
  const seen = Back.screen({
    act,
    adding: funding.at === 'adding',
    amount,
    ended: props.ended,
    locked: props.locked,
    ok,
    ready: !!props.config && !props.locked,
    signed,
    told,
    verb: props.first ? 'Start' : (props.verb ?? 'Back'),
    wants: props.wants,
  })
  const known = props.known
  const preload =
    props.config?.credit && known && seen.button.live && seen.button.do === 'pay' && signed && !low
      ? JSON.stringify([amount, known, props.note.trim(), token])
      : undefined
  useEffect(() => {
    const config = props.config
    if (!preload || !config || !known) return
    const timer = setTimeout(() => prime(config, known, units(amount), props.note.trim(), token), Limits.WebWallet.preloadMs)
    return () => clearTimeout(timer)
  }, [preload])
  const adds = !!props.config && seen.button.live && seen.button.do === 'pay' && low
  useEffect(() => {
    if (adds && props.config) Wallet.primeFunds(props.config)
  }, [adds])

  if (act.at === 'counted' && seen.note)
    return (
      <Backed
        buys={buys}
        chip={props.chip}
        onDone={() => {
          Pay.forget(props.slot)
          props.onClose?.()
        }}
        title={seen.note.title}
      />
    )

  const submit = () => {
    reset()
    void pay({
      add,
      amount,
      config: props.config,
      creates: !!props.creates,
      note: props.note.trim(),
      onSent: (target) => {
        props.onNote('')
        props.onSent?.(target)
      },
      picked,
      slot: props.slot,
      target: props.target,
    })
  }

  const press = () => {
    if (seen.button.do === 'pay') submit()
    if (seen.button.do === 'recount') void Pay.retry(props.slot)
  }

  const owed = Pay.sent(act)
  const source =
    !seen.edits || props.ended
      ? undefined
      : !signed
        ? 'Pays with Tempo ID'
        : held === undefined
          ? undefined
          : low
            ? 'You have ' + usd(decimal(held)) + '. Adds funds first.'
            : 'From your ' + usd(decimal(held)) + ' balance'

  return (
    <div className="fuel" data-at={seen.at} data-size={props.compact ? 'compact' : undefined}>
      <AmountPick disabled={!seen.edits} focus={props.focus} least={Number(minimum)} onChange={setAmount} value={amount} />
      <p className="fuel-buys">{buys}</p>
      {props.extra}
      {seen.note && (
        <Alert title={seen.note.title} tone={seen.note.tone}>
          {act.at === 'failed' && told?.detail && told.detail !== seen.note.title ? told.detail : undefined}
        </Alert>
      )}
      {seen.button.do === 'receipt' && owed && props.config ? (
        <a className="btn btn-high fuel-go" href={props.config.explorer + '/tx/' + owed.hash} rel="noreferrer" target="_blank">
          {seen.button.label} ↗
        </a>
      ) : (
        <button
          aria-busy={!seen.edits && !seen.button.live ? true : undefined}
          className="btn btn-high fuel-go"
          disabled={!seen.button.live}
          onClick={press}
          type="button"
        >
          {seen.button.label}
        </button>
      )}
      {source && <p className="fuel-source">{source}</p>}
    </div>
  )
}
