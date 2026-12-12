import { useState } from 'react'
import * as Api from './api.ts'
import * as Site from '../shared/Site.ts'
import * as Nickname from '../shared/Nickname.ts'
import { usePath } from './router.tsx'
import { type Persona, persona, personas } from './stage.ts'
import './sandbox.css'

const scenarios: readonly { id: string; label: string; tag: string }[] = [
  { id: 'solve-p-np-limited', label: 'Solve P = NP.', tag: 'Rate limited' },
  { id: 'sub-rotation-live', label: 'EVM precompile fuzzing', tag: '3-sub rotation' },
  { id: 'long-research-thread', label: 'ZK proof verification', tag: '24 msgs' },
  { id: 'libyaml-stuck', label: 'Port libyaml to safe Rust', tag: 'Stuck · 503' },
  { id: 'needs-money-swarm', label: 'Rust HTTP/3 fuzzer', tag: 'Out of money' },
  { id: 'connected-only-idle', label: 'Local GPU kernel tuning', tag: 'Connected-only' },
  { id: 'fresh-starting', label: 'Stablecoin settlement sim', tag: 'Booting' },
  { id: 'goal-met-archived', label: 'SHA-256 SIMD benchmark', tag: 'Archived' },
]

function buildUrl(targetPath: string, nextPersona: Persona) {
  const url = new URL(Site.at(targetPath), location.origin)
  url.searchParams.set('fixture', '')
  url.searchParams.set('as', nextPersona)
  return `${url.pathname}${url.search.replace(/([?&]fixture)=(?=&|$)/, '$1')}${url.hash}`
}

export function Sandbox() {
  const [open, setOpen] = useState(false)
  const [pushed, setPushed] = useState(0)
  const path = usePath()

  if (!Api.fixture) return null

  const active = personas.find((item) => item.id === persona) ?? personas[0]!
  const activeSwarm = Nickname.direct(path)?.id

  const switchPersona = (next: Persona) => {
    location.assign(buildUrl(`${location.pathname}${location.search}${location.hash}`, next))
  }

  const pushUpdate = () => {
    if (!activeSwarm) return
    void import('./fixtures.ts').then((fixtures) => {
      fixtures.pushLiveMessage(activeSwarm)
      setPushed((count) => count + 1)
    })
  }

  return (
    <aside aria-label="Fixture workbench" className="sandbox">
      {open ? (
        <div className="sandbox-card" role="dialog">
          <div className="sandbox-head">
            <span className="sandbox-title">Workbench</span>
            <button aria-label="Close workbench" className="sandbox-close" onClick={() => setOpen(false)} type="button">
              ×
            </button>
          </div>

          <section className="sandbox-section">
            <div className="sandbox-label">Viewpoint</div>
            <div className="sandbox-personas">
              {personas.map((item) => (
                <button
                  className="sandbox-persona"
                  data-active={item.id === persona || undefined}
                  key={item.id}
                  onClick={() => switchPersona(item.id)}
                  title={item.note}
                  type="button"
                >
                  <span className="sandbox-persona-name">{item.label}</span>
                  <span className="sandbox-persona-note">{item.note}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="sandbox-section">
            <div className="sandbox-label">Scenarios</div>
            <div className="sandbox-scenarios">
              {scenarios.map((item) => (
                <a
                  className="sandbox-scenario"
                  data-active={item.id === activeSwarm || undefined}
                  href={buildUrl(`/s/${encodeURIComponent(item.id)}`, persona)}
                  key={item.id}
                >
                  <span className="sandbox-scenario-name">{item.label}</span>
                  <span className="sandbox-tag">{item.tag}</span>
                </a>
              ))}
            </div>
          </section>

          <div className="sandbox-foot">
            <button
              className="sandbox-action"
              disabled={!activeSwarm}
              onClick={pushUpdate}
              title={activeSwarm ? `Append live AI message to ${activeSwarm}` : 'Open a swarm to push a live AI update'}
              type="button"
            >
              {pushed > 0 ? `+ Push AI update (${pushed})` : '+ Push AI update'}
            </button>
            <a className="sandbox-link" href={buildUrl('/board', persona)}>
              /board
            </a>
          </div>
        </div>
      ) : null}

      <button aria-label={`Workbench · ${active.short}`} aria-expanded={open} className="sandbox-pill" onClick={() => setOpen((value) => !value)} type="button">
        <span aria-hidden="true" className="sandbox-dot" />
        <span>Workbench · {active.short}</span>
      </button>
    </aside>
  )
}
