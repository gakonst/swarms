import { Permissions } from 'accounts'
import type * as WalletModule from '../../src/web/wallet.ts'
import { applied, mutant, reload } from './mh-kit.ts'
import { checker, recorder, rng, type Checker, type Outcome } from './mi.ts'

async function wallet(seed: string): Promise<Outcome> {
  const random = rng('wallet', seed)
  const { fail, steps, violations } = recorder()
  let checked = 0
  const a: Checker = checker(fail, () => void checked++)

  const stored = new Map<string, string>()
  const cookies: string[] = []

  Object.assign(globalThis, {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      removeItem: (key: string) => void stored.delete(key),
      setItem: (key: string, value: string) => void stored.set(key, value),
    },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      set cookie(value: string) {
        cookies.push(value)
      },
    },
  })

  const Wallet = await reload<typeof WalletModule>('src/web/wallet.ts', seed)

  const first = '0x00000000000000000000000000000000000000aa'
  const second = '0x00000000000000000000000000000000000000bb'
  const read = (balances: Record<string, bigint>) => ({ at: 'read', balances }) as WalletModule.Held
  const view = (wallet: WalletModule.Wallet) => {
    const state = Wallet.shown(wallet)
    return {
      address: state.address,
      balance: state.balance?.toString(),
      balances: Object.keys(state.balances).sort(),
      email: state.email,
      pending: state.pending,
      session: state.session?.address,
    }
  }

  applied()
  const dstCases: [string, () => void][] = [
    [
      'the wallet moves only along its lifecycle and shows what it holds',
      () => {
        const anonymous: WalletModule.Wallet = { at: 'anonymous', minting: false }
        const minting = Wallet.step(anonymous, { on: true, type: 'minting' })
        a.deepEqual(minting, { at: 'anonymous', minting: true })
        a.equal(Wallet.step(minting, { address: first, seen: undefined, type: 'verifying' }), minting)
        const verifying = Wallet.step(anonymous, { address: first, seen: { address: first, balance: '7', email: 'a@b.c' }, type: 'verifying' })
        a.deepEqual(view(verifying), { address: first, balance: '7', balances: [], email: 'a@b.c', pending: true, session: undefined })
        a.deepEqual(Wallet.step(verifying, { address: second, type: 'undone' }), verifying)
        a.deepEqual(Wallet.step(verifying, { address: first, type: 'undone' }), anonymous)
        const recalled: WalletModule.Wallet = { at: 'recalled', face: { address: first, balance: '7', email: 'a@b.c' } }
        const guest = Wallet.step(recalled, { type: 'restored' })
        a.deepEqual(view(guest), { address: first, balance: '7', balances: [], email: 'a@b.c', pending: false, session: undefined })
        a.equal(Wallet.step(guest, { type: 'restored' }), guest)
        a.equal(Wallet.step(guest, { account: undefined, type: 'named' }), guest)
        a.equal(Wallet.step(guest, { address: second, balances: {}, type: 'held' }), guest)
        a.deepEqual(view(Wallet.step(guest, { address: first, balances: { a: 3n, b: 4n } as never, type: 'held' })), {
          address: first,
          balance: '7',
          balances: ['a', 'b'],
          email: 'a@b.c',
          pending: false,
          session: undefined,
        })
        const signed = Wallet.step(guest, {
          account: undefined,
          balances: undefined,
          email: 'a@b.c',
          session: { address: first, token: 't' },
          type: 'signedIn',
        })
        a.deepEqual(view(signed), { address: first, balance: '7', balances: [], email: 'a@b.c', pending: false, session: first })
        a.deepEqual(view(Wallet.step(signed, { type: 'signedOut' })), view(guest))
        a.deepEqual(Wallet.step(signed, { type: 'disconnected' }), anonymous)
        a.deepEqual(view(anonymous), { address: undefined, balance: undefined, balances: [], email: undefined, pending: false, session: undefined })
      },
    ],
    [
      'a sign-in whose balance read failed shows no balance from another address',
      () => {
        const guest: WalletModule.Wallet = { address: first, at: 'guest', email: 'a@b.c', held: read({ a: 5n }) }
        const signed = Wallet.step(guest, {
          account: undefined,
          balances: undefined,
          email: undefined,
          session: { address: second, token: 't' },
          type: 'signedIn',
        })
        a.deepEqual(view(signed), { address: second, balance: undefined, balances: [], email: undefined, pending: false, session: second })
        const read2 = Wallet.step(guest, {
          account: undefined,
          balances: { b: 2n } as never,
          email: undefined,
          session: { address: second, token: 't' },
          type: 'signedIn',
        })
        a.deepEqual(view(read2), { address: second, balance: '2', balances: ['b'], email: undefined, pending: false, session: second })
      },
    ],
    [
      'paying from another guest wallet while signed in leaves a guest of the new address',
      () => {
        const signed: WalletModule.Wallet = { account: undefined, at: 'signed', email: 'a@b.c', held: read({ a: 5n }), session: { address: first, token: 't' } }
        a.equal(Wallet.step(signed, { address: first, type: 'paid' }), signed)
        const paid = Wallet.step(signed, { address: second, type: 'paid' })
        a.deepEqual(view(paid), { address: second, balance: undefined, balances: [], email: undefined, pending: false, session: undefined })
        a.equal(paid.at, 'guest')
        const guest = Wallet.step({ at: 'anonymous', minting: false }, { address: second, type: 'paid' })
        a.deepEqual(view(guest), view(paid))
      },
    ],
    [
      'older unversioned stored shapes still read, and malformed ones do not',
      () => {
        a.deepEqual(Wallet.readSession(JSON.stringify({ address: first, token: 't' })), { address: first, token: 't' })
        a.deepEqual(Wallet.readSession(JSON.stringify({ address: first, token: 't', v: 1 })), { address: first, token: 't' })
        a.equal(Wallet.readSession(JSON.stringify({ address: '0x12', token: 't' })), undefined)
        a.equal(Wallet.readSession('{'), undefined)
        a.equal(Wallet.readSession(null), undefined)
        a.deepEqual(Wallet.readFace(JSON.stringify({ address: first, balance: '5', email: 'a@b.c' })), {
          account: undefined,
          address: first,
          balance: '5',
          email: 'a@b.c',
        })
        a.deepEqual(Wallet.readFace(JSON.stringify({ address: first, v: 1 })), { account: undefined, address: first, balance: undefined, email: undefined })
        a.equal(Wallet.readFace(JSON.stringify({ balance: '5' })), undefined)
      },
    ],
    [
      'a MACH channel backing opens directly without a redundant approve and picks the largest fee token balance',
      () => {
        const usdce = '0x20C000000000000000000000b9537d11c60E8b50' as const
        const ousd = '0x20c0000000000000000000006a37DA5C996874BE' as const
        const pathusd = '0x20c0000000000000000000000000000000000000' as const
        const mach = '0x20c000000000000000000000f37de3740ADec032' as const
        const escrow = '0x4d50500000000000000000000000000000000000' as const
        const channel = {
          escrow,
          feeToken: usdce,
          operator: '0x515D66247528710Bd536FD46082e74C2C416E647' as const,
          payee: '0x323075C60574080466691d9FE155e1bB80622f65' as const,
          token: mach,
        }
        const config = {
          chainId: 4217,
          machChannel: channel,
          tokens: [
            { address: usdce, id: 'usdce' as const },
            { address: ousd, id: 'ousd' as const },
            { address: pathusd, id: 'pathusd' as const },
            { address: mach, id: 'mach' as const },
          ],
        } as never
        const amount = 1_000_000n
        const swarmWallet = '0xab85aC87b6f7885E05B3a710e1B97af56d251855' as const
        const plan = Wallet.machChannelPlan(config, { amount, to: swarmWallet }, channel, { mach: 5_000_000n, ousd: 5_000_000n, usdce: 1n }, '0xedc53b00')
        a.equal(plan.feeToken, ousd)
        a.equal(plan.calls.length, 1)
        a.equal(plan.calls[0]?.to, escrow)
        const machCharged = plan.calls.reduce(
          (sum, call) => sum + (call.to.toLowerCase() === mach.toLowerCase() || call.to.toLowerCase() === escrow ? amount : 0n),
          0n,
        )
        const resolved = Permissions.resolve({ expiry: '10m', limits: plan.limits }, { chainId: 4217 })
        const machLimit = resolved.limits?.find((entry) => entry.token.toLowerCase() === mach.toLowerCase())?.limit ?? 0n
        a.equal(machCharged <= machLimit, true)
        a.equal(
          resolved.scopes?.some((scope) => scope.address.toLowerCase() === escrow && scope.selector === '0xedc53b00'),
          true,
        )
        const fallback = Wallet.machChannelPlan(config, { amount, to: swarmWallet }, channel, { mach: 5_000_000n }, '0xedc53b00')
        a.equal(fallback.feeToken, usdce)
      },
    ],
  ]
  for (const [dstName, dstRun] of [...dstCases].sort(() => random.next() - 0.5)) {
    a.as(dstName)
    try {
      dstRun()
    } catch (error) {
      fail(dstName, String((error as Error)?.stack ?? error).slice(0, 400))
    }
  }
  return { steps: steps() + checked, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { wallet }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('wallet.held', 'src/web/wallet.ts', "if (owner(wallet) !== address) return { at: 'remembered', balance: undefined }\n", ''),
    invariant: 'a sign-in whose balance read failed shows no balance from another address',
    name: 'wallet.held',
    scenario: 'wallet',
    seeds: ['1', '2'],
  },
  {
    flip: mutant(
      'wallet.switched',
      'src/web/wallet.ts',
      "if (owner(wallet) === address && (wallet.at === 'guest' || wallet.at === 'signed')) return wallet",
      "if (wallet.at === 'signed' || (owner(wallet) === address && wallet.at === 'guest')) return wallet",
    ),
    invariant: 'paying from another guest wallet while signed in leaves a guest of the new address',
    name: 'wallet.switched',
    scenario: 'wallet',
    seeds: ['1', '2'],
  },
  {
    flip: mutant('wallet.older', 'src/web/wallet.ts', ', z.object(sessionFields)])', '])'),
    invariant: 'older unversioned stored shapes still read, and malformed ones do not',
    name: 'wallet.older',
    scenario: 'wallet',
    seeds: ['1', '2'],
  },
  {
    flip: mutant(
      'wallet.mach-no-approve',
      'src/web/wallet.ts',
      'calls: [{ data: openData, to: channel.escrow }]',
      'calls: [{ data: openData, to: channel.token }, { data: openData, to: channel.escrow }]',
    ),
    invariant: 'a MACH channel backing opens directly without a redundant approve and picks the largest fee token balance',
    name: 'wallet.mach-no-approve',
    scenario: 'wallet',
    seeds: ['1', '2'],
  },
  {
    flip: mutant('wallet.mach-fee-token', 'src/web/wallet.ts', 'if (held > bestBalance)', 'if (held > 0n && !best)'),
    invariant: 'a MACH channel backing opens directly without a redundant approve and picks the largest fee token balance',
    name: 'wallet.mach-fee-token',
    scenario: 'wallet',
    seeds: ['1', '2'],
  },
]
