import { useState } from 'react'
import type { Detail } from '../shared/Api.ts'
import * as Limits from '../shared/Limits.ts'
import * as Drive from '../shared/Drive.ts'
import { Inline } from './Markdown.tsx'

const labels: Record<Drive.ItemState, string> = { dead: 'Dead end', done: 'Done', flying: 'Now', open: 'Next' }

export function BoardPin(props: { lit: number | undefined; onNew?: (() => void) | undefined; onOpen?: ((id: number) => void) | undefined; swarm: Detail }) {
  const board = props.swarm.board
  const [all, setAll] = useState(false)
  const [why, setWhy] = useState(false)
  if (!board) return null
  const most = Limits.WebRoom.boardMost
  const open = props.onOpen
  return (
    <section aria-label="Board" className="todo">
      <header className="todo-head">
        <h2>Board</h2>
        {props.onNew && (
          <button className="todo-new" onClick={props.onNew} type="button">
            New item
          </button>
        )}
      </header>
      {board.halt && (
        <div className="todo-stuck">
          <p className="todo-stuck-line">
            <button aria-expanded={why} className="todo-stuck-why" onClick={() => setWhy(!why)} type="button">
              {Drive.card(board.halt)}
            </button>
            {open && (
              <button className="todo-stuck-reply" onClick={() => open(board.root)} type="button">
                Reply
              </button>
            )}
          </p>
          {why && <p className="todo-stuck-long">{Drive.plain(Drive.reason(board.halt))}</p>}
        </div>
      )}
      {board.items.length > 0 && (
        <ol className="todo-items">
          {(all ? board.items : board.items.slice(0, most)).map((item) => {
            const thread = item.message ?? board.root
            return (
              <li key={item.id}>
                <button
                  aria-pressed={props.lit === thread}
                  className="todo-item"
                  data-state={item.state}
                  disabled={!open}
                  onClick={() => open?.(thread)}
                  type="button"
                >
                  <span className="todo-item-title">
                    <Inline text={item.title} />
                  </span>
                  <small>{labels[item.state]}</small>
                  <i aria-hidden="true">›</i>
                </button>
              </li>
            )
          })}
        </ol>
      )}
      {!all && board.items.length > most && (
        <button aria-label="Show every item" className="todo-new todo-all" onClick={() => setAll(true)} type="button">
          +{board.items.length - most}
        </button>
      )}
    </section>
  )
}
