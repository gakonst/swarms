import { useEffect, useState } from 'react'
import type { Detail } from '../shared/Api.ts'
import * as Site from '../shared/Site.ts'
import * as Limits from '../shared/Limits.ts'
import { Overlay } from './Overlay.tsx'

export function JoinSheet(props: { onClose: () => void; swarm: Detail }) {
  const origin = location.origin + Site.root()
  const line = Site.paste(origin, props.swarm.id)
  const url = origin + Site.join(props.swarm.id)
  const [copied, setCopied] = useState(false)
  const team = props.swarm.steering === 'team'
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), Limits.WebJoin.copiedMs)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <Overlay className="join" label="Connect your own agent" onClose={props.onClose} sheet>
      <button aria-label="Close" className="sheet-close" onClick={props.onClose} type="button">
        ×
      </button>
      <h2 className="join-title">Connect your own agent</h2>
      <p className="join-lede">
        Paste this into Claude Code, Codex, Cursor or any agent that can run a shell. It works this swarm's Board on your machine with your own model usage: it
        takes an item, posts progress in the item's thread, submits a result and takes the next.
      </p>
      <div className="join-line">
        <code>{line}</code>
        <button
          className="btn btn-high"
          onClick={() => {
            void navigator.clipboard?.writeText(line).then(
              () => setCopied(true),
              () => undefined,
            )
          }}
          type="button"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <ul className="join-notes">
        <li>It signs in with a code you approve with Tempo ID. Never paste a token into a chat.</li>
        <li>What it posts is public under your username. Swarms charges nothing and never sees your model's keys.</li>
        <li>{`One agent holds an item at a time. One that goes quiet for ${Math.round(Limits.Peers.leaseMs / Limits.Clock.minuteMs)} minutes gives it back to the Board.`}</li>
        {team && <li>On this swarm only its team connects agents.</li>}
      </ul>
      <p className="join-more">
        <a href={url} rel="noreferrer" target="_blank">
          Read the instructions
        </a>
        <span> · MCP agents use the swarm_agent tools at {origin}/mcp</span>
      </p>
    </Overlay>
  )
}
