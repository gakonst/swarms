import { create, HandRelay, PlanVault, RelayContainer } from 'nanocode-ts/cloudflare/app'
import interpreter from 'nanocode-ts/interpreter.wasm'
import resume from 'nanocode-ts/nanocode_resume.wasm'
import wasm from 'nanocode-ts/nanocode_wasm.wasm'
import type { Contracts } from 'nanocode-ts'
import * as Limits from '../shared/Limits.ts'
import * as E2b from './E2b.ts'
import * as FairEgress from './FairEgress.ts'
import * as Shelf from './Shelf.ts'

export type RuntimeEnv = Cloudflare.Env & {
  HAND_RELAYS?: DurableObjectNamespace<HandRelay>
  PLAN_RELAY?: DurableObjectNamespace<RelayContainer>
  PLAN_SECRET?: string
  PLANS?: DurableObjectNamespace<PlanVault>
  SELF?: Fetcher
  SESSIONS: DurableObjectNamespace
}

export const guards = { durableSubagents: true, hands: true, subagents: true }

function toHostTools(): Contracts.HostTool[] {
  return [...E2b.toolDefinitions, ...Shelf.toolDefinitions].map((tool) => ({
    description: tool.description,
    name: tool.name,
    parameters: tool.inputSchema,
  }))
}

function swarmOfAuthority(accountId: string) {
  return accountId.startsWith('swarm-') ? accountId.slice('swarm-'.length) : accountId
}

export function options(): create.Options<RuntimeEnv> {
  return {
    authenticate: (request) => request.headers.get('x-swarm-scope'),
    durableSubagents: guards.durableSubagents,
    egress: (env) => FairEgress.binding(env),
    ...(guards.hands ? { hands: 'attached' as const } : {}),
    harnesses: 'both',
    module: wasm,
    resumeModule: resume,
    workspace: { interpreter },
    limits: () => ({ max_tokens: Limits.Boundless.defaultMaxTokens }),
    plans: {
      account: (request) => request.headers.get('x-plan-subject') ?? '',
      relay: (env) => env.PLAN_RELAY!,
      vault: (env) => env.PLANS!,
    },
    subagentBudgets: true,
    subagents: guards.subagents,
    tools: {
      async call(call, env) {
        const swarm = swarmOfAuthority(call.authority.account_id)
        const args = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>
        if (call.name.startsWith('compute_')) return await E2b.runTool(env, swarm, call.name, args)
        return await Shelf.runTool(env, swarm, call.name, args)
      },
      definitions: toHostTools(),
    },
  }
}

export function createRuntime() {
  return create<RuntimeEnv>(options())
}

export const runtime = createRuntime()

export class AgentSession extends runtime.AgentSession {}

export { HandRelay, PlanVault, RelayContainer }
