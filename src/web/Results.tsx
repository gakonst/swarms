import { Suspense, useState } from 'react'
import * as Answer from '../shared/Answer.ts'
import type { Artifact, Branch, Detail, Member, Update } from '../shared/Api.ts'
import type { Progress } from '../shared/Progress.ts'
import * as Status from '../shared/Status.ts'
import type * as Wishlist from '../shared/Wishlist.ts'
import type { CrewStatus } from './Room.tsx'
import { Explored } from './Explored.tsx'
import { ago, short, spent, usd } from './format.ts'
import { useNow } from './hooks.ts'
import { Inline, Markdown } from './Markdown.tsx'
import * as News from './news.ts'
import * as Limits from '../shared/Limits.ts'

function source(artifact: Artifact) {
  return /^https?:/.test(artifact.url) ? `${artifact.url}?v=${artifact.version}` : artifact.url
}

const marks = { image: '◩', json: '{ }', markdown: '¶', page: '▦', table: '▤', text: '≡' } as const

function Preview(props: { artifact: Artifact }) {
  const artifact = props.artifact
  if (artifact.form === 'page')
    return (
      <span className="made-preview" data-form="page">
        <iframe
          aria-hidden="true"
          loading="lazy"
          referrerPolicy="no-referrer"
          sandbox="allow-scripts"
          scrolling="no"
          src={source(artifact)}
          tabIndex={-1}
          title=""
        />
      </span>
    )
  if (artifact.form === 'image')
    return (
      <span className="made-preview" data-form="image">
        <img alt="" loading="lazy" src={source(artifact)} />
      </span>
    )
  return (
    <span className="made-preview" data-form={artifact.form}>
      <i aria-hidden="true">{marks[artifact.form]}</i>
    </span>
  )
}

function UpdateRow(props: { count: number; text: string }) {
  const [opened, setOpened] = useState(false)
  const gist = Answer.gist(props.text) || 'An update'
  const text = props.text.trim()
  const expandable = text !== gist.trim() && text.length > gist.length
  if (!expandable)
    return (
      <p className="news-line">
        <Inline text={gist} />
        {props.count > 1 && <small className="news-count">×{props.count}</small>}
      </p>
    )
  return (
    <details
      className="news-fold"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true)
      }}
    >
      <summary>
        <span>
          <Inline text={gist} />
          {props.count > 1 && <small className="news-count">×{props.count}</small>}
        </span>
      </summary>
      {opened && (
        <Suspense fallback={<p>{text}</p>}>
          <Markdown text={props.text} />
        </Suspense>
      )}
    </details>
  )
}

export function published(artifacts: readonly Artifact[]) {
  return artifacts.filter((artifact) => artifact.slug !== 'wishlist' && artifact.slug !== 'surface')
}

export function Results(props: {
  artifacts: readonly Artifact[] | undefined
  branches: readonly Branch[] | undefined
  crew: CrewStatus
  progress: Progress | null | undefined
  members: readonly Member[]
  onChat: () => void
  onOpen: (slug: string) => void
  onSteer: ((note: string) => void) | undefined
  swarm: Detail
  updates: readonly Update[] | undefined
  wishes: readonly Wishlist.Wish[]
}) {
  const swarm = props.swarm
  const archived = !!swarm.archivedAt || swarm.status === 'archived'
  const now = useNow(Limits.Clock.minuteMs)
  const [more, setMore] = useState(false)
  if (!props.artifacts)
    return (
      <div aria-busy="true" className="results result-loading">
        <span className="sr-only">Loading results…</span>
        <div aria-hidden="true" className="result-metrics result-skeleton-metrics">
          <div className="result-skeleton-cell">
            <span className="result-skeleton-bar" data-w="short" />
            <span className="result-skeleton-bar" data-w="value" />
          </div>
          <div className="result-skeleton-cell">
            <span className="result-skeleton-bar" data-w="short" />
            <span className="result-skeleton-bar" data-w="value" />
          </div>
          <div className="result-skeleton-cell">
            <span className="result-skeleton-bar" data-w="short" />
            <span className="result-skeleton-bar" data-w="value" />
          </div>
          <div className="result-skeleton-cell">
            <span className="result-skeleton-bar" data-w="short" />
            <span className="result-skeleton-bar" data-w="value" />
          </div>
        </div>
        <div aria-hidden="true" className="result-skeleton-cards">
          <div className="result-skeleton-card" />
          <div className="result-skeleton-card" />
        </div>
      </div>
    )

  const handle = (address: string) => props.members.find((member) => member.address === address)?.handle ?? short(address)
  const made = published(props.artifacts)
  const pictured = made.filter((artifact) => artifact.form === 'page' || artifact.form === 'image')
  const written = made.filter((artifact) => artifact.form !== 'page' && artifact.form !== 'image')
  const asked = [...swarm.notes].sort((a, b) => Number(b.weight) - Number(a.weight)).slice(0, Limits.WebResults.asked)
  const items = News.folded([
    ...swarm.contributions.map((item, index): News.Item => ({
      amount: item.amount,
      at: item.at,
      key: `c${index}`,
      kind: 'backed',
      note: item.note,
      who: handle(item.contributor),
    })),
    ...(props.updates ?? [])
      .filter((update) => update.text.trim())
      .map((update, index): News.Item => ({
        at: update.at,
        count: 1,
        key: `u${index}`,
        kind: 'update',
        text: update.text,
      })),
  ])
  const shown = more ? items : items.slice(0, Limits.WebResults.shown)
  const counts = swarm.board?.counts
  const out = Status.broke(swarm)

  return (
    <div className="results">
      <dl aria-label="Swarm summary" className="result-metrics">
        {counts && (
          <>
            <div>
              <dt>Done</dt>
              <dd>{counts.done}</dd>
            </div>
            <div>
              <dt>Dead ends</dt>
              <dd>{counts.dead}</dd>
            </div>
          </>
        )}
        <div>
          <dt>Spent</dt>
          <dd>{spent(swarm.spent)}</dd>
        </div>
        <div data-out={out || undefined}>
          <dt>Left</dt>
          <dd>{Status.planned(swarm) ? 'On plan' : usd(Status.spendable(swarm))}</dd>
        </div>
      </dl>

      <section aria-labelledby="made-title" className="result-section">
        <div className="result-section-head">
          <h2 id="made-title">Artifacts</h2>
          {made.length > 0 && <span className="result-count">{made.length}</span>}
        </div>
        {pictured.length > 0 && (
          <ul className="made">
            {pictured.map((artifact) => (
              <li key={artifact.slug}>
                <button onClick={() => props.onOpen(artifact.slug)} type="button">
                  <Preview artifact={artifact} />
                  <span className="made-text">
                    <b>
                      <Inline text={artifact.title} />
                    </b>
                    {artifact.summary && <Inline text={artifact.summary} />}
                    {artifact.updatedAt && <small>Updated {ago(artifact.updatedAt, now)}</small>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {written.length > 0 && (
          <ul className="made-rows">
            {written.map((artifact) => (
              <li key={artifact.slug}>
                <button onClick={() => props.onOpen(artifact.slug)} type="button">
                  <i aria-hidden="true">{marks[artifact.form]}</i>
                  <span>
                    <b>
                      <Inline text={artifact.title} />
                    </b>
                    {artifact.summary && <Inline text={artifact.summary} />}
                  </span>
                  {artifact.updatedAt && <small>{ago(artifact.updatedAt, now)}</small>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {!made.length && (
          <div className="result-empty">
            <b>{archived ? 'No artifacts' : 'No artifacts yet'}</b>
            <span>
              {archived ? 'This swarm did not publish any pages, tables, or notes.' : 'Pages, tables, and notes show up here as the swarm publishes them.'}
            </span>
          </div>
        )}
      </section>

      {(props.progress || (props.branches?.length ?? 0) > 0) && (
        <section aria-labelledby="explored-title" className="result-section">
          <div className="result-section-head">
            <h2 id="explored-title">How it got here</h2>
          </div>
          <Explored branches={props.branches} crew={props.crew} progress={props.progress} />
        </section>
      )}

      {asked.length > 0 && (
        <section className="result-section">
          <div className="result-section-head">
            <h2>Backers want</h2>
            <span className="result-count">{asked.length}</span>
          </div>
          <ul className="asked">
            {asked.map((note) => (
              <li key={note.id}>
                <span className="asked-text">
                  “<Inline text={note.note} />”
                </span>
                <span className="asked-weight">
                  {usd(note.weight)} · {note.backers} backer{note.backers === 1 ? '' : 's'}
                </span>
                {!archived && props.onSteer && (
                  <button onClick={() => props.onSteer?.(note.note)} type="button">
                    + Steer this
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="result-section">
        <div className="result-section-head">
          <h2>Updates</h2>
          {items.length > 0 && <span className="result-count">{items.length}</span>}
        </div>
        {items.length ? (
          <ol className="news">
            {shown.map((item) => (
              <li data-kind={item.kind} key={item.key}>
                <span className="news-when">{ago(item.at, now)}</span>
                {item.kind === 'backed' ? (
                  <p className="news-line">
                    <b>{item.who}</b> backed it · {usd(item.amount)}
                    {item.note ? (
                      <span className="news-note">
                        {' '}
                        “<Inline text={item.note} />”
                      </span>
                    ) : null}
                  </p>
                ) : (
                  <UpdateRow count={item.count} text={item.text} />
                )}
              </li>
            ))}
          </ol>
        ) : (
          <div className="result-empty">
            <b>{archived ? 'No updates' : 'No updates yet'}</b>
            {!archived && <span>Progress notes and backing activity will appear here as the swarm runs.</span>}
          </div>
        )}
        {items.length > Limits.WebResults.shown && (
          <button className="result-link" onClick={() => setMore((current) => !current)} type="button">
            {more ? 'Show fewer' : `Show ${items.length - shown.length} more`}
          </button>
        )}
      </section>

      {!archived && props.wishes.length > 0 && (
        <section className="result-section">
          <div className="result-section-head">
            <h2>It needs</h2>
          </div>
          <ul className="needs">
            {props.wishes.slice(0, Limits.WebResults.wishes).map((wish, index) => (
              <li key={index}>{wish.want}</li>
            ))}
          </ul>
          <button className="result-link" onClick={props.onChat} type="button">
            Can you help? Say so in the chat →
          </button>
        </section>
      )}
    </div>
  )
}
