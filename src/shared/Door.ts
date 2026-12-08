export type Door = { posts: boolean; steers: 'backing' | null }

export function of(who: { rider: boolean }): Door {
  return { posts: who.rider, steers: who.rider ? 'backing' : null }
}
