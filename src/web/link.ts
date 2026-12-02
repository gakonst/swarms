export type Link = { at: 'opening'; open: boolean } | { at: 'live' } | { at: 'down'; open: boolean }

export type Event = { type: 'opened' } | { type: 'closed' } | { type: 'welcome' } | { type: 'timeout' }

export const opening: Link = { at: 'opening', open: false }

export function step(link: Link, event: Event): Link {
  if (event.type === 'welcome') return { at: 'live' }
  if (event.type === 'closed') return { at: 'down', open: false }
  if (event.type === 'opened') return link.at === 'live' ? link : { ...link, open: true }
  return link.at === 'opening' ? { at: 'down', open: link.open } : link
}

export function connected(link: Link) {
  return link.at === 'live' || link.open
}
