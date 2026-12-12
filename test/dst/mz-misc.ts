import type * as M1 from '../dispatch.ts'
import type * as TraceModule from '../../src/shared/Trace.ts'
import type * as AboutModule from '../../src/worker/About.ts'
import type * as FlowModule from '../../src/worker/Flow.ts'
import type * as NodesModule from '../../src/worker/Nodes.ts'
import type * as RunnerModule from '../../src/worker/Runner.ts'
import type * as TriageModule from '../../src/worker/Triage.ts'
import * as Limits from '../../src/shared/Limits.ts'
import { applied, load, mutant } from './mh-kit.ts'
import { recorder, rng, type Outcome } from './mi.ts'

export const limits = { aboutSpent: 2_000n, pledge: '100', roundsLeast: 4, roundsMost: 7, share: 0.5 }

const hash = '0x' + '1'.repeat(64)

type Kv = { delete: (key: string) => void; get: (key: string) => unknown; put: (key: string, value: unknown) => void }

async function about_paid(seed: string): Promise<Outcome> {
  const random = rng('about_paid', seed)
  const { fail, holds, same, steps, violations } = recorder()
  const D = await load<typeof M1>('test/dispatch.ts')
  const About = await load<typeof AboutModule>('src/worker/About.ts')
  const Flow = await load<typeof FlowModule>('src/worker/Flow.ts')
  const Runner = await load<typeof RunnerModule>('src/worker/Runner.ts')
  applied()
  const g = D.gateway()
  g.state.side = random.pick(['{"a": 1}', '   ', '[1, 2]'])
  const w = await D.planted(g.route)
  const kv = w.swarm.kv as unknown as Kv
  try {
    await w.swarm.treePledge(D.id, { amount: '12', contributor: D.ana, hash, nid: null })
    await D.until(() => kv.get('dispatcher') !== undefined)
    const rounds = random.int(limits.roundsLeast, limits.roundsMost)
    for (let at = 0; at < rounds; at++) {
      try {
        await About.ensure(w.swarm)
      } catch (error) {
        fail('asked at most tries', String(error).slice(0, 200))
      }
      const life = kv.get('aboutLife') as { at: string; since?: number } | undefined
      if (life?.at === 'idle') kv.put('aboutLife', { ...life, since: 0 })
    }
    holds('asked at most tries', g.sides.length <= Limits.About.tries, g.sides.length + ' asks for ' + rounds + ' unusable answers')
    same('asked at most tries', (kv.get('aboutLife') as { at: string } | undefined)?.at, 'done', 'an about after its last try')
    same('each answer billed', Flow.totals(await Flow.rows(w.env, D.id)).spent, BigInt(g.sides.length) * limits.aboutSpent, g.sides.length + ' paid answers')
    same('each answer billed', kv.get('aboutOwed'), undefined, 'owed after paying')
  } finally {
    await Runner.stop(w.swarm)
    w.restore()
  }
  return { steps: steps(), violations }
}

async function triage_adopt(seed: string): Promise<Outcome> {
  const random = rng('triage_adopt', seed)
  const { holds, same, steps, violations } = recorder()
  const D = await load<typeof M1>('test/dispatch.ts')
  const Nodes = await load<typeof NodesModule>('src/worker/Nodes.ts')
  const Runner = await load<typeof RunnerModule>('src/worker/Runner.ts')
  const Triage = await load<typeof TriageModule>('src/worker/Triage.ts')
  applied()
  const g = D.gateway()
  const w = await D.planted(g.route)
  try {
    await w.env.DB.prepare("insert into ideas (id, swarm, parent, author, text, created_at) values ('i1', ?, 'root', ?, 'Try the other way', ?)")
      .bind(D.id, D.ana, Date.now())
      .run()
    const claimed = await Nodes.nid('root', 'Claimed before a crash')
    const crashed = random.chance(0.5)
    if (crashed) await w.env.DB.prepare("update ideas set node = ? where id = 'i1'").bind(claimed).run()
    const adopt = (title: string) =>
      Triage.apply(w.swarm, [{ idea: 'i1', kind: 'adopt', spec: '', statement: null, title }], 'agent:n:triage', 'k:' + title, Runner.halt)
    const first = await adopt('First title')
    same(
      'a claimed idea is posted',
      first.map((one) => one.ok),
      [true],
      'the first adopt',
    )
    const node = crashed ? claimed : await Nodes.nid('root', 'First title')
    holds('a claimed idea is posted', (await Nodes.state(w.swarm)).nodes.has(node), 'node ' + node + ' after adopting')
    const again = await adopt('Second title')
    same(
      'an idea is adopted once',
      again.map((one) => one.ok),
      [false],
      'adopting it again',
    )
    holds('an idea is adopted once', !(await Nodes.state(w.swarm)).nodes.has(await Nodes.nid('root', 'Second title')), 'a second node for one idea')
  } finally {
    await Runner.stop(w.swarm)
    w.restore()
  }
  return { steps: steps(), violations }
}

async function triage_share(seed: string): Promise<Outcome> {
  const random = rng('triage_share', seed)
  const { holds, steps, violations } = recorder()
  const D = await load<typeof M1>('test/dispatch.ts')
  const Nodes = await load<typeof NodesModule>('src/worker/Nodes.ts')
  const Runner = await load<typeof RunnerModule>('src/worker/Runner.ts')
  const Triage = await load<typeof TriageModule>('src/worker/Triage.ts')
  applied()
  const g = D.gateway()
  const w = await D.planted(g.route, limits.share)
  await Nodes.post(w.swarm, { by: D.bo, form: 'lemma', needs: [], parent: 'root', statement: 'True', title: 'A rider idea', words: '' })
  const kv = w.swarm.kv as unknown as Kv
  const shares = async () =>
    Number(
      (
        await w.env.DB.prepare('select count(*) as n from flows where swarm = ? and id like ?')
          .bind(D.id, D.id + ':triage-share:%:in')
          .first<{ n: number }>()
      )?.n ?? 0,
    )
  try {
    await w.swarm.treePledge(D.id, { amount: limits.pledge, contributor: D.ana, hash, nid: null })
    await D.until(() => g.subs.length === 1)
    const run = g.subs[0]
    holds('one share grant per triage window', (await shares()) === 1, (await shares()) + ' share grants before the restart')
    run!.spent_usd = run!.budget_usd ?? 0
    run!.status = { output: { actions: [] }, state: 'completed' }
    Runner.wake(w.swarm)
    await D.until(async () => {
      const done = await w.swarm.board.task('r:triage:1')
      return !!done?.outcome
    })
    const restarts = random.int(1, 3)
    for (let at = 0; at < restarts; at++) {
      kv.delete('triagedAt')
      kv.delete('triageRoot')
      await Triage.schedule(w.swarm)
    }
    holds('one share grant per triage window', (await shares()) === 1, (await shares()) + ' share grants after ' + restarts + ' restarts')
  } finally {
    await Runner.stop(w.swarm)
    w.restore()
  }
  return { steps: steps(), violations }
}

async function trace_details(seed: string): Promise<Outcome> {
  const random = rng('trace_details', seed)
  const { holds, same, steps, violations } = recorder()
  const Trace = await load<typeof TraceModule>('src/shared/Trace.ts')
  applied()
  const events = Array.from({ length: random.int(4, 40) }, (_, index) => ({
    at: index,
    detail: JSON.stringify({ code: 'example', exitCode: 1, stderr: 'failure ' + index, stdout: 'stdout ' + index }),
    event: index,
    kind: 'output' as const,
    seq: index + 1,
    text: 'fetch output',
    who: index % 3 === 0 ? null : 'referee',
  }))
  const rows = Trace.rows(events)
  same('folded traces keep every event', rows.length, 2, 'one group per speaker')
  for (const row of rows) {
    const group = events.filter((entry) => entry.who === row.who)
    same('folded traces keep every event', row.entries, group, 'expanding a group')
    same('folded traces keep every event', row.count, group.length, 'group count')
  }
  const output = Trace.shown(events[0]!)
  holds('trace detail preserves output', output.includes('failure 0') && output.includes('stdout 0') && output.includes('exitCode'), 'lost result fields')
  const detail = JSON.stringify(Array.from({ length: Limits.SharedTrace.detailChars / 4 }, () => 1))
  holds('trace detail preserves output', Trace.shown({ detail, text: 'output' }).endsWith(']'), 'pretty printing clipped the end of a result')
  return { steps: steps(), violations }
}

export const scenarios: Record<string, (seed: string) => Promise<Outcome>> = { about_paid, trace_details, triage_adopt, triage_share }

export const canaries: { flip: () => () => void; invariant: string; name: string; scenario: string; seeds: string[] }[] = [
  {
    flip: mutant('trace.folded-details', 'src/shared/Trace.ts', 'same.entries.push(entry)', 'same.entries.splice(0, same.entries.length, entry)'),
    invariant: 'folded traces keep every event',
    name: 'trace.folded-details',
    scenario: 'trace_details',
    seeds: ['1'],
  },
  {
    flip: mutant('trace.output', 'src/shared/Trace.ts', 'keys.length === 1 && typeof code', 'typeof code'),
    invariant: 'trace detail preserves output',
    name: 'trace.output',
    scenario: 'trace_details',
    seeds: ['1'],
  },
  {
    flip: mutant('about.keyed', 'src/worker/machines/About.ts', "return 'about:' + tries", "return 'about'"),
    invariant: 'each answer billed',
    name: 'about.keyed',
    scenario: 'about_paid',
    seeds: ['1', '2'],
  },
  {
    flip: mutant('about.tries', 'src/worker/machines/About.ts', 'return tries >= limits.tries', 'return false'),
    invariant: 'asked at most tries',
    name: 'about.tries',
    scenario: 'about_paid',
    seeds: ['1', '2'],
  },
  {
    flip: mutant('triage.claim', 'src/worker/Triage.ts', '(idea.node && found.nodes.has(idea.node))', 'idea.node'),
    invariant: 'a claimed idea is posted',
    name: 'triage.claim',
    scenario: 'triage_adopt',
    seeds: ['1', '2', '3', '4'],
  },
  {
    flip: mutant('triage.share', 'src/worker/Triage.ts', "id: 'triage-share:' + since", "id: 'triage-share:' + now + ':' + Math.random()"),
    invariant: 'one share grant per triage window',
    name: 'triage.share',
    scenario: 'triage_share',
    seeds: ['1', '2'],
  },
]
