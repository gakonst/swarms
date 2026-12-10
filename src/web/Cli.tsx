import { type FormEvent, useEffect, useState } from 'react'
import type { Config } from '../shared/Api.ts'
import * as Site from '../shared/Site.ts'
import { here } from './boot.ts'
import { useAttempt } from './hooks.ts'
import { Lost } from './Lost.tsx'
import * as Wallet from './wallet.ts'
import * as Limits from '../shared/Limits.ts'

export function CliLogin(props: { config: Config | undefined }) {
  const [code, setCode] = useState(() => here().searchParams.get('code') ?? '')
  const [attempt, run] = useAttempt()
  const [address, setAddress] = useState<string>()
  useEffect(() => {
    document.title = 'Sign in to the CLI · Swarms'
  }, [])
  const approve = async (event: FormEvent) => {
    event.preventDefault()
    const config = props.config
    if (!config || attempt.at === 'busy' || !code.trim()) return
    const done = await run(async () => {
      const session = await Wallet.mint(config)
      const response = await fetch(Site.at('/v1/auth/device/approve'), {
        body: JSON.stringify({ code }),
        headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' },
        method: 'POST',
      })
      const body = (await response.json().catch(() => ({}))) as { address?: string; detail?: string }
      if (!response.ok) throw new Error(body.detail ?? `The server answered ${response.status}.`)
      return body.address ?? session.address
    })
    if (done) setAddress(done.value)
  }
  if (address !== undefined)
    return (
      <Lost title="The CLI is signed in. Go back to your terminal.">
        <span className="lost-row">
          {address.slice(0, Limits.SharedMention.headChars)}…{address.slice(-Limits.SharedMention.tailChars)}
        </span>
      </Lost>
    )
  return (
    <Lost title={attempt.at === 'failed' ? attempt.error : 'Sign in to the Swarms CLI'}>
      <form className="cli-login" onSubmit={approve}>
        <label className="lost-row">
          Code
          <input
            autoCapitalize="characters"
            className="field"
            autoComplete="off"
            name="code"
            onChange={(event) => setCode(event.target.value)}
            placeholder="BCDF-GHJK"
            spellCheck={false}
            value={code}
          />
        </label>
        <button className="lost-row" disabled={attempt.at === 'busy' || !props.config || !code.trim()} type="submit">
          {attempt.at === 'busy' ? 'Signing in…' : 'Sign in with Tempo ID'} <span aria-hidden="true">→</span>
        </button>
        <p className="cli-login-note">Only continue if you ran swarms login yourself and it shows this code.</p>
      </form>
    </Lost>
  )
}
