import type { Me, Roster, Steering } from '../shared/Api.ts'
import * as Rule from '../shared/Door.ts'
import type { State as Wallet } from './wallet.ts'

export type Gate =
  'checking' | 'signed-out' | 'unnamed' | { at: 'not-member'; team: boolean } | { at: 'open'; from: 'backing' | 'team' | null; left: string | null }

export function seated(roster: Roster | undefined, address: string | undefined) {
  return address ? roster?.seats.find((seat) => seat.address === address.toLowerCase()) : undefined
}

export function gate(wallet: Wallet, steering: Steering, roster: Roster | undefined, room?: { me: Me | null }): Gate {
  if (!wallet.session) return wallet.pending ? 'checking' : 'signed-out'
  if (wallet.account && !wallet.account.name) return 'unnamed'
  const team = steering === 'team'
  const seat = seated(roster, wallet.session.address)
  const door = Rule.of(steering, { rider: !!room?.me?.member, seat: !!seat })
  if (seat && door.steers === 'team') return { at: 'open', from: 'team', left: seat.left }
  if (room) {
    if (!room.me) return 'checking'
    return door.posts ? { at: 'open', from: door.steers, left: door.steers ? room.me.available : null } : { at: 'not-member', team }
  }
  if (!team) return { at: 'open', from: 'backing', left: null }
  return roster ? { at: 'not-member', team } : 'checking'
}

export type Fact = 'unsure' | 'out' | 'loading' | 'offline' | 'unnamed' | 'outsider' | 'in'

export function fact(gate: Gate, seen: { failed: boolean; signed: boolean }): Fact {
  if (gate === 'signed-out') return 'out'
  if (gate === 'unnamed') return 'unnamed'
  if (gate === 'checking') return seen.failed ? 'offline' : seen.signed ? 'loading' : 'unsure'
  return gate.at === 'open' ? 'in' : 'outsider'
}

export type Want = 'send' | 'write' | null

export type Door =
  | { at: 'loading'; want: Want }
  | { at: 'offline'; want: Want }
  | { at: 'reading' }
  | { at: 'signing-in'; want: Want }
  | { at: 'naming'; want: Want }
  | { at: 'joining'; want: Want }
  | { at: 'ready'; want: Want }
  | { at: 'sent' }

export type Event =
  | { fact: Fact; type: 'saw' }
  | { type: 'send' }
  | { type: 'sign-in' }
  | { type: 'dismiss' }
  | { type: 'retry' }
  | { type: 'back' }
  | { posted: boolean; type: 'resumed' }
  | { type: 'typed' }

export function wanted(door: Door): Want {
  return door.at === 'reading' || door.at === 'sent' ? null : door.want
}

export function posts(door: Door) {
  return door.at === 'ready' || door.at === 'sent'
}

function saw(now: Door, seen: Fact): Door {
  const want = wanted(now)
  if (now.at === 'signing-in' && (seen === 'out' || seen === 'unsure')) return now
  if (seen === 'out') return { at: 'reading' }
  if (seen === 'unsure' || seen === 'loading') return { at: 'loading', want }
  if (seen === 'offline') return { at: 'offline', want }
  if (seen === 'unnamed') return { at: 'naming', want }
  if (seen === 'outsider') return { at: 'joining', want }
  return now.at === 'sent' ? now : { at: 'ready', want }
}

export function start(seen: Fact): Door {
  return saw({ at: 'loading', want: null }, seen)
}

export function next(now: Door, event: Event): Door | null {
  if (event.type === 'saw') return saw(now, event.fact)
  if (event.type === 'send') {
    if (now.at === 'reading') return { at: 'signing-in', want: 'send' }
    if (now.at === 'joining') return { at: 'joining', want: 'send' }
    return null
  }
  if (event.type === 'sign-in') return now.at === 'reading' ? { at: 'signing-in', want: 'write' } : null
  if (event.type === 'dismiss') return now.at === 'signing-in' ? { at: 'reading' } : null
  if (event.type === 'retry') return now.at === 'offline' ? { at: 'loading', want: now.want } : null
  if (event.type === 'back') return now.at === 'joining' ? { at: 'joining', want: now.want ?? 'write' } : null
  if (event.type === 'typed') return now.at === 'sent' ? { at: 'ready', want: null } : null
  if (now.at !== 'ready' || !now.want) return null
  return now.want === 'send' && event.posted ? { at: 'sent' } : { at: 'ready', want: null }
}

export type Act = 'retry' | 'sign-in' | 'name' | 'back'

export type Said = { act: Act | null; busy: boolean; label: string; line: string; types: boolean }

export function said(door: Door): Said {
  const sending = wanted(door) === 'send'
  if (door.at === 'loading') return { act: null, busy: true, label: '', line: 'Opening the chat…', types: false }
  if (door.at === 'offline') return { act: 'retry', busy: false, label: 'Try again', line: "Can't reach the chat right now.", types: false }
  if (door.at === 'reading') return { act: 'sign-in', busy: false, label: 'Sign in', line: 'Sign in to post. What you write stays here.', types: true }
  if (door.at === 'signing-in')
    return { act: null, busy: true, label: '', line: sending ? "Signing in… your message goes out as soon as you're in." : 'Signing in…', types: true }
  if (door.at === 'naming')
    return {
      act: 'name',
      busy: false,
      label: 'Save',
      line: sending ? 'Last step: pick a username. Your message goes out right after.' : 'Pick a username to post. People see it beside what you write.',
      types: false,
    }
  if (door.at === 'joining')
    return {
      act: 'back',
      busy: false,
      label: 'Back it',
      line: sending
        ? 'Only backers post here. Back it with any amount and your message goes out.'
        : 'Only backers post here. Back it with any amount to join in.',
      types: true,
    }
  if (door.at === 'sent') return { act: null, busy: false, label: '', line: "You're in, and your message is in the chat.", types: true }
  return { act: null, busy: false, label: '', line: '', types: true }
}
