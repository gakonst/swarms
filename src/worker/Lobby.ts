import { DurableObject } from 'cloudflare:workers'
import type { Address } from 'viem'
import * as Answer from '../shared/Answer.ts'
import type { Hall, Heard, Lobby as Message, Said, Summary } from '../shared/Api.ts'
import { redact } from '../shared/Trail.ts'
import { postsPerMinute } from './Chat.ts'
import { minuteMs } from './Clock.ts'
import * as Problem from './Problem.ts'
import * as Limits from '../shared/Limits.ts'

const socketsMost = Limits.Lobby.socketsMost

const quietMs = Limits.Lobby.quietMs

const room =
  'CREATE TABLE IF NOT EXISTS hall (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, author TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL)'

type Row = { at: number; author: string; id: number; name: string; text: string }

function said(row: Row): Said {
  return { artifact: null, at: Number(row.at), author: row.author as Address, id: Number(row.id), mentions: [], steer: null, text: String(row.text) }
}

function listed(summary: Summary): Summary {
  return summary.answer ? { ...summary, answer: { ...summary.answer, text: Answer.lead(summary.answer.text) } } : summary
}

function gist(summary: Summary) {
  return JSON.stringify([
    summary.status,
    summary.why,
    summary.title,
    summary.goal,
    summary.problem,
    summary.steering,
    summary.answer?.at ?? null,
    summary.answer?.done ?? null,
    summary.cover?.url ?? null,
    summary.nickname,
    summary.picture ?? null,
  ])
}

export class Lobby extends DurableObject<Cloudflare.Env> {
  sent = new Map<string, { at: number; gist: string; json: string }>()
  alarmAt: number | null | undefined = undefined

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    ctx.storage.sql.exec(room)
  }

  override async fetch(request: Request) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('Open the lobby as a WebSocket.', { status: Limits.Http.upgrade })
    if (this.ctx.getWebSockets().length >= socketsMost)
      return new Response('The lobby is full right now; read the list over HTTP.', { status: Limits.Http.unavailable })
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
    this.ctx.acceptWebSocket(server)
    server.send(JSON.stringify({ type: 'welcome' } satisfies Message))
    return new Response(null, { status: Limits.Http.switching, webSocket: client })
  }

  async changed(summary: Summary) {
    if (Number(summary.balance) <= 0 || !this.ctx.getWebSockets().length) return
    const swarm = listed(summary)
    const json = JSON.stringify(swarm)
    const last = this.sent.get(swarm.id)
    if (last?.json === json) return
    const now = Date.now()
    if (last && last.gist === gist(swarm) && now - last.at < quietMs) {
      this.ctx.storage.kv.put(`held:${swarm.id}`, swarm)
      const at = last.at + quietMs
      if (this.alarmAt === undefined) this.alarmAt = await this.ctx.storage.getAlarm()
      if (this.alarmAt !== null && this.alarmAt <= at) return
      this.alarmAt = at
      await this.ctx.storage.setAlarm(at)
      return
    }
    this.send(swarm, json, now)
  }

  send(swarm: Summary, json: string, now: number) {
    this.ctx.storage.kv.delete(`held:${swarm.id}`)
    this.sent.set(swarm.id, { at: now, gist: gist(swarm), json })
    const data = JSON.stringify({ swarm, type: 'swarm' } satisfies Message)
    for (const socket of this.ctx.getWebSockets())
      try {
        socket.send(data)
      } catch {}
  }

  hall(query: { after: number; before?: number | undefined; limit: number }): Hall {
    const sql = this.ctx.storage.sql
    const columns = 'SELECT id, at, author, name, text FROM hall'
    const rows =
      query.before !== undefined
        ? sql.exec<Row>(`${columns} WHERE id < ? ORDER BY id DESC LIMIT ?`, query.before, query.limit).toArray().reverse()
        : query.after > 0
          ? sql.exec<Row>(`${columns} WHERE id > ? ORDER BY id LIMIT ?`, query.after, query.limit).toArray()
          : sql.exec<Row>(`${columns} ORDER BY id DESC LIMIT ?`, query.limit).toArray().reverse()
    const names: Record<string, string> = {}
    for (const row of rows) names[row.author] = row.name
    const messages = rows.map(said)
    return { messages, names, next: messages.at(-1)?.id ?? query.after }
  }

  ideate(who: string): boolean {
    const now = Date.now()
    const key = `ideas:${who}`
    const mine = (this.ctx.storage.kv.get<number[]>(key) ?? []).filter((at) => at > now - Limits.Ideas.hourMs)
    const all = (this.ctx.storage.kv.get<number[]>('ideas:*') ?? []).filter((at) => at > now - Limits.Ideas.hourMs)
    if (mine.length >= Limits.Ideas.perHour || all.length >= Limits.Ideas.perSiteHour) return false
    this.ctx.storage.kv.put(key, [...mine, now])
    this.ctx.storage.kv.put('ideas:*', [...all, now])
    return true
  }

  shout(input: { author: Address; name: string; text: string }): Said | null {
    const now = Date.now()
    const key = `said:${input.author}`
    const recent = (this.ctx.storage.kv.get<number[]>(key) ?? []).filter((at) => at > now - minuteMs)
    if (recent.length >= postsPerMinute) return null
    this.ctx.storage.kv.put(key, [...recent, now])
    const text = redact(input.text)
    const row = this.ctx.storage.sql
      .exec<{ id: number }>('INSERT INTO hall (at, author, name, text) VALUES (?, ?, ?, ?) RETURNING id', now, input.author, input.name, text)
      .one()
    const message = said({ at: now, author: input.author, id: row.id, name: input.name, text })
    const data = JSON.stringify({ message, name: input.name, type: 'said' } satisfies Heard)
    for (const socket of this.ctx.getWebSockets())
      try {
        socket.send(data)
      } catch {}
    return message
  }

  override async alarm() {
    const now = Date.now()
    const listening = this.ctx.getWebSockets().length > 0
    let next: number | undefined
    for (const [key, swarm] of [...this.ctx.storage.kv.list<Summary>({ prefix: 'held:' })]) {
      const due = (this.sent.get(swarm.id)?.at ?? 0) + quietMs
      if (!listening) this.ctx.storage.kv.delete(key)
      else if (due <= now) this.send(swarm, JSON.stringify(swarm), now)
      else next = Math.min(next ?? due, due)
    }
    this.alarmAt = next ?? null
    if (next !== undefined) await this.ctx.storage.setAlarm(next)
  }

  override async webSocketClose(socket: WebSocket, code: number) {
    try {
      socket.close(code === Limits.Lobby.noStatusClose || code === Limits.Lobby.abnormalClose ? 1000 : code, 'Closed')
    } catch {}
  }
}

export function enter(env: Cloudflare.Env, request: Request) {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
    return Problem.json({ code: 'invalid_request', detail: 'Open this route as a WebSocket.', status: Limits.Http.invalid })
  return env.LOBBY.getByName('lobby').fetch(request)
}

export function tell(env: Cloudflare.Env, summary: Summary) {
  return env.LOBBY.getByName('lobby')
    .changed(summary)
    .catch(() => undefined)
}

export function hall(env: Cloudflare.Env) {
  return env.LOBBY.getByName('general')
}

export function listen(env: Cloudflare.Env, request: Request) {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
    return Problem.json({ code: 'invalid_request', detail: 'Open this route as a WebSocket.', status: Limits.Http.invalid })
  return hall(env).fetch(request)
}
