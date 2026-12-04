import { useEffect } from 'react'
import type { Config, Profile as Read, Summary } from '../shared/Api.ts'
import { decimal } from '../shared/Memo.ts'
import * as Nickname from '../shared/Nickname.ts'
import * as Status from '../shared/Status.ts'
import { explain } from './Alert.tsx'
import * as Api from './api.ts'
import * as Attempt from './attempt.ts'
import { MoneyChip } from './Chip.tsx'
import { ConnectRow } from './Connect.tsx'
import { usd } from './format.ts'
import { useAttempt, useConfig, useFunding, usePoll, useWallet } from './hooks.ts'
import { Lost } from './Lost.tsx'
import { Inline } from './Markdown.tsx'
import { Avatar } from './Room.tsx'
import { Link, navigate } from './router.tsx'
import * as Wallet from './wallet.ts'
import * as Wire from './wire.ts'
import './plain.css'

export function whose(who: string) {
  return decodeURIComponent(who).trim().replace(/^@/, '').toLowerCase()
}

export function mine(account: { name: string | null } | undefined, address: string) {
  return `/u/${account?.name ?? address}`
}

const waiting = (
  <section aria-busy="true" className="page lost">
    <span className="lost-orbit" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  </section>
)

function Balance(props: { config: Config | undefined }) {
  const wallet = useWallet()
  const [funding, add] = useFunding(props.config)
  const failed = funding.at === 'failed' ? explain(funding.error) : undefined
  useEffect(() => {
    if (props.config && funding.at !== 'adding') Wallet.primeFunds(props.config)
  }, [props.config, funding.at])
  return (
    <div className="plain-balance">
      <span className="plain-sum">{wallet.balance === undefined ? '…' : usd(decimal(wallet.balance))}</span>
      <button
        aria-busy={funding.at === 'adding' || undefined}
        className="btn btn-medium"
        disabled={!props.config || funding.at === 'adding'}
        onClick={() => void add()}
        type="button"
      >
        {funding.at === 'adding' ? 'Adding…' : 'Add funds'}
      </button>
      {failed && (
        <p className="plain-meta plain-bad" role="alert">
          {failed.title}
        </p>
      )}
    </div>
  )
}

export function Profile(props: { who: string }) {
  const who = whose(props.who)
  const config = useConfig()
  const [read, , setRead] = usePoll(() => Api.rider(who), null, `rider:${who}`)
  const known = read.data !== undefined
  useEffect(
    () => (known ? Api.following<Read>(`/v1/riders/${encodeURIComponent(who)}`, (profile) => setRead(() => profile)) : undefined),
    [who, known, setRead],
  )
  const wallet = useWallet()
  const list = Wire.useSwarms()
  const data: Read | undefined = read.data
  const handle = data ? (data.rider.name ? `@${data.rider.name}` : data.rider.handle) : undefined
  useEffect(() => {
    if (handle) document.title = `${handle} · Swarms`
  }, [handle])
  if (!data)
    return read.error ? (
      <Lost title={/no rider/i.test(read.error) ? 'Nobody by this name.' : 'This page did not load.'}>
        <Link className="lost-row" to="/">
          #general <span aria-hidden="true">→</span>
        </Link>
      </Lost>
    ) : (
      waiting
    )
  const own = wallet.address === data.rider.address.toLowerCase()
  const listed = new Map<string, Summary>((list.data?.swarms ?? []).map((swarm) => [swarm.id, swarm]))
  const swarms = data.swarms.filter((swarm) => !Status.test(swarm))
  return (
    <div className="page plain">
      <header className="plain-head">
        <Avatar address={data.rider.address} handle={data.rider.handle} />
        <h1 className="plain-title">{handle}</h1>
      </header>
      {own && <Balance config={config} />}
      {own && <ConnectRow />}
      <section aria-label="Swarms" className="plain-band">
        <h2 className="plain-meta">Swarms</h2>
        {swarms.length > 0 ? (
          <ul className="plain-list">
            {swarms.map((swarm) => {
              const summary = listed.get(swarm.id)
              return (
                <li key={swarm.id}>
                  <Link className="plain-row" to={Nickname.path(swarm)}>
                    <span className="plain-name">
                      <Inline text={swarm.title} />
                    </span>
                    {summary && <MoneyChip swarm={summary} />}
                  </Link>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="plain-meta">{own ? <Link to="/new">Start a swarm</Link> : 'None yet.'}</p>
        )}
      </section>
      {own && (
        <button className="plain-out" onClick={() => Wallet.disconnect()} type="button">
          Sign out
        </button>
      )}
    </div>
  )
}

export function Me(props: { config: Config | undefined }) {
  const wallet = useWallet()
  const [signIn, run] = useAttempt()
  const address = wallet.address
  const name = wallet.account?.name
  useEffect(() => {
    if (address) navigate(mine(wallet.account, address), { replace: true })
  }, [address, name])
  if (address || wallet.pending) return waiting
  return (
    <Lost title={Attempt.error(signIn) ?? 'Sign in to see your profile.'}>
      <button
        aria-busy={Attempt.busy(signIn) || undefined}
        className="lost-row"
        disabled={!props.config || Attempt.busy(signIn)}
        onClick={() => {
          const config = props.config
          if (config) void run(() => Wallet.signIn(config))
        }}
        type="button"
      >
        {Attempt.busy(signIn) ? (
          'Signing in…'
        ) : (
          <>
            Sign in <span aria-hidden="true">→</span>
          </>
        )}
      </button>
    </Lost>
  )
}
