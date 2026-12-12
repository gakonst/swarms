import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, test } from 'node:test'
import * as Chrome from './chrome.ts'
import * as Dev from './dev.ts'
import { type Rider, rider } from './rider.ts'

const shots = process.env['E2E_SHOTS'] ?? path.join(os.tmpdir(), 'swarms-e2e-shots')
const grove = '/s/p-vs-np'
const lemma = grove + '/t/1583a1546a'
const agent = '/s/bench-coders'

let dev: Dev.Dev
let ana: Rider

before(async () => {
  dev = await Dev.start()
  ana = await rider(dev, 'ana')
})

after(async () => {
  await dev?.stop()
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Name = RegExp | string

type Role = 'alert' | 'button' | 'dialog' | 'heading' | 'link' | 'menuitem' | 'region' | 'status' | 'textbox'

type Spec = { name?: Name; role: Role }

const cheered = '.backed[role=status], .start[data-at=started] [role=status]'

const finder = `(specs) => {
  const roles = {
    alert: '[role=alert]',
    button: 'button:not([role]),[role=button],input[type=button],input[type=submit]',
    dialog: '[role=dialog]',
    heading: 'h1,h2,h3,h4,[role=heading]',
    link: 'a[href]',
    menuitem: '[role=menuitem],[role=menu] a[href]',
    region: '[aria-label]:not(button):not(a):not(input)',
    status: '[role=status]',
    textbox: 'input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]),textarea',
  }
  const tidy = (text) => (text ?? '').replace(/\\s+/g, ' ').trim()
  const spoken = (element) => {
    const copy = element.cloneNode(true)
    for (const omitted of copy.querySelectorAll('[aria-hidden=true],textarea')) omitted.remove()
    return copy.textContent
  }
  const named = (element) => {
    const aria = element.getAttribute('aria-label')
    if (aria) return tidy(aria)
    if (element.labels && element.labels.length) return tidy([...element.labels].map(spoken).join(' '))
    if (element.placeholder) return tidy(element.placeholder)
    return tidy(spoken(element))
  }
  const shown = (element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden' && !element.closest('[inert],[hidden]')
  const fits = (element, name) => !name || (name.source !== undefined ? new RegExp(name.source, name.flags).test(named(element)) : named(element) === name.text)
  let roots = [document]
  for (const spec of specs) roots = roots.flatMap((root) => [...root.querySelectorAll(roles[spec.role])].filter((element) => shown(element) && fits(element, spec.name)))
  return roots
}`

const wire = (specs: Spec[]) =>
  JSON.stringify(
    specs.map((spec) => ({
      role: spec.role,
      ...(spec.name === undefined ? {} : { name: typeof spec.name === 'string' ? { text: spec.name } : { flags: spec.name.flags, source: spec.name.source } }),
    })),
  )

const watch = `(() => {
  const find = ${finder}
  let shown = !!document.querySelector(${JSON.stringify(cheered)})
  window.__cheers = shown ? 1 : 0
  window.__trace = []
  new MutationObserver(() => {
    const now = !!document.querySelector(${JSON.stringify(cheered)})
    if (now && !shown) window.__cheers++
    shown = now
    const said = find([{ role: 'dialog' }]).map((dialog) => [...dialog.querySelectorAll('button,[role=alert],[role=status]')].map((each) => each.textContent.trim()).filter(Boolean).join(' | ')).join(' || ')
    if (said && window.__trace.at(-1) !== said) window.__trace.push(said)
  }).observe(document.body, { characterData: true, childList: true, subtree: true })
})()`

async function browse(viewport: keyof typeof Chrome.viewports) {
  const chrome = await Chrome.open()
  const size = Chrome.viewports[viewport]
  const errors: string[] = []
  const dialogs: string[] = []
  const leaving = { ok: false }
  await chrome.send('Network.enable')
  await chrome.send('Emulation.setDeviceMetricsOverride', { deviceScaleFactor: 1, height: size.height, mobile: size.mobile, width: size.width })
  await chrome.send('Emulation.setTouchEmulationEnabled', size.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false })
  chrome.on('Page.javascriptDialogOpening', (params: { type: string }) => {
    dialogs.push(params.type)
    void chrome.send('Page.handleJavaScriptDialog', { accept: leaving.ok })
  })
  const evaluate = async <value>(expression: string) => {
    const done = (await chrome.send('Runtime.evaluate', { awaitPromise: true, expression, returnByValue: true })) as {
      exceptionDetails?: { text?: string }
      result?: { value?: value }
    }
    if (done.exceptionDetails) errors.push(expression.slice(0, 200) + ': ' + JSON.stringify(done.exceptionDetails).slice(0, 300))
    return done.result?.value as value
  }
  const until = async (expression: string, ms = 15_000) => {
    const end = Date.now() + ms
    for (;;) {
      if (await evaluate<boolean>(expression)) return true
      if (Date.now() > end) return false
      await sleep(100)
    }
  }
  const all = (...specs: Spec[]) => `(${finder})(${wire(specs)})`
  const has = (...specs: Spec[]) => `(${all(...specs)}).length > 0`
  const open = async (route: string, watched = true) => {
    await chrome.send('Page.navigate', { url: dev.url + route })
    assert.ok(await until('document.readyState === "complete"', 20_000), 'the page loaded')
    if (!watched) return
    await evaluate(watch)
    const ready = route.startsWith('/s/') ? channel : route.startsWith('/me/ai') ? ({ role: 'heading', name: 'Your AI' } as const) : starting
    assert.ok(await until(has(ready)), 'ready: ' + route + ' ' + (await evaluate('document.body.innerText.slice(-300)')))
    if (route.includes('/t/')) assert.ok(await until(has(thread, { role: 'heading' })), 'the item is loaded')
  }
  const point = async (specs: Spec[]) => {
    assert.ok(await until(has(...specs)), 'nothing to tap at ' + wire(specs))
    const at = await evaluate<{ x: number; y: number } | null>(
      `(() => { const found = (${all(...specs)})[0]; if (!found) return null; found.scrollIntoView({ block: 'nearest' }); const box = found.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 } })()`,
    )
    assert.ok(at, 'nothing to tap at ' + wire(specs))
    return at
  }
  const press = async (at: { x: number; y: number }) => {
    if (size.mobile) {
      await chrome.send('Input.dispatchTouchEvent', { touchPoints: [{ x: at.x, y: at.y }], type: 'touchStart' })
      await chrome.send('Input.dispatchTouchEvent', { touchPoints: [], type: 'touchEnd' })
    } else
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
        await chrome.send('Input.dispatchMouseEvent', { button: 'left', clickCount: 1, type, x: at.x, y: at.y })
  }
  const tap = async (...specs: Spec[]) => {
    await press(await point(specs))
    await sleep(250)
  }
  const twice = async (...specs: Spec[]) => {
    const at = await point(specs)
    await press(at)
    await press(at)
    await sleep(250)
  }
  const type = async (text: string, ...specs: Spec[]) => {
    assert.ok(await until(has(...specs)), 'missing field ' + wire(specs))
    await evaluate(`(${all(...specs)})[0].select()`)
    await chrome.send('Input.insertText', { text })
    await sleep(150)
  }
  const read = (...specs: Spec[]) =>
    evaluate<string | null>(`(${all(...specs)}).map((each) => each.textContent.replace(/\\s+/g, ' ').trim()).join(' ') || null`)
  const label = (...specs: Spec[]) => evaluate<string | null>(`(${all(...specs)})[0]?.textContent.replace(/\\s+/g, ' ').trim() ?? null`)
  const shoot = async (name: string) => {
    const shot = (await chrome.send('Page.captureScreenshot', { format: 'png' })) as { data: string }
    fs.mkdirSync(shots, { recursive: true })
    fs.writeFileSync(path.join(shots, `fund-${name}-${viewport}.png`), Buffer.from(shot.data, 'base64'))
    assert.ok((await evaluate<number>('document.documentElement.scrollWidth - innerWidth')) <= 0, name + ' overflows sideways on ' + viewport)
  }
  const raised = () =>
    evaluate<number>(`import('/src/web/fixtures.ts').then(async f => Number((await f.swarm(location.pathname.split('/s/')[1].split('/')[0])).balance))`)
  const sent = () => evaluate<string[]>(`import('/src/web/fixtures.ts').then(f => Array.from(f.sent.values(), x => String(x.amount)))`)
  const back = async () => {
    await tap(channel, go('More'))
    await tap(channel, { name: 'Back it', role: 'menuitem' })
    assert.ok(await until(has(riding)), 'opens backing sheet')
  }
  const drawer = async (show: boolean) => {
    if (size.mobile) await tap(go(show ? 'Open swarm list' : 'Close swarm list'))
  }
  const signed = async () => {
    await drawer(true)
    assert.ok(await until(has(account)), 'the rider is signed in')
    await drawer(false)
  }
  const funded = async (amount: string) => {
    assert.ok(await until(has(riding, cheer)), 'backing succeeds: ' + (await told(riding)))
    assert.equal(await evaluate('window.__cheers'), 1)
    assert.deepEqual(await sent(), [amount + '000000'])
    assert.equal(await label(riding, cheer, { role: 'heading' }), 'You backed it with $' + amount + '.')
  }
  const receipt = async () => {
    const link: Spec = { name: /^See the payment/, role: 'link' }
    assert.ok(await until(has(riding, link)), 'a refusal links the transaction')
    assert.equal(await evaluate(`import('/src/web/fixtures.ts').then(f => (${all(riding, link)})[0].href.endsWith('/tx/' + [...f.sent.keys()][0]))`), true)
  }
  const landed = async (title: string) => {
    assert.ok(await until(has(thread, { role: 'heading', name: title }), 20_000), 'the item opens: ' + title)
    assert.equal(await evaluate(has(adding)), false)
    assert.match((await read(thread)) ?? '', /\$1\.00 backed/)
    assert.deepEqual(await sent(), ['1000000'])
  }
  const started = async (title: string) => {
    assert.ok(await until(has(channel, { role: 'heading', name: title }), 20_000), 'the new swarm opens: ' + (await told()))
    assert.equal(await evaluate('window.__cheers'), 1)
    assert.deepEqual(await sent(), ['5000000'])
    assert.ok((await evaluate<string[]>('window.__trace')).some((said) => said.includes('Started with $5.')))
    const made = await evaluate(
      `import('/src/web/fixtures.ts').then(async f => (await f.swarms()).swarms.filter(s => s.title === ${JSON.stringify(title)}).map(s => [s.contributors, s.balance, '/swarms/' + s.nickname]))`,
    )
    assert.deepEqual(made, [[1, '5.000000', await evaluate('location.pathname')]], 'one new swarm with one backer, funded once, at its nickname')
  }
  const told = (...within: Spec[]) =>
    evaluate<string>(
      `[...(${all(...within)})].flatMap((each) => [...each.querySelectorAll('[role=alert],[role=status]')]).map((each) => each.textContent.replace(/\\s+/g, ' ').trim()).join(' | ')`,
    )
  const traced = async (text: string) =>
    assert.ok(
      (await evaluate<string[]>('window.__trace')).some((said) => said.includes(text)),
      text,
    )
  const topup = async (left: string) => {
    await traced('Add funds in Tempo ID')
    assert.equal(await evaluate(`import('/src/web/fixtures.ts').then(f => String(f.balances.mach))`), left + '000000')
  }
  const closeAccount = async () => {
    await press({ x: 8, y: 8 })
    assert.ok(await until(`!(${has(yours)})`, 3000), 'a tap elsewhere closes the menu')
    await drawer(false)
  }
  return {
    all,
    closeAccount,
    traced,
    topup,
    back,
    chrome,
    dialogs,
    drawer,
    leaving,
    errors,
    evaluate,
    funded,
    has,
    label,
    landed,
    open,
    raised,
    read,
    receipt,
    sent,
    shoot,
    signed,
    started,
    tap,
    told,
    twice,
    type,
    until,
    close: () => chrome.close(),
  }
}

const channel: Spec = { name: 'The swarm', role: 'region' }
const thread: Spec = { name: 'Thread', role: 'region' }
const riding: Spec = { name: /^Back/, role: 'dialog' }
const adding: Spec = { name: 'Add a sub-item', role: 'dialog' }
const rideIt: Spec = { name: 'Back it', role: 'button' }
const go = (name: Name): Spec => ({ name, role: 'button' })
const cheer: Spec = { name: /^You backed it with /, role: 'status' }
const starting: Spec = { name: 'Start a swarm', role: 'dialog' }
const account = go(/@ada/)
const yours: Spec = { name: 'Your account', role: 'dialog' }
const amount: Spec = { name: 'Amount in dollars', role: 'textbox' }
const start = go('Start with $5')
const add = go('Add it with $1')
const problem: Spec = { name: 'What do you want solved?', role: 'textbox' }
const question = 'Find the cheapest way to desalinate water for a village'
const pay = go('Back with $5')
const signIn: Spec = { name: 'Sign in', role: 'button' }

for (const viewport of ['desktop', 'phone'] as const) {
  test(`signed out, back the whole swarm from its menu on a ${viewport}: one charge, one confirmation, and the money shows at once`, async () => {
    const page = await browse(viewport)
    try {
      await page.open(grove + '?fixture&amount=5')
      await page.drawer(true)
      assert.ok(await page.evaluate(page.has(signIn)), 'signed out')
      await page.drawer(false)
      const before = await page.raised()
      await page.back()
      assert.ok(await page.until(page.has(riding, pay)), 'the backing sheet opens with $5')
      assert.equal(
        await page.evaluate('document.activeElement?.getAttribute("aria-label") === "Amount in dollars"'),
        viewport === 'desktop',
        'the amount takes focus on a desktop, and no keyboard pops up on a phone',
      )
      await page.type('0.5', riding, amount)
      await page.evaluate(`(${page.all(riding, amount)})[0].blur()`)
      assert.ok(await page.evaluate(page.has(riding, { role: 'alert', name: '$1 minimum' })), 'an invalid amount is not replaced with a payable amount on blur')
      assert.equal(await page.evaluate(`(${page.all(riding, go('Back'))})[0].disabled`), true)
      await page.type('5', riding, amount)
      await page.shoot('strip-open')
      await page.twice(riding, pay)
      await page.funded('5')
      assert.equal(await page.evaluate(page.has(riding, amount)), false, 'the confirmation replaced the payment form')
      const trace = await page.evaluate<string[]>('window.__trace')
      assert.ok(trace.some((said) => said.includes('Signing in with Tempo ID')))
      assert.ok(trace.some((said) => said.includes('Confirm $5 in Tempo ID')))
      assert.ok(!trace.some((said) => said.includes('Add funds in Tempo ID')), 'no top-up when the signed-in wallet already has enough')
      assert.equal(await page.raised(), before + 5, 'a double tap charges once')
      await page.shoot('strip-cheer')
      await page.tap(riding, go('Done'))
      await page.signed()
      assert.deepEqual(page.errors, [])
    } finally {
      await page.close()
    }
  })
}

for (const viewport of ['desktop', 'phone'] as const) {
  test(`an agent swarm backing on a ${viewport} uses one overlay and agrees with the Riders funding totals`, async () => {
    const page = await browse(viewport)
    try {
      await page.open(agent + '/riders?fixture&amount=5&scene=in,open')
      const before = await page.raised()
      await page.back()
      assert.ok(await page.until(page.has(riding, pay)), 'the ride opens in the shared overlay')
      assert.equal(await page.evaluate(`(${page.all({ role: 'dialog' })}).length`), 1)
      if (viewport === 'desktop')
        assert.ok((await page.evaluate<number>(`(${page.all(riding)})[0].getBoundingClientRect().width`)) === 420, 'the desktop sheet stays compact')
      await page.shoot('agent-open')
      await page.tap(riding, pay)
      await page.funded('5')
      assert.equal(await page.evaluate(`(${page.all({ role: 'dialog' })}).length`), 1, 'the confirmation replaces the form')
      assert.equal(await page.raised(), before + 5)
      assert.ok(
        await page.until(`(() => {
        const summary = document.querySelector('.riders-summary')?.innerText
        const left = document.querySelector('.backed .money-chip')?.innerText
        return left?.endsWith(' left') && summary?.includes(left) && summary.includes(${JSON.stringify('$' + (before + 5).toFixed(2))})
      })()`),
        'the receipt agrees with the updated Riders total and remaining balance',
      )
      await page.shoot('agent-cheer')
      assert.deepEqual(page.errors, [])
    } finally {
      await page.close()
    }
  })
}

test('a ride on a board item survives a double tap, a cancel, an empty wallet, a ride sent but not counted at first, and a refusal', async () => {
  for (const viewport of ['desktop', 'phone'] as const) {
    const page = await browse(viewport)

    const told = () => page.told(riding)
    try {
      await page.open(lemma + '?fixture&amount=5&scene=in,deny')
      await page.tap(thread, rideIt)
      assert.ok(await page.until(page.has(riding, pay)), 'the thread rides its item')
      await page.twice(riding, pay)
      assert.ok(await page.until(`(${page.all(riding, { name: /^Cancelled/, role: 'status' })}).length > 0`), 'a cancel says so')
      assert.match(await told(), /Cancelled\..*Nothing was charged/)
      assert.ok(await page.evaluate(`!(${page.all(riding, pay)})[0].disabled`), 'a cancel can be tried again')
      assert.deepEqual(await page.sent(), [])
      await page.open(lemma + '?fixture&amount=5&scene=in,broke')
      await page.tap(thread, rideIt)
      const before = await page.raised()
      await page.type('30', riding, amount)
      assert.match((await page.read(riding)) ?? '', /You have \$0\.00\. Adds funds first/)
      await page.tap(riding, go('Back with $30'))
      assert.ok(await page.until(page.has(riding, { name: /Not enough in your balance/, role: 'alert' })))
      await page.topup('25')
      assert.deepEqual(await page.sent(), [])
      assert.match((await page.read(riding)) ?? '', /You have \$25\.00/)
      await page.shoot('item-broke')
      await page.type('5', riding, amount)
      await page.tap(riding, go('Add funds, then back with $5'))
      await page.funded('5')
      assert.equal(await page.raised(), before + 5)

      await page.open(lemma + '?fixture&amount=5&scene=in,uncounted')
      await page.tap(thread, rideIt)
      const owed = await page.raised()
      await page.tap(riding, pay)
      assert.ok(await page.until(page.has(riding, { name: /^Sent\. Not counted yet/, role: 'status' })), 'an uncounted ride says it was sent')
      assert.ok(await page.evaluate(page.has(riding, go('Count it again'))))
      assert.ok(await page.evaluate(`(${page.all(riding, amount)})[0].disabled`))
      await page.shoot('item-owed')
      await page.funded('5')
      assert.equal(await page.raised(), owed + 5)

      await page.open(lemma + '?fixture&amount=5&scene=in,reject')
      await page.tap(thread, rideIt)
      await page.tap(riding, pay)
      assert.ok(await page.until(page.has(riding, { name: /Sent, but Swarms didn't count it/, role: 'alert' })))
      await page.receipt()
      await page.shoot('item-refused')
      assert.equal(await page.evaluate('window.__cheers'), 0)
      assert.deepEqual(page.errors, [])
    } finally {
      await page.close()
    }
  }
})

test('an ended item offers no backing, and the menu still backs the whole swarm', async () => {
  const page = await browse('desktop')
  try {
    await page.open(grove + '/t/397998eb13?fixture&amount=5&scene=in')
    assert.ok(await page.evaluate(page.has(thread)), 'the thread opens')
    assert.equal(await page.evaluate(page.has(thread, rideIt)), false, 'an ended item offers no ride')
    await page.open(grove + '?fixture&amount=5&scene=in')
    await page.back()
    assert.ok(await page.until(page.has({ name: 'Back the whole swarm', role: 'dialog' })))
    assert.equal(await page.label({ name: 'Back the whole swarm', role: 'dialog' }, { role: 'heading' }), 'Back it')
  } finally {
    await page.close()
  }
})

test('Back closes the ride sheet without leaving the page, and a ride sent before Back still lands once', async () => {
  const page = await browse('phone')
  try {
    await page.open(grove + '/board?fixture&amount=5&scene=in')
    const where = await page.evaluate<string>('location.href')
    await page.back()
    assert.ok(await page.until(page.has(riding)))
    await page.evaluate('history.back()')
    assert.ok(await page.until(`!(${page.has(riding)})`, 3000), 'Back closes the sheet')
    assert.equal(await page.evaluate('location.href'), where)
    await page.back()
    await page.tap(riding, go('Close'))
    assert.ok(await page.until(`!(${page.has(riding)})`, 3000))
    await sleep(500)
    assert.equal(await page.evaluate('location.href'), where, 'closing the sheet leaves no history behind')
    const before = await page.raised()
    await page.back()
    await page.tap(riding, pay)
    await page.evaluate('history.back()')
    await page.funded('5')
    assert.equal(await page.raised(), before + 5)
    assert.equal(await page.evaluate('location.href'), where)
    assert.deepEqual(page.errors, [])
  } finally {
    await page.close()
  }
})

test('leaving the page while Tempo ID is open asks first, and not once nothing is in flight', async () => {
  const page = await browse('desktop')
  try {
    await page.open(lemma + '?fixture&amount=5&scene=in,hang')
    await page.tap(thread, rideIt)
    await page.tap(riding, pay)
    assert.ok(await page.until(page.has(riding, go('Confirm $5 in Tempo ID…'))), 'the ride waits on Tempo ID')
    await page.chrome.send('Page.reload', {})
    await sleep(1500)
    assert.deepEqual(page.dialogs, ['beforeunload'], 'a reload mid-payment asks first')
    assert.ok(await page.evaluate(page.has(riding, go('Confirm $5 in Tempo ID…'))), 'staying keeps the ride waiting')
    page.leaving.ok = true
    await page.open(lemma + '?fixture&amount=5&scene=in')
    await page.tap(thread, rideIt)
    await page.chrome.send('Page.reload', {})
    await sleep(1500)
    assert.deepEqual(page.dialogs, ['beforeunload', 'beforeunload'], 'nothing in flight leaves without asking')
    assert.match(await page.evaluate<string>('location.search'), /scene=in$/)
  } finally {
    await page.close()
  }
})

for (const viewport of ['desktop', 'phone'] as const) {
  test(`Add funds from the account menu on a ${viewport} says it is adding, then what the wallet holds`, async () => {
    const page = await browse(viewport)
    try {
      await page.open(grove + '?fixture&amount=5&scene=in,broke')
      await page.drawer(true)
      await page.tap(account)
      assert.ok(await page.until(page.has(yours, go('Add funds'))))
      assert.match((await page.read(yours)) ?? '', /\$0\.00/)
      await page.tap(yours, go('Add funds'))
      await page.traced('Adding funds…')
      assert.ok(
        await page.until(`(${page.all(yours)})[0]?.textContent.includes('$25.00') && ${page.has(yours, go('Add funds'))}`),
        'the menu shows the new balance',
      )
      await page.shoot('menu-funded')
      await page.closeAccount()
      await page.back()
      await page.tap(riding, pay)
      await page.funded('5')
      assert.deepEqual(page.errors, [])
    } finally {
      await page.close()
    }
  })
}

test('a sub-item and a new swarm say what they still need, then start in one go, signed in or not', async () => {
  for (const viewport of ['desktop', 'phone'] as const) {
    const page = await browse(viewport)
    try {
      await page.open(lemma + '?fixture&amount=5&scene=in')
      await page.tap(thread, go(/^Add a sub-item/))
      assert.ok(await page.until(page.has(adding, go('Give it a title first'))), 'a sub-item needs a title first')
      await page.type('A lemma from the fund test', adding, { name: 'Title', role: 'textbox' })
      assert.ok(await page.evaluate(page.has(adding, add)))
      await page.twice(adding, add)
      await page.landed('A lemma from the fund test')

      await page.open(lemma + '?fixture')
      await page.tap(thread, go(/^Add a sub-item/))
      await page.type('A signed-out lemma', adding, { name: 'Title', role: 'textbox' })
      assert.match((await page.read(adding)) ?? '', /Pays with Tempo ID/)
      await page.tap(adding, add)
      await page.landed('A signed-out lemma')
      await page.traced('Signing in with Tempo ID')
      if (viewport === 'phone') {
        const close = go('Close the thread')
        await page.tap(thread, close)
        assert.ok(await page.until(`location.pathname === '/swarms${lemma}'`), 'back to the parent item')
        await page.tap(thread, close)
        assert.ok(await page.until(`!(${page.has(thread)})`), 'the board is visible again')
      }
      await page.signed()

      await page.open('/new?fixture')
      assert.ok(await page.evaluate(page.has(starting, go('Say what you want solved'))))
      await page.type(question, problem)
      await page.type('5', amount)
      assert.match((await page.read(starting)) ?? '', /Pays with Tempo ID/)
      await page.shoot('new')
      await page.twice(start)
      await page.started(question)
      await page.traced('Signing in with Tempo ID')
      assert.deepEqual(page.errors, [])
    } finally {
      await page.close()
    }
  }
})

test('a sub-item and a new swarm survive a cancel, an empty wallet, a ride sent but not counted at first, and a refusal', async () => {
  for (const viewport of ['desktop', 'phone'] as const) {
    const page = await browse(viewport)
    const title: Spec = { name: 'Title', role: 'textbox' }
    const shows = (role: 'alert' | 'status', name: RegExp, ...within: Spec[]) => page.until(`(${page.all(...within, { name, role })}).length > 0`, 20_000)
    const draft = async (scene: string, name: string) => {
      await page.open(lemma + '?fixture&amount=5&scene=in,' + scene)
      await page.tap(thread, go(/^Add a sub-item/))
      await page.type(name, adding, title)
      assert.ok(await page.until(page.has(adding, add)), 'the sub-item is ready to add')
    }
    const ask = async (scene: string) => {
      await page.open('/new?fixture&amount=5&scene=in,' + scene)
      await page.type(question, problem)
      await page.type('5', amount)
      assert.ok(await page.until(page.has(start)), 'signed in, it starts without signing in again')
    }
    try {
      await draft('deny', 'A cancelled lemma')
      await page.twice(adding, add)
      assert.ok(await shows('status', /^Cancelled/, adding), 'a cancelled sub-item says so')
      assert.match(await page.told(adding), /Cancelled\..*Nothing was charged/)
      assert.ok(await page.evaluate(`!(${page.all(adding, add)})[0].disabled`), 'a cancelled sub-item can be tried again')
      assert.equal(await page.evaluate('window.__cheers'), 0)
      assert.deepEqual(await page.sent(), [])
      await draft('broke', 'A lemma paid after adding funds')
      assert.match((await page.read(adding)) ?? '', /Adds funds first/)
      await page.shoot('sub-broke')
      await page.tap(adding, add)
      await page.landed('A lemma paid after adding funds')
      await page.topup('24')

      await draft('uncounted', 'A lemma counted late')
      await page.tap(adding, add)
      assert.ok(
        await page.until(
          `/A lemma counted late · \\$1 ?Sent, not counted yet\\. Trying again/.test([...document.querySelectorAll('[role=alert],[role=status]')].map((each) => each.textContent).join(' | '))`,
        ),
        'the thread keeps the uncounted sub-item and says it is trying again: ' + (await page.told()),
      )
      await page.shoot('sub-owed')
      await page.landed('A lemma counted late')

      await draft('reject', 'A refused lemma')
      await page.tap(adding, add)
      const refused: Spec = { name: /^A refused lemma · \$1 ?Sent, but it cannot be counted/, role: 'alert' }
      assert.ok(await page.until(page.has(refused), 20_000), 'the thread says the refused sub-item cannot be counted: ' + (await page.told()))
      assert.ok(await page.evaluate(page.has(refused, { name: /^0x/, role: 'link' })), 'a refusal links the transaction')
      await page.shoot('sub-refused')
      await page.tap(refused, go(/^Dismiss/))
      assert.ok(await page.until(`!(${page.has(refused)})`, 3000), 'a refusal can be dismissed')
      assert.equal(await page.evaluate('window.__cheers'), 0)

      await ask('deny')
      await page.twice(start)
      assert.ok(await shows('alert', /^Cancelled/), 'a cancelled new swarm says so')
      assert.match(await page.told(), /Cancelled\..*Nothing was charged/)
      assert.equal(await page.evaluate('location.pathname'), '/swarms/new', 'a cancel stays on the form')
      assert.ok(await page.evaluate(`!(${page.all(go('Try again'))})[0].disabled`), 'a cancelled new swarm can be tried again')
      assert.deepEqual(await page.sent(), [])

      await ask('broke')
      assert.match((await page.read(starting)) ?? '', /Adds funds first/)
      await page.shoot('new-broke')
      await page.tap(start)
      await page.started(question)
      await page.topup('20')

      await ask('uncounted')
      await page.tap(start)
      assert.ok(await shows('status', /Paid\. Not counted yet/))
      assert.ok(await page.evaluate(page.has(go('Count it again'))))
      await page.started(question)

      await ask('reject')
      await page.tap(start)
      assert.ok(
        await shows('alert', /Paid, but Swarms didn't count it/),
        'a refused start says so: ' + viewport + ' ' + (await page.evaluate<string>('location.pathname')) + ' ' + (await page.told()),
      )
      await page.tap(go('Open your swarm'))
      await page.receipt()
      await page.shoot('new-refused')
      assert.equal(await page.evaluate('window.__cheers'), 0)
      assert.deepEqual(page.errors, [])
    } finally {
      await page.close()
    }
  }
})

test('a declined Add funds from the account menu says so and changes nothing', async () => {
  for (const viewport of ['desktop', 'phone'] as const) {
    const page = await browse(viewport)
    try {
      await page.open(grove + '?fixture&amount=5&scene=in,broke,deny')
      await page.drawer(true)
      await page.tap(account)
      const item = go('Add funds')
      await page.tap(yours, item)
      assert.ok(await page.until(page.has(yours, { name: /^Cancelled/, role: 'alert' })), 'a declined top-up says it was cancelled')
      assert.match((await page.read(yours)) ?? '', /\$0\.00/, 'the wallet holds what it held')
      assert.ok(await page.evaluate(`!(${page.all(yours, item)})[0].disabled`), 'Add funds can be tried again')
      await page.shoot('fund-declined')
      await page.closeAccount()
      assert.equal(await page.evaluate('window.__cheers'), 0)
      assert.deepEqual(page.errors, [])
    } finally {
      await page.close()
    }
  }
})

test('an agent swarm reports a cancellation, tops up a short balance and links a refused transfer', async () => {
  for (const viewport of ['desktop', 'phone'] as const) {
    const page = await browse(viewport)

    try {
      await page.open(agent + '?fixture&amount=5&scene=in,open,deny')
      const before = await page.raised()
      await page.back()
      await page.twice(riding, pay)
      assert.ok(await page.until(`(${page.all(riding, { name: /^Cancelled/, role: 'status' })}).length > 0`), 'a cancel says so')
      assert.ok(await page.evaluate(`!(${page.all(riding, pay)})[0].disabled`))
      assert.equal(await page.raised(), before, 'a cancel adds nothing')

      await page.open(agent + '?fixture&amount=5&scene=in,open,broke')
      await page.back()
      assert.match((await page.read(riding)) ?? '', /Adds funds first/)
      await page.tap(riding, pay)
      await page.funded('5')
      await page.topup('20')

      await page.open(agent + '?fixture&amount=5&scene=in,open,reject')
      const held = await page.raised()
      await page.back()
      await page.tap(riding, pay)
      assert.ok(await page.until(page.has(riding, { name: /Sent, but Swarms didn't count it/, role: 'alert' })))
      await page.receipt()
      assert.equal(await page.raised(), held, 'a refusal adds nothing')
      await page.shoot('agent-refused')
      assert.equal(await page.evaluate('window.__cheers'), 0)
      assert.deepEqual(page.errors, [])
    } finally {
      await page.close()
    }
  }
})

test('a research brief nickname page starts its swarm in one go and stays at its address', async () => {
  for (const viewport of ['desktop', 'phone'] as const) {
    const page = await browse(viewport)
    try {
      await page.open('/pq-signatures?fixture&scene=in')
      const title = 'Better post-quantum signatures'
      assert.equal(await page.evaluate(`(${page.all(problem)})[0].value`), title)
      await page.type('5', amount)
      assert.ok(await page.until(page.has(start)), 'the name is the question, so it can start at once')
      await page.shoot('nickname')
      await page.tap(start)
      await page.started(title)
      assert.equal(await page.evaluate('location.pathname'), '/swarms/pq-signatures')
      assert.deepEqual(page.errors, [])
    } finally {
      await page.close()
    }
  }
})

async function remember(page: Awaited<ReturnType<typeof browse>>, owed?: unknown) {
  await page.evaluate(
    `localStorage.setItem('swarms.session', ${JSON.stringify(JSON.stringify({ address: ana.address, token: ana.token }))})${owed ? `; localStorage.setItem('swarms.owed', ${JSON.stringify(JSON.stringify([owed]))})` : ''}`,
  )
}

test('on the mock gateway, an owed ride waits out a network drop and resumes after a reload, counted once', async () => {
  const made = await ana.call<{ id: string }>('POST', '/v1/swarms', {
    form: 'tree',
    goal: 'Check that owed rides resume, on mocks.',
    template: 'cheap',
    title: 'Owed rides (e2e)',
  })
  assert.ok(made.status === 201 || made.status === 200, JSON.stringify(made.body))
  const id = made.body.id
  const pledged = async () =>
    (await dev.call<{ nodes: { id: string; money: { pledged: string } }[] }>('GET', `/v1/swarms/${id}/tree`)).body.nodes.find((node) => node.id === 'root')
      ?.money.pledged
  const owe = (amount: string) => {
    const paid = ana.pay(id, amount, 'n:root')
    return { amount: amount + '.000000', hash: paid.hash, node: 'root', note: '', swarm: id }
  }

  const desk = await browse('desktop')
  try {
    await desk.chrome.send('Network.setBlockedURLs', { urls: ['*/contributions*'] })
    await desk.open('/docs', false)
    await remember(desk, owe('3'))
    await desk.open(`/s/${id}`)
    assert.ok(await desk.until('/Sent. Not counted yet/.test(document.body.textContent)'), 'a dropped network leaves the ride owed and says so')
    assert.equal(await pledged(), '0.000000')
    await desk.shoot('owed-offline')
    await desk.chrome.send('Network.setBlockedURLs', { urls: [] })
    assert.ok(await desk.until(desk.has(cheer), 40_000), 'the owed ride is counted once the network is back')
    await sleep(1500)
    assert.equal(await pledged(), '3.000000')
    assert.equal(await desk.evaluate('window.__cheers'), 1)
    assert.equal(await desk.evaluate('localStorage.getItem("swarms.owed")'), '[]')
    assert.deepEqual(desk.errors, [])
  } finally {
    await desk.close()
  }

  const phone = await browse('phone')
  try {
    await phone.chrome.send('Network.setBlockedURLs', { urls: ['*/contributions*'] })
    await phone.open('/docs', false)
    await remember(phone, owe('2'))
    await phone.chrome.send('Network.setBlockedURLs', { urls: [] })
    await phone.open(`/s/${id}`)
    assert.ok(await phone.until(phone.has(cheer), 20_000), 'a reload resumes the owed ride on a phone, where no ride sheet is open')
    await sleep(1500)
    assert.equal(await pledged(), '5.000000')
    assert.equal(await phone.evaluate('window.__cheers'), 1)
    assert.equal(await phone.evaluate('localStorage.getItem("swarms.owed")'), '[]')
    await phone.evaluate('location.reload()')
    await sleep(3000)
    assert.equal(await pledged(), '5.000000', 'a second reload counts nothing twice')
  } finally {
    await phone.close()
  }
})

test('on the mock gateway, a rider attaches credentials and lends their account to a swarm, then takes it back', async () => {
  const made = await ana.call<{ id: string }>('POST', '/v1/swarms', {
    goal: 'Check that a rider runs a swarm on their own AI, on mocks.',
    template: 'cheap',
    title: 'Own AI (e2e)',
  })
  assert.ok(made.status === 201 || made.status === 200, JSON.stringify(made.body))
  const id = made.body.id
  const page = await browse('desktop')
  try {
    await page.open('/docs', false)
    await remember(page)
    await page.open('/me/ai')
    const attach = async (provider: string, key: string) => {
      const result = await ana.call<{ keys: { provider: string; hint: string }[] }>('PUT', '/v1/me/ai/keys/' + provider, { key })
      assert.equal(result.status, 200)
      assert.equal(result.body.keys.find((entry) => entry.provider === provider)?.hint, key.slice(-4))
      assert.equal(JSON.stringify(result.body).includes(key), false, 'the credential is never returned')
    }
    const bad = await ana.call<{ detail: string }>('PUT', '/v1/me/ai/keys/anthropic', { key: 'bad-key' })
    assert.equal(bad.status, 400)
    assert.match(bad.body.detail, /refused/)
    await page.shoot('own-ai')
    const roster: Spec = { role: 'region', name: 'Riders and connected resources' }
    const lend = go('Lend your account')
    const sheet: Spec = { role: 'dialog', name: 'Lend your account' }
    const lenders = async () => ((await dev.call<{ lenders?: string[] }>('GET', `/v1/swarms/${id}`)).body.lenders ?? []).map((address) => address.toLowerCase())
    await page.open(`/s/${id}/riders`)
    await page.tap(roster, lend)
    assert.ok(await page.until(page.has(sheet, { role: 'heading', name: 'Connect an AI account first' })), 'lending without access asks for a plan')
    assert.ok(await page.evaluate(page.has(sheet, go('Connect ChatGPT'))))
    assert.ok(await page.evaluate(page.has(sheet, go('Use Claude instead'))))
    assert.deepEqual(await lenders(), [])
    await page.shoot('own-ai-codex')
    await page.tap(sheet, go('Close'))
    await attach('anthropic', 'sk-ant-mock-1234')
    await attach('openai', 'sk-proj-mock-5678')
    await page.open('/me/ai')
    assert.equal(await page.evaluate('/sk-ant-mock|sk-proj-mock/.test(document.body.innerHTML)'), false)
    await page.open(`/s/${id}/riders`)
    await page.tap(roster, lend)
    assert.ok(
      await page.until(page.has(sheet, { role: 'heading', name: 'Your account now runs this swarm.' })),
      'a rider runs it on their AI: ' + (await page.told(sheet)),
    )
    assert.ok(await page.until(page.has(roster, go('Take your account back'))))
    assert.deepEqual(await lenders(), [ana.address])
    await page.shoot('own-ai-on')
    await page.tap(sheet, go('Take it back'))
    assert.ok(await page.until(page.has({ role: 'dialog' }, { role: 'heading', name: 'Your account is yours again.' })), 'the rider hands it back')
    assert.ok(await page.until(page.has(roster, lend)))
    assert.deepEqual(await lenders(), [])
    const tree = await ana.call<{ id: string }>('POST', '/v1/swarms', {
      form: 'tree',
      goal: 'A tree swarm, whose items run on its own money.',
      template: 'cheap',
      title: 'Own AI tree (e2e)',
    })
    const refused = await ana.call<{ detail: string }>('POST', `/v1/swarms/${tree.body.id}/ai`, { on: true })
    assert.equal(refused.status, 409, "a tree swarm cannot claim to run on a rider's AI, since its items never take credentials")
    assert.deepEqual(page.errors, [])
  } finally {
    await page.close()
  }
})
