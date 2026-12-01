# Swarms.new bar

Measured on main d21bb94 (nanocode-ts build-35273e2), 2026-12-01 11:00–12:00 PST. Each line: target, measurement, method. ✅ meets it, ❌ misses it, ⚪ not measured yet.

## Speed

| Line | Target | Measured | | Method |
|---|---|---|---|---|
| First visit explains Swarms | ≤ 5 s | first paint 0.35 s; the home page's first line is "Swarms are AI agents that work on a problem in public, paid for by the people who want it solved." | ✅ | Chromium, fresh context, median of 5, from Frankfurt next to Cloudflare's FRA PoP |
| Cold page load | < 300 ms | first paint / load: `/` 352 / 602 ms, `/new` 324 / 385 ms, `/solve-p-np` 312 / 533 ms. TLS 20 ms, first byte 83–129 ms; the only render-blocking file is the 36 KB stylesheet (done at 189 ms), and first paint waits for the preloaded fonts (~300 ms). 62 requests and 900 KB on `/`, 711 KB of it JS; ~460 KB of wallet code loads right after hydration. Immutable assets' first byte varies 48–596 ms (edge cache misses) | ❌ | Chromium navigation timing, fresh context, median of 5, from dev-georgios in Frankfurt (4 ms to Cloudflare FRA); `curl -w` ×5. gak-9 exits through Frankfurt from Honolulu and the hosted Hand through a proxy, so neither measures Swarms |
| UI interactions | < 100 ms | Runs on chips: 15–32 ms from click to the next paint | ✅ (only this interaction measured) | Playwright: `click()` then two `requestAnimationFrame`s |
| API p95 server time | < 300 ms | server p50 42 ms, p95 162 ms over 239 routes | ✅ | `test/e2e/endpoints.ts https://swarms.new` (Server-Timing) |
| CLI start | < 150 ms | `swarms --version` 31 ms, `swarms help` 33 ms (Node alone takes 28 ms) | ✅ | 7 runs of `node cli/dist/cli/src/main.js` on gak-9 (M-series Mac) |
| MCP start | < 150 ms | 80–85 ms to answer `initialize` from the cache; 453 ms on the first run against a host, which waits for the server and fills the cache (278–808 ms on every run before) | ✅ | 7 runs spawning `swarms mcp` and timing the first reply to `initialize` with stdin open, on gak-9 |

## Reliability

| Line | Target | Measured | | Method |
|---|---|---|---|---|
| Gateway deploys, paid-route 503s | < 60 s | 0 s for both deploys on 2026-12-01: caa4a89 (82482a39, 19:24:41Z) and 7f7e9b7 (d0db06c7, 19:43:56Z). The gateway no longer pauses for a deploy (568bbbe removed the fence); the broker switches versions | ✅ | Prober on gak-9: `POST /v1/kv/get` (402) and `GET /v1/models` (200), 1,176 samples, p50 gap 0.81 s, 0 non-402/200. Workers telemetry: no gateway 503 on a paid route |
| Prod sweep after each deploy | bad=0 on both Workers, no prod writes | pinned checks bad=0 on swarms and swarms-site for d21bb94; sweep 236/239, the 3 failures being swarms-site.tempo-dev.workers.dev answering 403 to the hosted Hand's IP | ✅ | `gradual2.sh` pinned checks; `endpoints.ts`, whose `sweep.guard` canary fails any mutating request |
| Anonymous writes need sign-in | every write | `POST /v1/swarms/:id/hands` 401. **`POST /v1/swarms` creates a swarm with no creator**, and `POST /v1/feedback` takes no sign-in. Chat, ideas, nodes, triage, review and team writes all answer 401 | ❌ | `curl` without a session; read `src/worker/Rest.ts` and `Operations.ts` for every POST, PUT, PATCH and DELETE route |
| Newest nanocode-ts within 24 h | Swarms and gateway | newest release build-35273e2 (15:33Z); Swarms runs it since 19:14Z, gateway since 19:43Z | ✅ | `gh release list`; package.json pins; `wrangler deployments list` |

## Product rulings

| Ruling | | Evidence |
|---|---|---|
| One #general per swarm, thread = board item, no nested channels | ✅ | Swarm page: one `# general`; each board item opens as a thread in it |
| $1 minimum buy-in, no model picker | ✅ | Start a swarm: the slider starts at $1; Runs on picks whose plan pays (Claude, ChatGPT, credit, Gemini), not a model |
| Bring your own Claude or ChatGPT plan first | ✅ | My Claude and My ChatGPT are the first two Runs on choices and the default when connected; /me/ai leads with them |
| E2B by default, Modal only for GPU | ⚪ | Not checked in code yet |
| swarms.new serves the site | ✅ | `/` 200 on swarms.new |
| Mobile: board and chat together, little text | ❌ | At 390 px chat and board are separate tabs, and the board card pinned in chat shows a long stuck report |
| Shown balances and statuses match the ledger | ✅ once deployed | Solve P = NP showed "Starting" while its board said "Stuck": a pause whose board halted as stuck reported `why: idle`. It now reports `why: stuck` and every page says Stuck (DST `status`, canaries `status.paused.stuck` and `phase.halt.stuck`). $0.89 left matches the API (`remaining` 0.893156) |
| Payments: mock or real | real | Riders pay USDC on Tempo (chain 4217) through Tempo Wallet |
