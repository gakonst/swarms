export type Fault = { left: number; match: string }

function dies(fault: Fault, query: string) {
  if (!query.startsWith(fault.match) || fault.left <= 0) return false
  fault.left--
  return true
}

function wrap(statement: D1PreparedStatement, query: string, fault: Fault): D1PreparedStatement {
  return new Proxy(statement, {
    get(target, prop) {
      if (prop === 'bind') return (...values: unknown[]) => wrap(target.bind(...values), query, fault)
      if (prop === 'run' || prop === 'all' || prop === 'first' || prop === 'raw')
        return (...args: unknown[]) => {
          if (dies(fault, query)) return Promise.reject(new Error('the Worker died midway: ' + query.slice(0, 60)))
          return (Reflect.get(target, prop) as (...given: unknown[]) => unknown).apply(target, args)
        }
      return Reflect.get(target, prop)
    },
  })
}

export function faulty(env: Cloudflare.Env, fault: Fault): Cloudflare.Env {
  const db = new Proxy(env.DB, {
    get(target, prop) {
      if (prop === 'prepare') return (query: string) => wrap(target.prepare(query), query, fault)
      return Reflect.get(target, prop)
    },
  })
  return { ...env, DB: db }
}

export async function signedIn(env: Cloudflare.Env, token: string, address: string, now: number, ms: number) {
  await env.DB.prepare('insert into sessions (key, value, expires_at) values (?, ?, ?)')
    .bind('tempo-id:session:' + token, JSON.stringify({ address, expiresAt: now + ms, method: 'siwe' }), now + ms)
    .run()
}
