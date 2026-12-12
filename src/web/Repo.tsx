import { Suspense } from 'react'
import type { Code as Repo } from '../shared/Api.ts'
import { page, preload } from './pages.ts'

const Lazy = page('code', () => import('./Code.tsx').then((module) => module.Code))

export function warmCode() {
  void import('./Code.tsx').then(
    (module) => preload('code', module.Code),
    () => {},
  )
}

export function Code(props: { repo: Repo | null; swarm: string }) {
  return (
    <Suspense
      fallback={
        <div className="repo" aria-busy="true">
          <p className="repo-empty">Opening repository…</p>
        </div>
      }
    >
      <Lazy {...props} />
    </Suspense>
  )
}
