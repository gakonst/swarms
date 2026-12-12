import * as Answer from '../shared/Answer.ts'
import * as SharedDrive from '../shared/Drive.ts'
import * as Limits from '../shared/Limits.ts'
import * as Setup from '../shared/Setup.ts'
import { redact } from '../shared/Trail.ts'
import * as Chat from './Chat.ts'
import * as Drive from './Drive.ts'
import * as Pool from './Pool.ts'
import * as Runtime from './Runtime.ts'
import * as Store from './Store.ts'
import * as Machine from './machines/Drive.ts'
import type { Swarm } from './Swarm.ts'

export const guards = {
  capFailedRetries: true,
  failClosedCredit: true,
  rateLimitProposals: true,
  releaseMissingWorker: true,
  respectHold: true,
  spawnParallelThreads: true,
  stopOnArchive: true,
}

function isHeld(env: Cloudflare.Env, swarm: string): boolean {
  const list = (env as unknown as { SWARMS_HELD?: string }).SWARMS_HELD ?? ''
  return list
    .split(',')
    .map((id) => id.trim())
    .includes(swarm)
}

export async function stopAll(self: Swarm, swarm: string): Promise<number> {
  if (!guards.stopOnArchive) return 0
  const active = running(self)
  if (!active.length) return 0
  await Promise.allSettled(active.map((worker) => Runtime.cancel(self.env, swarm, worker.agent, worker.turn)))
  self.ctx.storage.sql.exec('DELETE FROM board_workers')
  return active.length
}

export const schema = [
  "CREATE TABLE IF NOT EXISTS board_workers (item INTEGER PRIMARY KEY, agent TEXT NOT NULL, turn TEXT NOT NULL, started_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'running')",
]

type WorkerRow = {
  agent: string
  item: number
  started_at: number
  status: string
  turn: string
}

type OpenRow = {
  id: number
  source: string
  title: string
}

export function running(self: Swarm): WorkerRow[] {
  return self.ctx.storage.sql
    .exec<WorkerRow>("SELECT item, agent, turn, started_at, status FROM board_workers WHERE status = 'running' ORDER BY started_at ASC")
    .toArray()
}

export function runningCount(self: Swarm): number {
  return self.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM board_workers WHERE status = 'running'").one().n
}

function workerPrompt(row: Store.Row, item: OpenRow): string {
  return [
    'Swarm goal: ' + row.goal,
    'Dedicated parallel thread for Board item #' + item.id + (item.source === 'human' ? ' (from a rider)' : '') + ': ' + item.title,
    'Execute this sub-task directly to advance the top-line goal end-to-end. If the item is a short nudge (such as "go on", "continue", "explore"), immediately do concrete high-impact work toward the top-line goal instead of asking questions.',
    'Use parallel spawn_agent calls when useful. End with "Done: #' +
      item.id +
      '" (or "Dead end: #' +
      item.id +
      ' why") and an optional "Next items:" bullet list ("- ...") for concrete parallel follow-up threads.',
  ].join('\n\n')
}

async function hasHostedCompute(self: Swarm, row: Store.Row, harness: Setup.Harness, now: number): Promise<boolean> {
  const planRiders = await Pool.readyPlanRiders(self.kv, self.env, row, harness, now)
  if (planRiders.length > 0) return true
  if (!(Setup.metered as readonly string[]).includes(harness)) return false
  const recordedLeft = BigInt(row.balance) - BigInt(row.spent)
  const reserve = Store.reserveOf(row)
  if (recordedLeft < reserve) return false
  const wallet = await Runtime.credit(self.env, row.id).catch(() => undefined)
  if (!wallet || !wallet.ok) return guards.failClosedCredit ? BigInt(row.pool_left) + BigInt(row.sponsor_left) >= reserve : true
  const leftMicro = BigInt(Math.max(0, Math.round(Number(wallet.value.left) * Limits.Boundless.microScale)))
  return leftMicro >= reserve
}

async function startOne(self: Swarm, row: Store.Row, setup: Setup.Setup | null, item: OpenRow, now: number): Promise<boolean> {
  const claimed = self.ctx.storage.sql
    .exec<{ id: number }>("UPDATE board_items SET state = 'flying', turn = NULL WHERE id = ? AND state = 'open' RETURNING id", item.id)
    .toArray()
  if (!claimed.length) return false
  const created = await Runtime.agent(self.env, row.id, {
    instructions: 'Dedicated parallel worker thread for swarm ' + row.id + ' item #' + item.id + '.',
    name: 'item-' + item.id,
    setup,
  })
  if (!created.ok || created.value.id === self.agent()?.id) {
    self.ctx.storage.sql.exec("UPDATE board_items SET state = 'open', turn = NULL WHERE id = ? AND state = 'flying' AND turn IS NULL", item.id)
    return false
  }
  const prompted = await Runtime.prompt(self.env, row.id, created.value.id, {
    ...(setup ? { model: setup.model, provider: setup.harness } : {}),
    id: 'wrk-' + item.id + '-' + now,
    prompt: workerPrompt(row, item),
    steer: false,
    subagents: true,
  })
  if (!prompted.ok) {
    self.ctx.storage.sql.exec("UPDATE board_items SET state = 'open', turn = NULL WHERE id = ? AND state = 'flying' AND turn IS NULL", item.id)
    return false
  }
  self.ctx.storage.sql.exec(
    "INSERT OR REPLACE INTO board_workers (item, agent, turn, started_at, status) VALUES (?, ?, ?, ?, 'running')",
    item.id,
    created.value.id,
    prompted.value.request_id,
    now,
  )
  return true
}

export async function dispatch(self: Swarm, row: Store.Row, now: number): Promise<number> {
  if (!guards.spawnParallelThreads || row.archived_at || (guards.respectHold && isHeld(self.env, row.id))) return 0
  if (!SharedDrive.hosts(Drive.crew(self))) return 0
  if (!Drive.ensure(self)) return 0
  const active = runningCount(self)
  const room = Limits.Drive.parallelWorkersMost - active
  if (room <= 0) return 0
  const open = self.ctx.storage.sql
    .exec<OpenRow>("SELECT id, title, source FROM board_items WHERE state = 'open' ORDER BY CASE source WHEN 'human' THEN 0 ELSE 1 END, id LIMIT ?", room)
    .toArray()
  if (!open.length) return 0
  const setup = Store.setup(row)
  const harness = setup?.harness ?? 'claude'
  if (!(await hasHostedCompute(self, row, harness, now))) return 0
  const results = await Promise.all(open.map((item) => startOne(self, row, setup, item, now).catch(() => false)))
  const started = results.filter(Boolean).length
  if (started > 0) {
    self.marked += 1
    self.changed('detail')
  }
  return started
}

function finishWorker(self: Swarm, worker: WorkerRow, output: string, succeeded: boolean, now: number) {
  const clean = redact(output).trim()
  const outcomes = Machine.outcomes(clean)
  const said = outcomes.get(worker.item)
  const dead = said !== undefined && !said.done
  const done = succeeded && !dead
  if (done) {
    self.ctx.storage.sql.exec(
      "UPDATE board_items SET state = 'done', why = ?, ended_at = ? WHERE id = ? AND state = 'flying'",
      clean.slice(0, Limits.Drive.titleChars) || null,
      now,
      worker.item,
    )
    Drive.peerProgress(self)
  } else if (dead) {
    self.ctx.storage.sql.exec(
      "UPDATE board_items SET state = 'dead', why = ?, attempts = attempts + 1, ended_at = ? WHERE id = ? AND state = 'flying'",
      said?.why || clean.slice(0, Limits.Drive.titleChars) || null,
      now,
      worker.item,
    )
  } else if (Machine.limited(clean) || /\bHTTP 402\b|billing_error|payment_required|No lent account or spendable swarm credit/i.test(clean)) {
    self.ctx.storage.sql.exec("UPDATE board_items SET state = 'open', turn = NULL WHERE id = ? AND state = 'flying' AND turn IS NULL", worker.item)
  } else {
    const existing = self.ctx.storage.sql.exec<{ attempts: number }>('SELECT attempts FROM board_items WHERE id = ?', worker.item).toArray()[0]
    const nextAttempts = Number(existing?.attempts ?? 0) + 1
    if (guards.capFailedRetries && nextAttempts >= Limits.Drive.attemptsMost) {
      self.ctx.storage.sql.exec(
        "UPDATE board_items SET state = 'dead', why = ?, attempts = ?, ended_at = ? WHERE id = ? AND state = 'flying' AND turn IS NULL",
        clean.slice(0, Limits.Drive.titleChars) || 'Worker failed repeatedly.',
        nextAttempts,
        now,
        worker.item,
      )
    } else {
      self.ctx.storage.sql.exec(
        "UPDATE board_items SET state = 'open', turn = NULL, attempts = ? WHERE id = ? AND state = 'flying' AND turn IS NULL",
        nextAttempts,
        worker.item,
      )
    }
  }
  if (clean) {
    const itemRow = self.ctx.storage.sql.exec<{ message: number | null }>('SELECT message FROM board_items WHERE id = ?', worker.item).toArray()[0]
    Chat.speak(self, null, clean, [], null, null, itemRow?.message ? { parent: itemRow.message } : {})
  }
  if (done) {
    const recent = self.ctx.storage.sql
      .exec<{ at: number }>("SELECT at FROM board_items WHERE source = 'lead' AND at > ?", now - Limits.Drive.hourMs)
      .toArray()
      .map((entry) => Number(entry.at))
    const budget = guards.rateLimitProposals ? Machine.room(recent, now) : Limits.Drive.batchMost
    const next = Machine.proposals(clean)
    let added = 0
    for (const title of next) {
      if (added >= budget) break
      const key = Machine.key(title)
      if (!key) continue
      const exists = self.ctx.storage.sql.exec("SELECT 1 FROM board_items WHERE key = ? AND state IN ('open', 'flying', 'held') LIMIT 1", key).toArray().length
      if (!exists) {
        const clipped = title.slice(0, Limits.Drive.titleChars)
        const message = Drive.post(self, 'Next: ' + clipped)
        self.ctx.storage.sql.exec(
          "INSERT INTO board_items (at, key, title, source, state, message) VALUES (?, ?, ?, 'lead', 'open', ?)",
          now,
          key,
          clipped,
          message,
        )
        added += 1
      }
    }
  }
}

export async function poll(self: Swarm, row: Store.Row, now: number): Promise<boolean> {
  const active = running(self)
  if (!active.length) return false
  const checks = await Promise.all(
    active.map(async (worker) => {
      const timedOut = now - worker.started_at >= Limits.Turns.leaseMs
      if (timedOut) {
        await Runtime.cancel(self.env, row.id, worker.agent, worker.turn).catch(() => undefined)
        return { output: '', status: 'failed', worker }
      }
      const res = await Runtime.turn(self.env, row.id, worker.agent, worker.turn).catch(() => ({
        ok: false as const,
        detail: 'poll failed',
        status: Limits.Http.upstream,
      }))
      if (!res.ok) return { output: '', status: res.status === Limits.Http.missing && guards.releaseMissingWorker ? 'failed' : 'running', worker }
      const err = typeof res.value.error === 'string' ? res.value.error : res.value.error?.message
      const output = res.value.ok?.message ?? err ?? ''
      return { output, status: res.value.status, worker }
    }),
  )
  let changed = false
  let lastExcerpt: string | null = null
  for (const entry of checks) {
    if (entry.status === 'running' || entry.status === 'queued' || entry.status === 'pending') continue
    const { item, agent, turn } = entry.worker
    const claimed = self.ctx.storage.sql
      .exec("DELETE FROM board_workers WHERE item = ? AND agent = ? AND turn = ? AND status = 'running' RETURNING item", item, agent, turn)
      .toArray()
    if (!claimed.length) continue
    finishWorker(self, entry.worker, entry.output, entry.status === 'completed', now)
    changed = true
    if (entry.status === 'completed' && entry.output) {
      const ex = Answer.excerpt(redact(entry.output))
      if (ex) lastExcerpt = ex
    }
  }
  if (changed) {
    self.marked += 1
    self.changed('detail')
    if (lastExcerpt) await self.project(row, { answer: JSON.stringify({ at: now, done: false, text: lastExcerpt }) })
    await dispatch(self, row, now)
  }
  return changed
}
