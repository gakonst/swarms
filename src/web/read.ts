import { useEffect, useState } from 'react'
import { message } from './hooks.ts'

export type Read<T> = { at: 'loading' } | { at: 'failed'; why: string } | { at: 'ready'; value: T }

export function useRead<T>(key: string, load: () => Promise<T>, preset?: T): Read<T> {
  const [held, setHeld] = useState<{ key: string; read: Read<T> }>(() => ({
    key,
    read: preset === undefined ? { at: 'loading' } : { at: 'ready', value: preset },
  }))

  useEffect(() => {
    if (preset !== undefined) return setHeld({ key, read: { at: 'ready', value: preset } })
    let alive = true
    setHeld({ key, read: { at: 'loading' } })
    load().then(
      (value) => alive && setHeld({ key, read: { at: 'ready', value } }),
      (error: unknown) => alive && setHeld({ key, read: { at: 'failed', why: message(error) } }),
    )
    return () => {
      alive = false
    }
  }, [key, preset])

  return held.key === key ? held.read : { at: 'loading' }
}
