import { useEffect, useRef } from 'react'
import type { Config } from '../shared/Api.ts'
import * as Attempt from './attempt.ts'
import { Alert, explain } from './Alert.tsx'
import { useAttempt, useWallet } from './hooks.ts'
import { Overlay } from './Overlay.tsx'
import * as Wallet from './wallet.ts'

export function SignIn(props: { config: Config | undefined; onClose: () => void; onDone?: (() => void) | undefined; why?: string | undefined }) {
  const wallet = useWallet()
  const [attempt, run] = useAttempt()
  const busy = Attempt.busy(attempt)
  const error = Attempt.error(attempt)
  const told = error ? explain(error) : undefined
  const config = props.config
  const was = useRef(!!wallet.session)
  const done = useRef(props.onDone ?? props.onClose)
  done.current = props.onDone ?? props.onClose
  const signed = !!wallet.session
  useEffect(() => {
    if (!signed && config) Wallet.warm(config)
  }, [config, signed])
  useEffect(() => {
    if (signed && !was.current) done.current()
  }, [signed])
  return (
    <Overlay className="money-sheet" label="Sign in" onClose={props.onClose} sheet>
      {signed ? (
        <>
          <h3>You're signed in</h3>
          {wallet.account?.name && <p className="sign-why">Signed in as @{wallet.account.name}.</p>}
          <button autoFocus className="btn btn-high fuel-go" onClick={props.onClose} type="button">
            Continue
          </button>
        </>
      ) : (
        <>
          <h3>Sign in with Tempo ID</h3>
          {props.why && <p className="sign-why">{props.why}</p>}
          <button
            aria-busy={busy || undefined}
            autoFocus
            className="btn btn-high fuel-go"
            disabled={!config || busy}
            onClick={() => config && void run(() => Wallet.signIn(config))}
            type="button"
          >
            {!config ? 'Loading…' : busy ? 'Signing in…' : 'Continue with passkey'}
          </button>
          {told && (
            <Alert title={told.title} tone={told.why === 'cancelled' ? 'warn' : 'bad'}>
              {told.detail && told.detail !== told.title ? told.detail : undefined}
            </Alert>
          )}
        </>
      )}
    </Overlay>
  )
}
