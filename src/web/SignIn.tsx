import type { Config } from '../shared/Api.ts'
import * as Attempt from './attempt.ts'
import { Alert, explain } from './Alert.tsx'
import { ConnectRow } from './Connect.tsx'
import { useAttempt, useWallet } from './hooks.ts'
import { Overlay } from './Overlay.tsx'
import * as Wallet from './wallet.ts'

export function SignIn(props: { config: Config | undefined; onClose: () => void; onDone?: (() => void) | undefined }) {
  const wallet = useWallet()
  const [attempt, run] = useAttempt()
  const busy = Attempt.busy(attempt)
  const error = Attempt.error(attempt)
  const config = props.config
  return (
    <Overlay className="money-sheet" label="Sign in" onClose={props.onClose} sheet>
      {wallet.session ? (
        <>
          <h3>Signed in</h3>
          <ConnectRow />
          <button className="btn btn-high fuel-go" onClick={props.onDone ?? props.onClose} type="button">
            Continue
          </button>
        </>
      ) : (
        <>
          <h3>Sign in with Tempo ID</h3>
          <button
            aria-busy={busy || undefined}
            className="btn btn-high fuel-go"
            disabled={!config || busy}
            onClick={() => config && void run(() => Wallet.signIn(config))}
            type="button"
          >
            {busy ? 'Signing in…' : 'Continue with passkey'}
          </button>
          {error && <Alert title={explain(error).title} tone={explain(error).why === 'cancelled' ? 'warn' : 'bad'} />}
        </>
      )}
    </Overlay>
  )
}
