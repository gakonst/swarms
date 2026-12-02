import type { Detail } from '../shared/Api.ts'
import * as Drive from '../shared/Drive.ts'
import { Inline } from './Markdown.tsx'

const labels: Record<Drive.ItemState, string> = { dead: 'Dead end', done: 'Done', flying: 'Now', open: 'Next' }

export function BoardPin(props: { lit: number | undefined; onNew?: (() => void) | undefined; onOpen?: ((id: number) => void) | undefined; swarm: Detail }) {
  const board = props.swarm.board
  if (!board) return null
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
        <p className="todo-stuck">
          <span>{Drive.plain(Drive.reason(board.halt))}</span>
          {open && (
            <button onClick={() => open(board.root)} type="button">
              Reply
            </button>
          )}
        </p>
      )}
      {board.items.length > 0 && (
        <ol className="todo-items">
          {board.items.map((item) => {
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
    </section>
  )
}
