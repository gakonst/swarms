import { z } from 'zod'
import * as Site from '../shared/Site.ts'
import type * as Tree from '../shared/Tree.ts'
import * as Pieces from '../shared/Pieces.ts'
import * as Filled from './Filled.ts'
import * as Share from './Share.ts'
import * as Words from './Words.ts'
import * as Limits from '../shared/Limits.ts'

type Hooked = Cloudflare.Env & { TELEGRAM_WEBHOOK_SECRET?: string }

type Posting = Cloudflare.Env & { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_CHANNEL?: string }

const views = ['join', 'start']

const update = z.object({
  message: z
    .object({
      chat: z.object({ id: z.number(), type: z.string() }),
      text: z.string().optional(),
    })
    .optional(),
})

export function opened(given: string) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(given) || views.includes(given)) return undefined
  const leaf = /^(.+?)__([a-z0-9]{1,16})$/.exec(given)
  return leaf ? { node: leaf[2], swarm: leaf[1] ?? '' } : { node: undefined, swarm: given }
}

export function started(url: URL) {
  return opened(url.searchParams.get('tgWebAppStartParam') ?? '')?.swarm
}

export function node(url: URL) {
  return opened(url.searchParams.get('tgWebAppStartParam') ?? '')?.node
}

export function answer(body: unknown, origin: string) {
  const parsed = update.safeParse(body)
  const message = parsed.success ? parsed.data.message : undefined
  if (!message || message.chat.type !== 'private') return undefined
  const [, given = ''] = (message.text ?? '').trim().split(/\s+/)
  const asked = opened(given)
  const path = asked?.node
    ? `/tg/s/${encodeURIComponent(asked.swarm)}/n/${asked.node}`
    : asked
      ? `/tg/s/${encodeURIComponent(asked.swarm)}`
      : views.includes(given)
        ? `/tg?view=${given}`
        : '/tg'
  return {
    chat_id: message.chat.id,
    method: 'sendMessage',
    reply_markup: {
      inline_keyboard: [[{ text: asked?.node ? 'Open this node' : asked ? 'Open this swarm' : 'Open Swarms', web_app: { url: `${origin}${path}` } }]],
    },
    text: asked?.node
      ? 'See where this node stands, what it spent and, once Lean checks it, its proof. Lend your AI or chip in $1+.'
      : asked
        ? 'Watch this swarm work live, and lend it your idle AI or $1+.'
        : 'Swarms is SETI@home for unused AI tokens: lend your AI plan, your agent or $1+, and swarms of AI agents take on hard problems together, in public.',
  }
}

export type Message = { disable_web_page_preview: boolean; reply_markup?: { inline_keyboard: { text: string; url: string }[][] }; text: string }

export function notice(origin: string, bot: string | undefined, swarm: string, title: string, delta: Tree.Delta): Message[] | undefined {
  const found = Share.announce(origin, swarm, title, delta)
  if (!found) return undefined
  const open = bot ? `https://t.me/${bot}?startapp=${encodeURIComponent(swarm)}__${delta.node.id}` : found.url
  const pieces = Pieces.split(`${found.whole}\n${found.url}`, Limits.Telegram.sendMessageChars)
  const last = pieces.length - 1
  return pieces.map((text, at) =>
    at === last
      ? {
          disable_web_page_preview: false,
          reply_markup: { inline_keyboard: [[{ text: delta.node.status === 'proven' ? 'See the proof' : 'See the dead end', url: open }]] },
          text,
        }
      : { disable_web_page_preview: true, text },
  )
}

async function sendInOrder(token: string, channel: string, messages: readonly Message[]): Promise<boolean> {
  const [first, ...rest] = messages
  if (!first) return true
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    body: JSON.stringify({ chat_id: channel, ...first }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  }).catch(() => undefined)
  return (response?.ok ?? false) && sendInOrder(token, channel, rest)
}

export async function announce(env: Posting, swarm: string, title: string, delta: Tree.Delta) {
  const token = await Filled.secret(env, 'TELEGRAM_BOT_TOKEN')
  const channel = env.TELEGRAM_CHANNEL
  if (!token || !channel) return false
  const messages = notice(Site.home(env), env.TELEGRAM_BOT, swarm, title, delta)
  if (!messages) return false
  return sendInOrder(token, channel, messages)
}

export async function hook(env: Hooked, request: Request) {
  const secret = await Filled.secret(env, 'TELEGRAM_WEBHOOK_SECRET')
  if (!secret || !Words.same(request.headers.get('x-telegram-bot-api-secret-token') ?? '', secret))
    return new Response('Forbidden', { status: Limits.Http.forbidden })
  const reply = answer(await request.json().catch(() => null), Site.home(env))
  return reply ? Response.json(reply) : new Response(null, { status: Limits.Http.ok })
}
