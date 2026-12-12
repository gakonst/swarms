import type { Address, Hex } from 'viem'
import * as z from 'zod/mini'
import type { Account, Config, Currency } from '../shared/Api.ts'
import { assert } from '../shared/Assert.ts'
import { decimal } from '../shared/Memo.ts'
import * as Site from '../shared/Site.ts'
import * as Limits from '../shared/Limits.ts'
import * as Api from './api.ts'
import { fixture } from './api.ts'
import { boot, type Face, faceCookie, server } from './boot.ts'
import { pace, scene, visitor } from './stage.ts'

export type Session = { address: Address; token: string }

export type State = {
  account: Account | undefined
  address: Address | undefined
  balance: bigint | undefined
  balances: Partial<Record<Currency, bigint>>
  email: string | undefined
  pending: boolean
  session: Session | undefined
}

export type Held = { at: 'read'; balances: Partial<Record<Currency, bigint>> } | { at: 'remembered'; balance: bigint | undefined }

export type Wallet =
  | { at: 'anonymous'; minting: boolean }
  | { at: 'recalled'; face: Face }
  | { at: 'verifying'; face: Face }
  | { at: 'guest'; address: Address; email: string | undefined; held: Held }
  | { at: 'signed'; session: Session; account: Account | undefined; email: string | undefined; held: Held }

export type Event =
  | { on: boolean; type: 'minting' }
  | { address: Address; seen: Face | undefined; type: 'verifying' }
  | { address: Address; type: 'undone' }
  | { type: 'restored' }
  | { account: Account | undefined; balances: Partial<Record<Currency, bigint>> | undefined; email: string | undefined; session: Session; type: 'signedIn' }
  | { address: Address; type: 'paid' }
  | { account: Account | undefined; type: 'named' }
  | { type: 'signedOut' }
  | { type: 'disconnected' }
  | { address: Address; balances: Partial<Record<Currency, bigint>>; type: 'held' }

const anonymous: Wallet = { at: 'anonymous', minting: false }

function lower<T extends Address | undefined>(address: T) {
  return address?.toLowerCase() as T
}

function owner(wallet: Wallet) {
  return wallet.at === 'signed' ? wallet.session.address : wallet.at === 'guest' ? wallet.address : wallet.at === 'anonymous' ? undefined : wallet.face.address
}

function remembered(wallet: Wallet, address: Address): Held {
  if (owner(wallet) !== address) return { at: 'remembered', balance: undefined }
  if (wallet.at === 'guest' || wallet.at === 'signed') return wallet.held
  if (wallet.at === 'anonymous') return { at: 'remembered', balance: undefined }
  return { at: 'remembered', balance: wallet.face.balance === undefined ? undefined : BigInt(wallet.face.balance) }
}

function email(wallet: Wallet, address: Address) {
  if (owner(wallet) !== address || wallet.at === 'anonymous') return undefined
  return wallet.at === 'recalled' || wallet.at === 'verifying' ? wallet.face.email : wallet.email
}

export function step(wallet: Wallet, event: Event): Wallet {
  switch (event.type) {
    case 'minting':
      return wallet.at === 'anonymous' ? { at: 'anonymous', minting: event.on } : wallet
    case 'verifying': {
      if (wallet.at !== 'anonymous' || wallet.minting) return wallet
      const address = lower(event.address)
      return { at: 'verifying', face: event.seen && lower(event.seen.address) === address ? { ...event.seen, address } : { address } }
    }
    case 'undone':
      return wallet.at === 'verifying' && wallet.face.address === lower(event.address) ? anonymous : wallet
    case 'restored':
      return wallet.at === 'recalled'
        ? { address: wallet.face.address, at: 'guest', email: wallet.face.email, held: remembered(wallet, wallet.face.address) }
        : wallet
    case 'signedIn': {
      const session = { ...event.session, address: lower(event.session.address) }
      const held: Held = event.balances ? { at: 'read', balances: event.balances } : remembered(wallet, session.address)
      return { account: event.account, at: 'signed', email: event.email, held, session }
    }
    case 'paid': {
      const address = lower(event.address)
      if (owner(wallet) === address && (wallet.at === 'guest' || wallet.at === 'signed')) return wallet
      return { address, at: 'guest', email: email(wallet, address), held: remembered(wallet, address) }
    }
    case 'named':
      return wallet.at === 'signed' ? { ...wallet, account: event.account } : wallet
    case 'signedOut':
      return wallet.at === 'signed' ? { address: wallet.session.address, at: 'guest', email: wallet.email, held: wallet.held } : wallet
    case 'disconnected':
      return anonymous
    case 'held':
      return (wallet.at === 'guest' || wallet.at === 'signed') && owner(wallet) === lower(event.address)
        ? { ...wallet, held: { at: 'read', balances: event.balances } }
        : wallet
  }
}

function sum(held: Held) {
  return held.at === 'read' ? Object.values(held.balances).reduce((total, value) => total + value, 0n) : held.balance
}

const empty: State = { account: undefined, address: undefined, balance: undefined, balances: {}, email: undefined, pending: false, session: undefined }

export function shown(wallet: Wallet): State {
  switch (wallet.at) {
    case 'anonymous':
      return empty
    case 'recalled':
    case 'verifying':
      return {
        ...empty,
        account: wallet.face.account,
        address: wallet.face.address,
        balance: wallet.face.balance === undefined ? undefined : BigInt(wallet.face.balance),
        email: wallet.face.email,
        pending: true,
      }
    case 'guest':
      return {
        ...empty,
        address: wallet.address,
        balance: sum(wallet.held),
        balances: wallet.held.at === 'read' ? wallet.held.balances : {},
        email: wallet.email,
      }
    case 'signed':
      return {
        account: wallet.account,
        address: wallet.session.address,
        balance: sum(wallet.held),
        balances: wallet.held.at === 'read' ? wallet.held.balances : {},
        email: wallet.email,
        pending: false,
        session: wallet.session,
      }
  }
}

const address = z.custom<Address>((value) => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value))

const sessionFields = { address, token: z.string().check(z.minLength(1)) }

const StoredSession = z.union([z.object({ ...sessionFields, v: z.literal(1) }), z.object(sessionFields)])

const faceFields = {
  account: z.optional(z.custom<Account>((value) => typeof value === 'object' && value !== null)),
  address,
  balance: z.optional(z.string()),
  email: z.optional(z.string()),
}

const StoredFace = z.union([z.object({ ...faceFields, v: z.literal(1) }), z.object(faceFields)])

function json(raw: string | null): unknown {
  try {
    return JSON.parse(raw ?? 'null')
  } catch {
    return null
  }
}

export function readSession(raw: string | null): Session | undefined {
  const read = StoredSession.safeParse(json(raw))
  return read.success ? { address: read.data.address, token: read.data.token } : undefined
}

export function readFace(raw: string | null): Face | undefined {
  const read = StoredFace.safeParse(json(raw))
  return read.success ? { account: read.data.account, address: read.data.address, balance: read.data.balance, email: read.data.email } : undefined
}

let instance: ReturnType<typeof load> | undefined

let ready: Awaited<ReturnType<typeof load>> | undefined

async function load(config: Config) {
  verifyUrl = new URL(Site.at(config.auth), location.href).href
  const [{ Accounts }, { dialog, siwe }, internal] = await Promise.all([
    import('accounts'),
    import('accounts/plugins'),
    import.meta.env.SSR ? undefined : import('accounts/internal'),
  ])
  const accounts = Accounts.create({ chain: config.chainId, fetch: primed, guest: true, plugins: [dialog(), siwe({ auth: Site.at(config.auth) })] })
  internal?.Actions.dialog.preload(accounts.config)
  return accounts
}

let guestInstance: ReturnType<typeof loadGuest> | undefined

async function loadGuest(config: Config) {
  const [{ Accounts }, { dialog }] = await Promise.all([import('accounts'), import('accounts/plugins')])
  return Accounts.create({ chain: config.chainId, guest: true, plugins: [dialog()] })
}

function guests(config: Config) {
  guestInstance ??= loadGuest(config).catch((error: unknown) => {
    guestInstance = undefined
    throw error
  })
  return guestInstance
}

let verifyUrl: string | undefined

let primer: { at: number; response: Promise<Response>; url: string } | undefined

function challengeUrl(config: Config) {
  return new URL(`${Site.at(config.auth).replace(/\/+$/, '')}/challenge`, location.href).href
}

export function prime(config: Config) {
  if (fixture || server || state.session) return
  warm(config)
  if (primer && Date.now() - primer.at < Limits.WebWallet.primerMs) return
  const url = challengeUrl(config)
  const response = fetch(url, {
    body: JSON.stringify({ chainId: config.chainId }),
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    redirect: 'manual',
  })
  response.catch(() => {})
  primer = { at: Date.now(), response, url }
}

async function primed(input: RequestInfo | URL, init?: RequestInit) {
  const held = primer
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (held && held.url === url && init?.method === 'POST' && Date.now() - held.at < Limits.WebWallet.heldMs) {
    primer = undefined
    const response = await held.response.catch(() => undefined)
    if (response?.ok) return response
  }
  if (verifyUrl && url === verifyUrl && init?.method === 'POST') return verified(input, init)
  return fetch(input, init)
}

async function verified(input: RequestInfo | URL, init: RequestInit) {
  const address = signer(init.body)
  if (address) apply({ address, seen, type: 'verifying' })
  const undo = () => {
    if (address) apply({ address, type: 'undone' })
  }
  try {
    const response = await fetch(input, init)
    if (!response.ok) undo()
    return response
  } catch (error) {
    undo()
    throw error
  }
}

function signer(body: BodyInit | null | undefined) {
  try {
    const address = (JSON.parse(String(body)) as { address?: unknown }).address
    return typeof address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(address) ? (address as Address) : undefined
  } catch {
    return undefined
  }
}

const chain = () => Promise.all([import('viem'), import('viem/tempo'), import('viem/tempo/chains')])

const kept = 'swarms.session'

function stored(): Session | undefined {
  if (server) return undefined
  if (fixture) return scene.has('in') ? { address: visitor, token: 'fixture' } : scene.has('expired') ? { address: visitor, token: 'expired' } : undefined
  return readSession(localStorage.getItem(kept))
}

const faced = 'swarms.face'

function face(): Face | undefined {
  if (server || fixture) return undefined
  return readFace(localStorage.getItem(faced))
}

const seen = face()

function first(session: Session | undefined): Wallet {
  if (!session) return seen ? { at: 'recalled', face: { ...seen, address: lower(seen.address) } } : anonymous
  const recalled: Wallet = seen ? { at: 'recalled', face: { ...seen, address: lower(seen.address) } } : anonymous
  const address = lower(session.address)
  return {
    account: owner(recalled) === address && recalled.at === 'recalled' ? recalled.face.account : undefined,
    at: 'signed',
    email: email(recalled, address),
    held: remembered(recalled, address),
    session: { ...session, address },
  }
}

let now: Wallet = first(stored())

let state: State = shown(now)

function faceOf(): Face | undefined {
  return state.address ? { account: state.account, address: state.address, balance: state.balance?.toString(), email: state.email } : undefined
}

function mirror() {
  if (server || fixture) return
  const remembered = faceOf()
  const value = remembered ? encodeURIComponent(JSON.stringify(remembered satisfies Face)) : ''
  document.cookie = value ? `${faceCookie}=${value}; path=/; max-age=31536000; samesite=lax` : `${faceCookie}=; path=/; max-age=0; samesite=lax`
}

mirror()

const seeds = new WeakMap<object, State>()

export function initial(): State {
  const current = boot()
  if (!current) return empty
  let seed = seeds.get(current)
  if (!seed) {
    seed = current.face ? shown({ at: 'recalled', face: current.face }) : empty
    seeds.set(current, seed)
  }
  return seed
}

Api.authorize(state.session?.token)

const listeners = new Set<() => void>([])

function wallet(config: Config) {
  instance ??= load(config).then(
    (accounts) => (ready = accounts),
    (error: unknown) => {
      instance = undefined
      throw error
    },
  )
  return instance
}

function apply(event: Event) {
  const before = state
  const next = step(now, event)
  if (next === now) return
  now = next
  state = shown(now)
  assert(
    state.address === lower(state.address) && (!state.session || state.session.address === state.address),
    'the wallet shows one lowercase address, the session one when signed in',
    { address: state.address, session: state.session?.address },
  )
  if (state.session?.token !== before.session?.token) {
    Api.authorize(state.session?.token)
    if (!fixture) {
      if (state.session) localStorage.setItem(kept, JSON.stringify({ ...state.session, v: 1 }))
      else localStorage.removeItem(kept)
    }
  }
  if (!fixture) {
    const remembered = faceOf()
    if (remembered) localStorage.setItem(faced, JSON.stringify({ ...remembered, v: 1 }))
    else localStorage.removeItem(faced)
    mirror()
  }
  for (const listener of listeners) listener()
}

export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function snapshot() {
  return state
}

function asked() {
  if (scene.has('hang')) return new Promise<never>(() => {})
  if (scene.has('deny'))
    return new Promise<never>((_, reject) => setTimeout(() => reject(new Error('You declined the request in Tempo ID.')), Limits.Client.walletDenyMs * pace))
  return new Promise((resolve) => setTimeout(resolve, Limits.Client.walletApproveMs * pace))
}

export async function restore(config: Config) {
  apply({ type: 'restored' })
  if (state.address) await refresh(config)
}

function declined(error: unknown): never {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  if ((error instanceof Error && error.name === 'AbortError') || code === 'access_denied') throw new Error('You declined the request in Tempo ID.')
  throw error
}

export function warm(config: Config) {
  if (fixture || server) return
  void wallet(config).catch(() => {})
  void guests(config).catch(() => {})
}

let renewing: Promise<string> | undefined

Api.renew(() => {
  renewing ??= Api.config()
    .then((config) => signIn(config))
    .then((session) => session.token)
    .finally(() => {
      renewing = undefined
    })
  return renewing
})

export async function signIn(config: Config) {
  if (fixture) {
    await asked()
    const session = { address: visitor, token: 'fixture' } satisfies Session
    apply({ account: undefined, balances: undefined, email: undefined, session, type: 'signedIn' })
    void identify()
    return session
  }
  const accounts = await wallet(config)
  const signed = await accounts.dialog.signIn().catch(declined)
  if (signed.kind !== 'guest') void accounts.signOut().catch(() => {})
  const token = (signed.auth as { token?: unknown } | undefined)?.token
  if (!signed.address || typeof token !== 'string') throw new Error('Tempo ID returned no sign-in.')
  const session = { address: signed.address, token }
  Api.authorize(token)
  const [account, held] = await Promise.all([Api.account().catch(() => undefined), holdings(config, lower(signed.address)).catch(() => undefined)])
  apply({ account, balances: held?.balances, email: signed.user?.email, session, type: 'signedIn' })
  if (!account) void identify()
  return session
}

export async function mint(config: Config): Promise<Session> {
  if (fixture) {
    await asked()
    return { address: visitor, token: 'fixture' }
  }
  const accounts = await wallet(config)
  apply({ on: true, type: 'minting' })
  try {
    const signed = await accounts.dialog.signIn().catch(declined)
    void accounts.signOut().catch(() => {})
    const token = (signed.auth as { token?: unknown } | undefined)?.token
    if (!signed.address || typeof token !== 'string') throw new Error('Tempo ID returned no sign-in.')
    return { address: signed.address, token }
  } finally {
    apply({ on: false, type: 'minting' })
  }
}

let identifying: { promise: Promise<Account | undefined>; token: string } | undefined

let renamed = 0

export function identify() {
  const token = state.session?.token
  if (!token) return Promise.resolve(undefined)
  if (identifying?.token === token) return identifying.promise
  const at = renamed
  const flight = { promise: read(token, at), token }
  identifying = flight
  void flight.promise.finally(() => {
    if (identifying === flight) identifying = undefined
  })
  return flight.promise
}

async function read(token: string, at: number) {
  try {
    const account = await Api.account()
    if (state.session?.token !== token) return undefined
    if (renamed !== at) return state.account
    apply({ account, type: 'named' })
    return account
  } catch (error) {
    if (error instanceof Api.Failure && error.status === Limits.Http.unauthorized && state.session?.token === token) signOut()
    return undefined
  }
}

export async function named() {
  const account = state.account ?? (await identify())
  if (state.session && !account?.name)
    throw Object.assign(new Error('Pick a username first: people see it beside what you steer.'), { code: 'username_required' })
}

export async function rename(name: string | null) {
  const account = await Api.rename(name)
  renamed += 1
  apply({ account, type: 'named' })
  return account
}

export function signOut() {
  const token = state.session?.token
  prepared = undefined
  apply({ type: 'signedOut' })
  if (token && !fixture) void fetch(Site.at('/v1/auth/logout'), { headers: { authorization: `Bearer ${token}` }, method: 'POST' }).catch(() => {})
}

export function disconnect() {
  signOut()
  apply({ type: 'disconnected' })
  void guestInstance?.then((accounts) => accounts.signOut()).catch(() => {})
}

export type Payment = { amount: bigint; memo: Hex; to: Address; token: Currency }

type Primed = { account: Address; payment: Payment; pay: () => Promise<{ transaction: Hex }> }

let prepared: Primed | undefined

export async function primePay(config: Config, payment: Payment) {
  if (payment.token === 'mach' && config.machChannel) return
  const session = state.session
  const token = config.tokens.find((item) => item.id === payment.token)
  if (fixture || server || !session || !token || (prepared && same(prepared, session.address, payment))) return
  try {
    const accounts = await wallet(config)
    if (lower(await accounts.guest.get()) === session.address) return
    const preloaded = await accounts.pay.preload({
      account: session.address,
      amount: decimal(payment.amount),
      memo: payment.memo,
      to: payment.to,
      token: token.address,
    })
    if (state.session?.address === session.address) prepared = { account: session.address, pay: () => preloaded.pay(), payment }
  } catch {
    return
  }
}

const same = (held: Primed, account: Address, payment: Payment) =>
  held.account === account &&
  held.payment.amount === payment.amount &&
  held.payment.memo === payment.memo &&
  held.payment.to === payment.to &&
  held.payment.token === payment.token

export async function send(config: Config, input: Payment) {
  if (fixture) {
    const [fixtures] = await Promise.all([import('./fixtures.ts'), asked()])
    if (Object.values(fixtures.balances).reduce((sum, value) => sum + value, 0n) < input.amount)
      throw Object.assign(new Error(`Your wallet holds less than this.`), { code: 'insufficient_balance' })
    const hash = `0x${Date.now().toString(Limits.Hex.radix).padStart(Limits.WebWallet.fixtureHashChars, '5')}` as Hex
    fixtures.sent.set(hash, { amount: input.amount, token: input.token })
    let owed = input.amount
    for (const token of [input.token, ...(Object.keys(fixtures.balances) as Currency[])]) {
      const taken = fixtures.balances[token] < owed ? fixtures.balances[token] : owed
      fixtures.balances[token] -= taken
      owed -= taken
    }
    void refresh(config)
    if (!state.session) apply({ address: visitor, type: 'paid' })
    return hash
  }
  const token = config.tokens.find((item) => item.id === input.token)
  if (!token) throw new Error('That token is not offered.')
  if (input.token === 'mach' && config.machChannel) return sendMachChannel(config, input, config.machChannel)
  const payment = { amount: decimal(input.amount), memo: input.memo, to: input.to, token: token.address }
  const accounts = await wallet(config)
  if (state.session && lower(await accounts.guest.get()) !== state.session.address) {
    const account = state.session.address
    const held = prepared && same(prepared, account, input) ? prepared : undefined
    prepared = undefined
    const { transaction } = await (held ? held.pay() : accounts.pay({ ...payment, account })).catch(declined)
    void refresh(config).catch(() => {})
    return transaction
  }
  const paid = await (await guests(config)).pay(payment).catch(declined)
  apply({ address: paid.address, type: 'paid' })
  void refresh(config).catch(() => {})
  return paid.transaction
}

const hint = (config: Config) => (config.chainId === Limits.SharedCredit.chainId ? { amount: '25', token: 'MACH' } : {})

export function primeFunds(config: Config) {
  const address = state.session?.address ?? state.address
  if (fixture || server || !address) return
  void wallet(config)
    .then((accounts) => accounts.funding.preload({ address, ...hint(config) }))
    .catch(() => {})
}

export async function fund(config: Config) {
  const address = state.session?.address ?? state.address
  if (!address) throw new Error('Sign in with Tempo ID first.')
  if (fixture) {
    const [fixtures] = await Promise.all([import('./fixtures.ts'), asked()])
    fixtures.balances.mach += Limits.WebWallet.fixtureMintUnits
    await refresh(config)
    return 'received'
  }
  const accounts = ready ?? (await wallet(config))
  const result = await accounts.funding.open({ address, ...hint(config) }).catch(declined)
  void refresh(config).catch(() => {})
  return result?.status
}

export async function refresh(config: Config) {
  const address = state.address
  if (!address) return undefined
  const { balance, balances } = await holdings(config, address)
  apply({ address, balances, type: 'held' })
  return balance
}

async function holdings(config: Config, address: Address) {
  const [loaded, fixtures] = fixture ? [undefined, await import('./fixtures.ts')] : [await chain(), undefined]
  const client = loaded ? loaded[1].createClient({ chain: loaded[2].tempo, transport: loaded[1].http(config.rpc) }) : undefined
  const read = (token: Config['tokens'][number]) =>
    !loaded || !client
      ? Promise.resolve(fixtures?.balances[token.id])
      : loaded[1].Actions.token.getBalance(client, { account: address, token: token.address }).then((balance) => balance.amount)
  const entries = await Promise.all(config.tokens.map(async (token) => [token.id, await read(token).catch(() => undefined)] as const))
  const balances = Object.fromEntries(entries.filter((entry): entry is readonly [Currency, bigint] => entry[1] !== undefined)) as Partial<
    Record<Currency, bigint>
  >
  const balance = Object.values(balances).reduce((sum, value) => sum + value, 0n)
  return { balance, balances }
}

const feeCurrencies: readonly Currency[] = ['usdce', 'ousd', 'pathusd']

export function machChannelFeeToken(config: Config, balances: Partial<Record<Currency, bigint>>, fallback: Address) {
  let best: Address | undefined
  let bestBalance = 0n
  for (const id of feeCurrencies) {
    const held = balances[id] ?? 0n
    if (held > bestBalance) {
      const found = config.tokens.find((item) => item.id === id)
      if (found) {
        best = found.address
        bestBalance = held
      }
    }
  }
  return best ?? fallback
}

export function machChannelPlan(
  config: Config,
  input: Pick<Payment, 'amount' | 'to'>,
  channel: NonNullable<Config['machChannel']>,
  balances: Partial<Record<Currency, bigint>>,
  openData: Hex,
) {
  if (!input.to || (config.credit && input.to.toLowerCase() === config.credit.recipient.toLowerCase()))
    throw new Error('Nothing was sent or charged: this swarm wallet is unavailable.')
  const feeToken = machChannelFeeToken(config, balances, channel.feeToken)
  return {
    calls: [{ data: openData, to: channel.escrow }],
    feeToken,
    limits: [
      { limit: input.amount, token: channel.token },
      { limit: '0.1' as const, token: feeToken },
    ],
  }
}

async function sendMachChannel(config: Config, input: Payment, channel: NonNullable<Config['machChannel']>) {
  const [{ Accounts, Store }, { dialog, viem }, { encodeFunctionData, http, toHex }, { Abis }, Credit] = await Promise.all([
    import('accounts'),
    import('accounts/plugins'),
    import('viem'),
    import('viem/tempo'),
    import('../shared/Credit.ts'),
  ])
  const salt = Credit.salt(toHex(crypto.getRandomValues(new Uint8Array(Limits.SharedCredit.tagBytes))), input.memo)
  const openData = encodeFunctionData({
    abi: Abis.tip20ChannelReserve,
    args: [channel.payee, channel.operator, channel.token, input.amount, salt, input.to],
    functionName: 'open',
  })
  const plan = machChannelPlan(config, input, channel, state.balances, openData)
  const accounts = Accounts.create({
    chain: config.chainId,
    plugins: [dialog(), viem({ transport: http(config.rpc) })],
    store: Store.memory(),
  })
  try {
    await accounts.dialog
      .signIn({
        accessKey: {
          expiry: '10m',
          limits: plan.limits,
        },
      })
      .catch(declined)
    const receipt = await accounts
      .sendTransactionSync({
        calls: plan.calls,
        feeToken: plan.feeToken,
        throwOnReceiptRevert: true,
      })
      .catch(declined)
    if (receipt.status === 'reverted') throw new Error('Transaction reverted.')
    if (!state.session && receipt.from) apply({ address: receipt.from, type: 'paid' })
    void refresh(config).catch(() => {})
    return receipt.transactionHash
  } finally {
    void accounts.signOut().catch(() => {})
  }
}
