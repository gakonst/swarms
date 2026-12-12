export default {
  fetch(request: Request, env: { KEY: string; ORIGIN: string }) {
    const url = new URL(request.url)
    const next = new Request(env.ORIGIN + url.pathname + url.search, request)
    next.headers.set('authorization', 'Bearer ' + env.KEY)
    return fetch(next, { redirect: 'manual' })
  },
}
