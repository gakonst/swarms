import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import type { Config, Currency } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import { decimal, units } from '../shared/Memo.ts'
import { here } from './boot.ts'
import { short, usd } from './format.ts'
import { message, useFunding, useWallet } from './hooks.ts'
import { Alert, explain } from './Alert.tsx'
import { AmountPick } from './AmountPick.tsx'
import { ConnectRow } from './Connect.tsx'
import * as Amount from './amount.ts'
import * as Pay from './pay.ts'
import * as Wallet from './wallet.ts'

const preferred: readonly Currency[] = ['mach', 'ousd', 'usdce', 'pathusd']

export { valid } from './amount.ts'

export const dollars = Amount.dollars

export type Target = { id: string; nickname?: string | undefined; node?: string | undefined; parent?: string | undefined; title?: string | undefined }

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

const working = {
  counting: 'Counting…',
  creating: 'Setting up…',
  paying: 'Confirm in Tempo ID…',
  signing: 'Signing in…',
} as const

async function payment(config: Config, target: Target, amount: bigint, note: string, token: Currency) {
  if (!config.credit) throw new Error('Paying is not available right now.')
  const { memo } = await import('../shared/Credit.ts')
  return { amount, memo: memo(config.credit.owner, target.id, target.node ? `n:${target.node}` : note), to: config.credit.recipient, token }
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

function Told(props: { act: Pay.Act; config: Config | undefined; onFund: () => void; onRetry: () => void }) {
  const act = props.act
  if (act.at === 'counting') return <Alert title={`Counting your ${dollars(act.owed.amount)}…`} tone="warn" />
  if (act.at === 'owed') return <Alert action={{ label: 'Try again', onClick: props.onRetry }} title="Sent. Not counted yet." tone="warn" />
  if (act.at === 'refused')
    return (
      <Alert
        action={props.config && { href: `${props.config.explorer}/tx/${act.owed.hash}`, label: short(act.owed.hash) }}
        title="Sent, but not counted."
        tone="bad"
      />
    )
  if (act.at !== 'failed') return null
  const told = explain(act.error)
  if (told.why === 'broke') return <Alert action={{ label: 'Add funds', onClick: props.onFund }} title={told.title} tone="bad" />
  return <Alert title={told.title} tone={told.why === 'cancelled' ? 'warn' : 'bad'} />
}

function Backed(props: { amount: string; chip?: ReactNode; onDone: () => void; started?: boolean | undefined }) {
  return (
    <div className="backed">
      <h3>{`${props.started ? 'Started' : 'Backed'} with ${dollars(props.amount)}`}</h3>
      {props.chip}
      <ConnectRow />
      <button className="btn btn-high fuel-go" onClick={props.onDone} type="button">
        Done
      </button>
    </div>
  )
}

export function Fuel(props: {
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
  const busy = Pay.busy(act)
  const token = picked ?? choose(amount, wallet.balances)
  const floor = Amount.floor(props.least)
  const ok = Amount.valid(amount, floor)
  const signed = !!wallet.session
  const held = wallet.balances[token]
  const low = signed && ok && held !== undefined && held < units(amount)
  const ready = ok && !!props.config && !busy && !props.locked && !props.ended && act.at !== 'owed' && funding.at !== 'adding'
  const verb = props.first ? 'Start' : (props.verb ?? 'Back')
  const known = props.known
  const preload = props.config?.credit && known && ready && signed && !low ? JSON.stringify([amount, known, props.note.trim(), token]) : undefined
  useEffect(() => {
    const config = props.config
    if (!preload || !config || !known) return
    const timer = setTimeout(() => prime(config, known, units(amount), props.note.trim(), token), Limits.WebWallet.preloadMs)
    return () => clearTimeout(timer)
  }, [preload])

  if (act.at === 'counted')
    return (
      <Backed
        amount={act.amount}
        chip={props.chip}
        onDone={() => {
          Pay.forget(props.slot)
          props.onClose?.()
        }}
        started={act.started}
      />
    )

  const fund = async () => {
    const done = await add()
    if (done?.at === 'added' && Pay.flow(props.slot).at === 'failed') Pay.forget(props.slot)
  }

  const submit = async () => {
    const config = props.config
    const start = { creates: !!props.creates, signed: !!Wallet.snapshot().session, type: 'start' } as const
    if (!config || !ready || !Pay.can(props.slot, start)) return
    Pay.move(props.slot, start)
    reset()
    try {
      if (!start.signed) {
        await Wallet.signIn(config)
        if (start.creates) Pay.move(props.slot, { type: 'signed' })
      }
      const need = units(amount)
      const pick = () => picked ?? choose(amount, Wallet.snapshot().balances)
      if ((Wallet.snapshot().balances[pick()] ?? 0n) < need) {
        const added = await add()
        if (added?.at === 'failed') throw new Error(added.error)
        if (added?.at !== 'added') throw new Error('You closed the funding window.')
        if ((Wallet.snapshot().balances[pick()] ?? 0n) < need) throw new Error('Your balance is less than the amount.')
      }
      const target = await props.target()
      if (start.creates) Pay.move(props.slot, { type: 'created' })
      const owed = await transfer(config, target, need, props.note.trim(), pick(), start.creates)
      props.onNote('')
      void Pay.record(owed, props.slot)
      props.onSent?.(target)
    } catch (error) {
      const failed = { error: message(error), type: 'failed' } as const
      if (Pay.can(props.slot, failed)) Pay.move(props.slot, failed)
    }
  }

  const source = !signed
    ? 'Pay with Tempo ID'
    : held === undefined
      ? undefined
      : low
        ? `Adds funds first. You have ${usd(decimal(held))}`
        : `From your ${usd(decimal(held))} balance`

  return (
    <div className="fuel" data-at={act.at} data-size={props.compact ? 'compact' : undefined}>
      <AmountPick disabled={busy} onChange={setAmount} value={amount} />
      {source && <p className="fuel-source">{source}</p>}
      {props.extra}
      {!props.first && <ConnectRow />}
      <button aria-busy={busy || undefined} className="btn btn-high fuel-go" disabled={!ready} onClick={() => void submit()} type="button">
        {busy
          ? working[act.at as keyof typeof working]
          : funding.at === 'adding'
            ? 'Adding funds…'
            : props.ended
              ? 'Ended'
              : props.locked && props.wants
                ? props.wants
                : ok
                  ? `${verb} with ${dollars(amount)}`
                  : verb}
      </button>
      {props.ended && (act.at === 'idle' || act.at === 'failed') ? (
        <Alert title={props.ended} tone="warn" />
      ) : (
        <Told act={act} config={props.config} onFund={() => void fund()} onRetry={() => void Pay.retry(props.slot)} />
      )}
    </div>
  )
}
