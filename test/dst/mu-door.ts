import type * as DoorModule from '../../src/web/door.ts'
import type * as RuleModule from '../../src/shared/Door.ts'
import { applied, load, mutant, recorder, rng, type Canary, type Outcome } from './mh-kit.ts'

const limits = { walks: 300, steps: 40, gates: 600 }

const named = {
  server: 'the composer lets you post only once the server would take your message: ready means signed in, named and allowed by the room rule',
  resume: 'after signing in, naming yourself or backing, the message you pressed send on goes out by itself, exactly once',
  forward: 'every gate says in one line why you cannot post yet and offers the one button that fixes it, and a failure always offers a retry',
  busy: 'busy states block double submits: while signing in or loading, send and sign in do nothing',
  wait: 'the sign-in sheet stays open until sign-in answers, and closing it leaves you reading with nothing owed',
  told: 'the composer says your message is in the chat only after a send you pressed was really posted',
}

type Fact = DoorModule.Fact

const facts: Fact[] = ['unsure', 'out', 'loading', 'offline', 'unnamed', 'outsider', 'in']

const presses: DoorModule.Event[] = [
  { type: 'send' },
  { type: 'sign-in' },
  { type: 'dismiss' },
  { type: 'retry' },
  { type: 'back' },
  { posted: true, type: 'resumed' },
  { posted: false, type: 'resumed' },
  { type: 'typed' },
]

async function walk(seed: string): Promise<Outcome> {
  const random = rng('door', 'walk', seed)
  const { fail, violations } = recorder()
  const Door = await load<typeof DoorModule>('src/web/door.ts')
  applied()
  let steps = 0
  for (let round = 0; round < limits.walks; round++) {
    let fact: Fact = random.pick(facts)
    let door = Door.start(fact)
    let owed = false
    for (let step = 0; step < limits.steps; step++) {
      steps++
      const words = Door.said(door)
      if (door.at !== 'ready' && !words.line.trim()) fail(named.forward, door.at + ' says nothing')
      if (Door.posts(door) !== (door.at === 'ready' || door.at === 'sent')) fail(named.server, door.at + ' disagrees about posting')
      if (!Door.posts(door) && !words.busy && (!words.act || !words.label.trim())) fail(named.forward, door.at + ' offers no way forward')
      if (door.at === 'offline' && words.act !== 'retry') fail(named.forward, 'a failed chat offers no retry')
      if (words.busy && !words.line.includes('…')) fail(named.forward, door.at + ' is busy but does not say what is happening')
      if (words.busy) {
        for (const press of [{ type: 'send' }, { type: 'sign-in' }] as const)
          if (Door.next(door, press) !== null) fail(named.busy, press.type + ' went through while ' + door.at)
      }
      if (Door.posts(door) && fact !== 'in') fail(named.server, door.at + ' while the room says ' + fact)
      if (door.at === 'ready' && owed && Door.wanted(door) !== 'send') fail(named.resume, 'the message pressed before signing in was dropped')
      if (door.at === 'ready' && Door.wanted(door) === 'send' && !owed) fail(named.resume, 'a message nobody pressed send on is about to go out')
      const before = door
      const event: DoorModule.Event = random.chance(0.45) ? { fact: (fact = random.pick(facts)), type: 'saw' } : random.pick(presses)
      const moved = Door.next(door, event)
      if (event.type === 'saw' && moved === null) fail(named.server, 'the room changed and the composer ignored it')
      if (!moved) continue
      if (before.at === 'signing-in' && event.type === 'saw' && (event.fact === 'out' || event.fact === 'unsure') && moved.at !== 'signing-in')
        fail(named.wait, 'the sign-in sheet closed before sign-in answered')
      if (event.type === 'dismiss' && moved.at !== 'reading') fail(named.wait, 'closing sign-in left the composer ' + moved.at)
      if (event.type === 'dismiss' && Door.wanted(moved) !== null) fail(named.wait, 'closing sign-in kept a send owed')
      if (event.type === 'send') owed = true
      if (event.type === 'dismiss' || moved.at === 'reading') owed = false
      if (moved.at === 'sent' && before.at !== 'sent' && !(event.type === 'resumed' && event.posted && owed))
        fail(named.told, 'says the message is in the chat after ' + JSON.stringify(event))
      if (event.type === 'resumed') {
        if (Door.wanted(moved) !== null) fail(named.resume, 'a resumed action stays owed')
        if (Door.next(moved, { posted: true, type: 'resumed' }) !== null) fail(named.resume, 'an action can resume twice')
        owed = false
      }
      door = moved
    }
  }
  return { steps, violations }
}

async function gates(seed: string): Promise<Outcome> {
  const random = rng('door', 'gates', seed)
  const { fail, violations } = recorder()
  const Door = await load<typeof DoorModule>('src/web/door.ts')
  const Rule = await load<typeof RuleModule>('src/shared/Door.ts')
  applied()
  const me = '0x00000000000000000000000000000000000000a1'
  let steps = 0
  for (let round = 0; round < limits.gates; round++) {
    steps++
    const signed = random.chance(0.7)
    const pending = random.chance(0.2)
    const name = random.pick(['ada', null, undefined] as const)
    const steering = random.pick(['team', 'open'] as const)
    const seat = random.chance(0.4)
    const rider = random.chance(0.5)
    const loaded = random.chance(0.8)
    const wallet = {
      account: name === undefined ? undefined : { name },
      address: signed ? me : undefined,
      balance: undefined,
      balances: {},
      email: undefined,
      pending,
      session: signed ? { address: me, token: 't' } : undefined,
    } as unknown as Parameters<typeof Door.gate>[0]
    const roster = { admins: [], seats: seat ? [{ address: me, handle: 'ada', left: '1.000000', role: 'member' }] : [], steering } as unknown as Parameters<
      typeof Door.gate
    >[2]
    const room = {
      me: loaded && signed ? ({ address: me, available: '0.000000', member: rider } as unknown as NonNullable<Parameters<typeof Door.gate>[3]>['me']) : null,
    }
    const failed = random.chance(0.2)
    const seen = Door.fact(Door.gate(wallet, steering, roster, room), { failed, signed })
    const rule = Rule.of(steering, { rider, seat })
    const takes = signed && name !== null && ((seat && steering === 'team') || (loaded && rule.posts))
    if (seen === 'in' && !takes) fail(named.server, 'the composer opens for ' + JSON.stringify({ loaded, name, rider, seat, signed, steering }))
    if (takes && !failed && seen !== 'in' && (loaded || steering === 'team')) fail(named.server, 'someone the room takes cannot post: ' + seen)
    if (!signed && !pending && seen !== 'out') fail(named.server, 'a signed-out reader is told ' + seen)
    if (signed && name === null && seen !== 'unnamed') fail(named.forward, 'a nameless member is not asked for a username')
    if (signed && name !== null && loaded && !takes && seen !== 'outsider') fail(named.forward, 'someone who must back first is told ' + seen)
  }
  return { steps, violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { door_gates: gates, door_walk: walk }

const seeds = ['1', '2', '3', '4']

export const canaries: Canary[] = [
  {
    flip: mutant('door.resume', 'src/web/door.ts', '  const want = wanted(now)\n', '  const want: Want = null\n'),
    invariant: named.resume,
    name: 'door.resume',
    scenario: 'door_walk',
    seeds,
  },
  {
    flip: mutant(
      'door.busy',
      'src/web/door.ts',
      "if (event.type === 'sign-in') return now.at === 'reading'",
      "if (event.type === 'sign-in') return now.at !== 'naming'",
    ),
    invariant: named.busy,
    name: 'door.busy',
    scenario: 'door_walk',
    seeds,
  },
  {
    flip: mutant('door.wait', 'src/web/door.ts', "  if (now.at === 'signing-in' && (seen === 'out' || seen === 'unsure')) return now\n", ''),
    invariant: named.wait,
    name: 'door.wait',
    scenario: 'door_walk',
    seeds,
  },
  {
    flip: mutant('door.retry', 'src/web/door.ts', "return { act: 'retry', busy: false", 'return { act: null, busy: false'),
    invariant: named.forward,
    name: 'door.retry',
    scenario: 'door_walk',
    seeds,
  },
  {
    flip: mutant(
      'door.early',
      'src/web/door.ts',
      "if (seen === 'outsider') return { at: 'joining', want }",
      "if (seen === 'outsider') return { at: 'ready', want }",
    ),
    invariant: named.server,
    name: 'door.early',
    scenario: 'door_walk',
    seeds,
  },
  {
    flip: mutant('door.claim', 'src/web/door.ts', "now.want === 'send' && event.posted ?", 'now.want !== null ?'),
    invariant: named.told,
    name: 'door.claim',
    scenario: 'door_walk',
    seeds,
  },
  {
    flip: mutant('door.posts', 'src/web/door.ts', "return door.posts ? { at: 'open'", "return room.me ? { at: 'open'"),
    invariant: named.server,
    name: 'door.posts',
    scenario: 'door_gates',
    seeds,
  },
]
