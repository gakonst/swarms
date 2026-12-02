import type { ReactNode } from 'react'

export function Lost(props: { children: ReactNode; title: string }) {
  return (
    <section className="page lost">
      <h1>{props.title}</h1>
      <nav className="lost-actions">{props.children}</nav>
    </section>
  )
}
