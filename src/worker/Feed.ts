import type { Entry, Kind, Update } from '../shared/Api.ts'
import * as Answer from '../shared/Answer.ts'
import * as Memo from '../shared/Memo.ts'
import * as Search from './Search.ts'
import type { Swarm } from './Swarm.ts'
import * as Limits from '../shared/Limits.ts'

export const pushedTurns =
  "WHERE n IN (SELECT n FROM turns WHERE commits != '[]' UNION ALL SELECT n FROM (SELECT n FROM turns WHERE status = 'completed' AND message IS NOT NULL ORDER BY n DESC LIMIT 3))"

export const newerTurns = "WHERE n IN (SELECT n FROM turns WHERE status = 'completed' AND message IS NOT NULL AND ended_at > ? ORDER BY n DESC LIMIT 5)"

export const lastTurns = "WHERE n IN (SELECT n FROM turns WHERE status = 'completed' AND message IS NOT NULL AND ended_at IS NOT NULL ORDER BY n DESC LIMIT ?)"

export const searched = Limits.Feed.searched

export const machined =
  "(kind = 'machine' OR (kind IN ('output', 'error') AND substr(text, 1, 14) = 'compute_create') OR (kind = 'tool' AND text = 'Called browser_create'))"

export const searchable = "text || ' ' || substr(coalesce(detail, ''), 1, 4000)"

const indexChunk = Limits.Feed.indexChunk

export const indexMs = Limits.Feed.indexMs

export function entry(row: Record<string, SqlStorageValue>): Entry {
  return {
    at: Number(row['at']),
    detail: row['detail'] === null ? null : String(row['detail']),
    event: row['event'] === null || row['event'] === undefined ? null : Number(row['event']),
    kind: String(row['kind']) as Kind,
    seq: Number(row['seq']),
    text: String(row['text']),
    who: row['who'] === null || row['who'] === undefined ? null : String(row['who']),
  }
}

export function updates(turns: readonly Search.Turn[]): Update[] {
  return turns.flatMap((turn) => {
    if (turn.status !== 'completed' || !turn.message || turn.endedAt === null) return []
    const answer = Answer.parse(turn.message, turn.endedAt)
    return answer.text ? [{ at: turn.endedAt, base: turn.base, commits: turn.commits, done: answer.done, spent: turn.spent, text: answer.text }] : []
  })
}

const whitespace = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'

const statusToken = `WITH RECURSIVE markers(pos) AS (
  SELECT instr(lower(body), 'status:')
  UNION ALL
  SELECT pos + instr(lower(substr(body, pos + 1)), 'status:')
  FROM markers WHERE pos > 0 AND instr(lower(substr(body, pos + 1)), 'status:') > 0
)
SELECT substr(ltrim(substr(body, pos + length('status:')), ?), 1, length('continue') + 1)
FROM markers
WHERE pos > 0 AND instr(substr(body, pos), char(10)) = 0
AND substr(char(10) || rtrim(substr(body, 1, pos - 1), ?), -1) = char(10)
LIMIT 1`

export function metadata(self: Swarm, pushed: boolean): Update[] {
  const where = pushed ? pushedTurns + ' AND' : 'WHERE n > 0 AND'
  return self.ctx.storage.sql
    .exec<{ base: string | null; commits: string; ended_at: number; spent: string; token: string | null; multiline: number }>(
      `WITH reports AS (
         SELECT ended_at, base, commits, spent, n, trim(message, ?) AS body
         FROM turns ${where} status = 'completed' AND ended_at IS NOT NULL AND message IS NOT NULL
       )
       SELECT ended_at, base, commits, spent, instr(body, char(10)) > 0 AS multiline,
         CASE WHEN body LIKE '%STATUS:%' THEN (${statusToken}) END AS token
       FROM reports WHERE body != '' ORDER BY n`,
      whitespace,
      whitespace,
      '*_>' + whitespace.replace('\n', ''),
    )
    .toArray()
    .flatMap((row) => {
      const answer = row.token === null ? undefined : Answer.parse('STATUS:' + row.token, row.ended_at)
      if (!row.multiline && answer && !answer.text) return []
      return [
        {
          at: row.ended_at,
          base: row.base,
          commits: JSON.parse(row.commits) as string[],
          done: answer?.done ?? false,
          spent: Memo.decimal(BigInt(row.spent)),
          text: '',
        },
      ]
    })
}

export function rows(self: Swarm, where: string, ...bindings: SqlStorageValue[]): Search.Turn[] {
  return self.ctx.storage.sql
    .exec<Record<string, SqlStorageValue>>(`SELECT n, started_at, ended_at, status, message, spent, commits, base FROM turns ${where} ORDER BY n`, ...bindings)
    .toArray()
    .map((row) => ({
      base: row['base'] === null ? null : String(row['base']),
      commits: JSON.parse(String(row['commits'] ?? '[]')) as string[],
      endedAt: row['ended_at'] === null ? null : Number(row['ended_at']),
      message: row['message'] === null ? null : String(row['message']),
      n: Number(row['n']),
      spent: Memo.decimal(BigInt(String(row['spent']))),
      startedAt: Number(row['started_at']),
      status: String(row['status']),
    }))
}

export function indexed(self: Swarm) {
  const below = self.kv.get<number>('unindexed')
  if (below === undefined) return false
  const sql = self.ctx.storage.sql
  const edge = sql
    .exec<{ low: number | null; n: number }>(
      'SELECT MIN(seq) AS low, COUNT(*) AS n FROM (SELECT seq FROM feed WHERE seq <= ? ORDER BY seq DESC LIMIT ?)',
      below,
      indexChunk,
    )
    .one()
  if (edge.low !== null) sql.exec(`INSERT INTO feed_search (rowid, body) SELECT seq, ${searchable} FROM feed WHERE seq BETWEEN ? AND ?`, edge.low, below)
  if (edge.low === null || edge.n < indexChunk) {
    self.kv.delete('unindexed')
    return false
  }
  self.kv.put('unindexed', edge.low - 1)
  return true
}

export async function reindex(self: Swarm) {
  if (self.kv.get<number>('unindexed') === undefined || self.run().state !== 'paused') return
  const alarm = await self.ctx.storage.getAlarm()
  if (alarm === null || alarm > Date.now() + indexMs) await self.ctx.storage.setAlarm(Date.now())
}

function below(self: Swarm, at: SqlStorageValue, inclusive: boolean) {
  return Number(self.ctx.storage.sql.exec<{ seq: number }>(`SELECT COALESCE(MAX(seq), 0) AS seq FROM feed WHERE at ${inclusive ? '<=' : '<'} ?`, at).one().seq)
}

export function itemSpan(self: Swarm, id: number): { from: number; to: number | null } | null {
  const row = self.ctx.storage.sql.exec<Record<string, SqlStorageValue>>('SELECT at, ended_at FROM board_items WHERE id = ?', id).toArray()[0]
  if (!row) return null
  const ended = row['ended_at']
  return { from: below(self, row['at'] ?? 0, false), to: ended === null || ended === undefined ? null : below(self, ended, true) }
}

export function span(self: Swarm, n: number): { from: number; to: number | null } | null {
  const sql = self.ctx.storage.sql
  const row = sql.exec<Record<string, SqlStorageValue>>('SELECT started_at, ended_at, feed_from, feed_to FROM turns WHERE n = ?', n).toArray()[0]
  if (!row) return null
  const from = row['feed_from'] === null ? below(self, row['started_at'] ?? 0, false) : Number(row['feed_from'])
  const next = sql.exec<Record<string, SqlStorageValue>>('SELECT started_at, feed_from FROM turns WHERE n > ? ORDER BY n LIMIT 1', n).toArray()[0]
  const ended =
    row['feed_to'] !== null ? Number(row['feed_to']) : row['ended_at'] !== null && row['ended_at'] !== undefined ? below(self, row['ended_at'], true) : null
  const cut = next ? (next['feed_from'] === null ? below(self, next['started_at'] ?? 0, false) : Number(next['feed_from'])) : null
  const to = ended === null ? cut : cut === null ? ended : Math.min(ended, cut)
  return { from, to }
}
