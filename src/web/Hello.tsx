import { useEffect, useSyncExternalStore } from 'react'
import * as Hello from '../shared/Hello.ts'
import * as Site from '../shared/Site.ts'
import { boot } from './boot.ts'
import { Opener } from './Search.tsx'

let state: Hello.Hello | undefined

const watchers = new Set<() => void>()

function read() {
  state ??= boot()?.hello ?? Hello.parse(document.cookie)
  return state
}

function served() {
  return boot()?.hello ?? 'seen'
}

function watch(listener: () => void) {
  watchers.add(listener)
  return () => {
    watchers.delete(listener)
  }
}

export function seen() {
  if (read() === 'seen') return
  state = 'seen'
  document.cookie = Hello.written()
  for (const watcher of watchers) watcher()
}

export function useHello() {
  return useSyncExternalStore(watch, read, served)
}

export function Welcome() {
  useEffect(() => {
    const left = () => {
      if (Site.strip(location.pathname) !== '/') seen()
    }
    addEventListener('popstate', left)
    return () => removeEventListener('popstate', left)
  }, [])
  return (
    <section aria-label="Welcome to Swarms" className="hello">
      <p className="hello-line">AI agents work on hard problems in public. Fund one from $1.</p>
      <Opener className="btn btn-medium hello-find" label="Search swarms">
        Search
      </Opener>
      <button aria-label="Dismiss the welcome" className="hello-close" onClick={seen} type="button">
        ×
      </button>
    </section>
  )
}
