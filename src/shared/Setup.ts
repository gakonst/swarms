import type { Plan } from './Api.ts'
import * as Limits from './Limits.ts'
export const harnesses = ['claude', 'codex', 'antigravity'] as const

export type Harness = (typeof harnesses)[number]

export const metered = ['claude', 'codex'] as const satisfies readonly Harness[]

export type Metered = (typeof metered)[number]

export const templates = ['cheap', 'frontier-mix', 'fable', 'frontier-anthropic', 'frontier-openai', 'free', 'antigravity', 'custom'] as const

export type Chosen = (typeof templates)[number]

export const kinds = [...templates, 'board'] as const

export type Template = (typeof kinds)[number]

export type Offer = { harnesses: Harness[]; models: string[] }

export type Price = { cached: number; id: string; input: number; output: number }

export type Costs = { most: string; step: string; steps: Record<string, string> }

export type Setup = { harness: Harness; model: string; subagents: Offer | null; template: Template } & Costs

export type Choice = { harness?: Harness | undefined; model?: string | undefined; subagents?: Offer | null | undefined; template: Chosen }

export const fable = 'boundless/anthropic/claude-fable-5.2'

export const opus = 'boundless/anthropic/claude-opus-5.5'

export const sonnet = 'boundless/anthropic/claude-sonnet-5.5'

export const haiku = 'boundless/anthropic/claude-haiku-5.5'

export const sol = 'boundless/openai/gpt-6.2-sol'

export const astra = 'boundless/openai/gpt-6.2-astra'

export const flash = 'boundless/deepseek/deepseek-v4.1-flash-1017'

export const glmFlash = 'boundless/z-ai/glm-5.3-flash'

export const glm = glmFlash

export const kimi = 'boundless/moonshotai/kimi-k3.1-pro'

export const gemini = 'gemini-4-neon'

const plansOf: Record<Harness, Plan> = { antigravity: 'antigravity', claude: 'claude', codex: 'codex' }

export function planOf(harness: Harness): Plan {
  return plansOf[harness]
}

export function credited(harness: Harness) {
  return (metered as readonly Harness[]).includes(harness)
}

export function planned(setup: Pick<Setup, 'harness'> | null | undefined) {
  return !!setup && !credited(setup.harness)
}

export function geminiModel(model: string) {
  return /^gemini-[a-z0-9.-]+$/.test(model)
}

const moves: Record<string, string> = {
  '@cf/deepseek-ai/deepseek-v4.1-flash-1017': flash,
  '@cf/moonshotai/kimi-k2.7-code': kimi,
  '@cf/zai-org/glm-5.3': glmFlash,
  '@cf/zai-org/glm-5.3-flash': glmFlash,
  'vercel/anthropic/claude-fable-5.1': fable,
  'vercel/anthropic/claude-fable-5.2': fable,
  'vercel/anthropic/claude-haiku-5.5': haiku,
  'vercel/anthropic/claude-opus-5.5': opus,
  'vercel/anthropic/claude-sonnet-5.5': sonnet,
  'vercel/deepseek/deepseek-v4.1-flash-1017': flash,
  'vercel/moonshotai/kimi-k3': kimi,
  'vercel/moonshotai/kimi-k3.1-pro': kimi,
  'vercel/openai/gpt-6-astra': astra,
  'vercel/openai/gpt-6-luna': 'boundless/openai/gpt-6-luna',
  'vercel/openai/gpt-6.1-sol': sol,
  'vercel/openai/gpt-6.1-terra': 'boundless/openai/gpt-6.1-terra',
  'vercel/openai/gpt-6.2-astra': astra,
  'vercel/openai/gpt-6.2-sol': sol,
}

export function boundless(model: string) {
  return model.startsWith('boundless/')
}

export function direct(model: string) {
  return !boundless(model) && !geminiModel(model)
}

export function moved(setup: Omit<Setup, keyof Costs>, metered: { has(model: string): boolean }): Omit<Setup, keyof Costs> | undefined {
  const stranded = (model: string) => direct(model) && !metered.has(model)
  const models = [setup.model, ...(setup.subagents?.models ?? [])]
  if (!models.some(stranded)) return undefined
  const to = (model: string) => (stranded(model) ? (moves[model] ?? opus) : model)
  return {
    harness: setup.harness,
    model: to(setup.model),
    subagents: setup.subagents && { harnesses: setup.subagents.harnesses, models: [...new Set(setup.subagents.models.map(to))] },
    template: setup.template,
  }
}

export const fallback = 'frontier-anthropic' satisfies Template

export const presets: Record<Exclude<Chosen, 'custom'>, { harness: Harness; hint: string; label: string; model: string; subagents: Offer | null }> = {
  cheap: {
    harness: 'codex',
    hint: 'Codex on DeepSeek V4.1 Flash leads. Subagents use DeepSeek V4.1 Flash or GLM-5.3 Flash, the cheapest models the gateway offers, on Codex or Claude Code.',
    label: 'Cheapest',
    model: flash,
    subagents: { harnesses: ['codex', 'claude'], models: [flash, glmFlash] },
  },
  'frontier-mix': {
    harness: 'claude',
    hint: 'Claude Code on Opus 5.5 leads. Subagents use Opus 5.5, Kimi K3.1 Pro or GLM-5.3, on Claude Code or Codex.',
    label: 'Frontier Mix',
    model: opus,
    subagents: { harnesses: ['claude', 'codex'], models: [opus, kimi, glm] },
  },
  fable: {
    harness: 'claude',
    hint: 'Claude Code on Fable 5.2 leads. Subagents use Fable 5.2, Opus 5.5, Kimi K3.1 Pro or GLM-5.3, on Claude Code or Codex.',
    label: 'Fable 5.2',
    model: fable,
    subagents: { harnesses: ['claude', 'codex'], models: [fable, opus, kimi, glm] },
  },
  'frontier-anthropic': {
    harness: 'claude',
    hint: 'Claude Code on Fable 5.2, for the lead and every subagent.',
    label: 'Anthropic',
    model: fable,
    subagents: { harnesses: ['claude'], models: [fable] },
  },
  'frontier-openai': {
    harness: 'codex',
    hint: 'Codex on GPT-6.1 Sol leads. Subagents use GPT-6.1 Sol or GPT-6 Astra.',
    label: 'OpenAI',
    model: sol,
    subagents: { harnesses: ['codex'], models: [sol, astra] },
  },
  free: {
    harness: 'codex',
    hint: 'Codex on DeepSeek V4.1 Flash leads. Subagents use any model and harness the gateway offers.',
    label: 'Free For All',
    model: flash,
    subagents: null,
  },
  antigravity: {
    harness: 'antigravity',
    hint: "Antigravity on Gemini 4 Neon, for the lead and every subagent, on the creator's connected Antigravity plan. It never runs on credit.",
    label: 'Antigravity',
    model: gemini,
    subagents: { harnesses: ['antigravity'], models: [gemini] },
  },
}

export const labels: Record<Template, string> = {
  antigravity: presets.antigravity.label,
  board: 'Board',
  cheap: presets.cheap.label,
  custom: 'Custom',
  fable: presets.fable.label,
  free: presets.free.label,
  'frontier-anthropic': presets['frontier-anthropic'].label,
  'frontier-mix': presets['frontier-mix'].label,
  'frontier-openai': presets['frontier-openai'].label,
}

export const providers = ['anthropic', 'google', 'openai']

export function provider(model: string) {
  return model.split('/').at(-2) ?? ''
}

export function harnessOf(model: string): Metered {
  return provider(model) === 'anthropic' ? 'claude' : 'codex'
}

export function board(prices: ReadonlyMap<string, Price>): Omit<Setup, keyof Costs> | string {
  const models = [...prices.keys()].filter((model) => providers.includes(provider(model))).sort()
  if (!models.length) return 'The gateway lists no OpenAI, Anthropic or Google model right now.'
  return { harness: 'claude', model: fable, subagents: { harnesses: [...metered], models }, template: 'board' }
}

export const context = Limits.SharedSetup.context

export const fresh = Limits.SharedSetup.fresh

export const written = Limits.SharedSetup.written

export const longest = Limits.SharedSetup.longest

export const least = Limits.SharedSetup.least

export const budgetCalls = Limits.SharedSetup.budgetCalls

export function resolve(choice: Choice): Omit<Setup, keyof Costs> | string {
  if (choice.template !== 'custom') {
    const preset = presets[choice.template]
    return { harness: preset.harness, model: preset.model, subagents: preset.subagents, template: choice.template }
  }
  if (!choice.harness || !choice.model) return 'A custom setup names the lead harness and model.'
  if (choice.harness === 'antigravity') return plan(choice.model, choice.subagents)
  if (choice.subagents?.harnesses.includes('antigravity'))
    return "Subagents run on antigravity only under an antigravity lead, since Gemini runs only on the creator's Antigravity plan."
  return { harness: choice.harness, model: choice.model, subagents: choice.subagents ?? null, template: 'custom' }
}

function plan(model: string, subagents: Offer | null | undefined): Omit<Setup, keyof Costs> | string {
  if (!geminiModel(model)) return `An antigravity lead runs a gemini- model on the creator's Antigravity plan, such as ${gemini}, not ${model}.`
  const offer = subagents ?? { harnesses: ['antigravity'], models: [model] }
  if (offer.harnesses.some((one) => one !== 'antigravity'))
    return "An antigravity lead's subagents run on antigravity too: Gemini runs only on the creator's Antigravity plan, and no swarm of it spends credit on a model."
  const stray = offer.models.find((one) => !geminiModel(one))
  if (stray) return `An antigravity lead's subagents run gemini- models, not ${stray}.`
  return { harness: 'antigravity', model, subagents: offer, template: 'custom' }
}

export function step(price: Price) {
  return ((context - fresh) * price.cached + fresh * price.input + written * price.output) / Limits.SharedSetup.microsPerDollar
}

export function most(price: Price) {
  return (context * price.input + longest * price.output) / Limits.SharedSetup.microsPerDollar
}

export function units(usd: number) {
  return BigInt(Math.ceil(usd * Limits.SharedSetup.microsPerDollar))
}

export function priced(setup: Omit<Setup, keyof Costs>, prices: ReadonlyMap<string, Price>): Setup | string {
  if (planned(setup))
    return { ...setup, most: String(least), step: '0', steps: Object.fromEntries((setup.subagents?.models ?? []).map((model) => [model, '0'])) }
  const missing = [setup.model, ...(setup.subagents?.models ?? [])].find((model) => !boundless(model) || !prices.has(model))
  if (missing && !boundless(missing)) return `${missing} is not offered: swarms run on Boundless models only. Pick a boundless/* model from GET /v1/config.`
  if (missing) return `${missing} is not a Boundless model that calls tools.`
  const lead = prices.get(setup.model)
  if (!lead) return `${setup.model} is not a Boundless model that calls tools.`
  const reserve = units(most(lead))
  const steps = Object.fromEntries((setup.subagents?.models ?? []).map((model) => [model, String(units(step(prices.get(model)!)))]))
  return { ...setup, most: String(reserve > least ? reserve : least), step: String(units(step(lead))), steps }
}

export function told(setup: Setup) {
  const dollars = (value: string) =>
    '$' +
    (Number(value) / Limits.SharedSetup.microsPerDollar).toFixed(
      Number(value) < Limits.SharedSetup.fineBelow ? Limits.SharedSetup.fineDigits : Limits.SharedSetup.coarseDigits,
    )
  const harness = (value: Harness) => harnessNames[value]
  if (planned(setup))
    return `Models (the swarm's ${labels[setup.template]} setup): you run on Antigravity with ${setup.model}, on the creator's Antigravity plan, so a model call costs the swarm nothing. Your subagents may use only the Antigravity harness with ${(setup.subagents?.models ?? [setup.model]).join(', ')}: name one of them as spawn_agent's model, since the gateway refuses any other and runs no Gemini call off the plan. Tools and machines are still paid from the swarm's money.`
  const offer =
    setup.subagents &&
    setup.subagents.models.map((model) => (setup.steps[model] ? model + ' (about ' + dollars(setup.steps[model]) + ' a call)' : model)).join(', ')
  if (setup.template === 'board' && setup.subagents)
    return `Models: the swarm's orchestrator picked the model you run on for this run. Your own subagents may use the ${setup.subagents.harnesses.map(harness).join(' or ')} harness with ${offer}: name one of them as spawn_agent's model, since the gateway refuses any other. Give each subagent a budget_usd of at least ${budgetCalls} of its model's calls.`
  const lead = `Models (the swarm's ${labels[setup.template]} setup): you run on ${harness(setup.harness)} with ${setup.model}, about ${dollars(setup.step)} a model call at a ${context.toLocaleString('en-US')}-token context, mostly cached, and up to ${dollars(setup.most)} uncached.`
  if (!setup.subagents)
    return `${lead} Your subagents may use any harness and gateway model; frontier models cost far more a call, so size each subagent's budget_usd to the model you give it.`
  return `${lead} Your subagents may use only the ${setup.subagents.harnesses.map(harness).join(' or ')} harness with ${offer}: name one of them as spawn_agent's model, since the gateway refuses any other. Give each subagent a budget_usd of at least ${budgetCalls} of its model's calls.`
}

export const harnessNames: Record<Harness, string> = { antigravity: 'Antigravity', claude: 'Claude Code', codex: 'Codex' }

export function reserve(setup: Pick<Setup, 'most'> | null | undefined) {
  return setup ? BigInt(setup.most) : least
}

export function call(setup: Pick<Setup, 'step'> | null | undefined, floor: bigint) {
  const typical = setup ? BigInt(setup.step) : 0n
  return typical > floor ? typical : floor
}

const brands: Record<string, string> = { claude: 'Claude', deepseek: 'DeepSeek', gemini: 'Gemini', glm: 'GLM-', gpt: 'GPT-', grok: 'Grok', kimi: 'Kimi' }

export function name(model: string) {
  const [first = model, ...rest] = (model.split('/').at(-1) ?? model).split('-').filter((part) => !/^\d{4}$/.test(part))
  const words = rest.map((part) => (/^[a-z]\d/.test(part) ? part.toUpperCase() : /^[a-z]/.test(part) ? part[0]!.toUpperCase() + part.slice(1) : part))
  const brand = brands[first] ?? first
  return brand.endsWith('-') ? `${brand}${words.join(' ')}` : [brand, ...words].join(' ')
}

export const guards = {
  includeThinking: true,
}

export function shortModel(model: string | null | undefined): string {
  const raw = (model ?? '').trim()
  if (!raw) return ''
  const slash = raw.lastIndexOf('/')
  return slash >= 0 ? raw.slice(slash + 1) : raw
}

export function defaultThinking(model: string | null | undefined): string {
  const leaf = shortModel(model).toLowerCase()
  if (!leaf) return 'high'
  if (/flash|mini|haiku|nano/.test(leaf)) return 'medium'
  return 'high'
}

export function agentSpec(model: string | null | undefined, thinking?: string | null): string | null {
  const leaf = shortModel(model)
  if (!leaf) return null
  if (!guards.includeThinking) return leaf
  const level = (thinking ?? defaultThinking(leaf)).trim()
  return level && level !== 'none' ? leaf + ' · ' + level : leaf
}
