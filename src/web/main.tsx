import { createRoot, hydrateRoot } from 'react-dom/client'
import type { Named } from '../shared/Api.ts'
import * as Nickname from '../shared/Nickname.ts'
import * as Site from '../shared/Site.ts'
import { App, warmSwarm } from './App.tsx'
import { fixture } from './api.ts'
import { seeded } from './boot.ts'
import * as Local from './local.ts'
import { highlight } from './Markdown.tsx'
import { preload } from './pages.ts'
import '@pierre/words/styles.css'
import './style.css'
import './research.css'
import './room.css'
import './ideas.css'
import './code.css'
import './reins.css'
import './tree.css'
import './swarm.css'
import './shell.css'
import './search.css'
import './phone.css'

function fit() {
  document.documentElement.style.setProperty('--screen', `${Math.round(visualViewport?.height ?? innerHeight)}px`)
  if (scrollY) scrollTo(0, 0)
}

void Local.start({ data: globalThis.__SWARMS_BOOT__?.data ?? {}, now: globalThis.__SWARMS_BOOT__?.now ?? Date.now(), persist: !fixture })

fit()
visualViewport?.addEventListener('resize', fit)
visualViewport?.addEventListener('scroll', fit)
addEventListener('resize', fit)

document.cookie = `swarms_tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}; path=/; max-age=31536000; samesite=lax`

const path = Site.strip(location.pathname)
const named = Nickname.parse(path)
const found = named && seeded<Named | null>(`name:${named.name}`)
const swarm = Nickname.direct(path)?.id ?? found?.swarm
const route = swarm
  ? warmSwarm(swarm)
  : path === '/new' || found === null
    ? import('./New.tsx').then((module) => preload('new', module.New))
    : path === '/about'
      ? import('./About.tsx').then((module) => preload('about', module.About))
      : path === '/docs'
        ? import('./Docs.tsx').then((module) => preload('docs', module.Docs))
        : path === '/faq'
          ? import('./Faq.tsx').then((module) => preload('faq', module.Faq))
          : undefined
const coding = route && /\/code\/?$/.test(path) ? import('./Code.tsx').then((module) => preload('code', module.Code)) : undefined
const root = document.getElementById('root')!
if (root.querySelector('[data-markdown="code-block"]')) void highlight()

if (root.firstChild && globalThis.__SWARMS_BOOT__)
  void Promise.all([route, coding])
    .catch(() => {})
    .then(() => hydrateRoot(root, <App />, { onRecoverableError: (error) => console.warn('Hydration', error) }))
else createRoot(root).render(<App />)
