// Harness entry: the real App and the real stylesheet, on fixture data, with a frozen clock and a scene driver.
// URL knobs: ?scene=<name>  plus the data knobs in mock-supabase.js (as, shelf, rows, details, lookup, scan).
import data from '../fixture/data.json'

const P = new URLSearchParams(location.search)
const scene = P.get('scene') || 'feed'

// freeze "now" at capture time (time still moves forward from there, so timers behave)
const NOW = new Date(P.get('now') || data.captured_at).getTime()
const t0 = performance.now()
const RealDate = Date
class FrozenDate extends RealDate {
  constructor(...a) { super(...(a.length ? a : [NOW + (performance.now() - t0)])) }
  static now() { return NOW + (performance.now() - t0) }
}
globalThis.Date = FrozenDate

// the house lights dim once per session; shots skip it unless a scene asks (?lights=1)
if (P.get('lights') !== '1') sessionStorage.setItem('movie-night:house-lights', 'harness')

// what "since you were last here" compares against: 3 days back shows the greeting, now shows nothing new
const SEEN_KEY = 'movie-night:reel-seen'
const SCENES = window.__SCENES = {}
const DAY = 864e5
// seen=now (nothing new), seen=<n>d (n days ago), seen=never (a phone that has never been here: every arrival
// of the last week is new, the longest greeting there can be). default 3 days
const seen = P.get('seen') || '3d'
if (seen === 'never') localStorage.removeItem(SEEN_KEY)
else localStorage.setItem(SEEN_KEY, new RealDate(NOW - (seen === 'now' ? 0 : parseInt(seen, 10) * DAY)).toISOString())

// ---- HARD RULE: the harness never presses anything that changes or removes data ----
// sure?, take it off the list, imported, sign out, delete: the driver refuses to click them, and a capture-phase
// listener swallows any click that lands on one anyway and fails the shot. "nevermind" is allowed: it writes nothing,
// it only opens the confirm. inside a tray or the sheet's foot, everything but "nevermind" and "keep it" is forbidden
// (that covers "try again", which re-runs a scan). four layers hold this (see design/README.md): this one, the stub
// client refusing and recording every write, the shooters failing any run with a recorded write, and the browser
// failing any non-GET request that leaves the page.
const FORBIDDEN = /\b(sure\?|take it off|imported|sign out|delete|withdraw|remove)\b/i
const forbidden = (el) => {
  const b = el?.closest?.('button, a, [role="button"]')
  if (!b) return false
  if (b.closest('.stub-tray, .sheet-actions')) return !/^\s*(nevermind|keep it)\s*$/i.test(b.textContent)
  return FORBIDDEN.test(b.textContent) || b.matches('.pull, .foot *')
}
let violation = null
document.addEventListener('click', (e) => {
  if (!forbidden(e.target)) return
  e.preventDefault(); e.stopImmediatePropagation()
  violation ||= `clicked a forbidden control: "${e.target.closest('button, a').textContent.trim()}"`
}, true)

// ---- tiny driver ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function find(test, ms = 8000) {
  const end = performance.now() + ms
  while (performance.now() < end) {
    const el = test()
    if (el) return el
    await sleep(50)
  }
  throw new Error('harness: timed out waiting')
}
const q = (sel) => document.querySelector(sel)
const byText = (sel, text) => [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().toLowerCase().includes(text.toLowerCase()))
async function click(sel, text) {
  const el = await find(() => (text ? byText(sel, text) : q(sel)))
  if (forbidden(el)) throw new Error(`harness refuses to click "${el.textContent.trim()}": it changes or removes data`)
  el.click()
}
async function type(sel, value) {
  const el = await find(() => q(sel))
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
// loaded means the shelf has answered: its list, or a final hint (not "checking the shelf")
const loaded = async () => {
  await find(() => q('.shelf-row:not(.skeleton)') || q('.shelf-block .case-plaque') || q('.shelf-none'))
  await find(() => q('.line .stub-row:not(.skeleton)') || q('.ghost-stub') || q('.line-block .case-plaque'))
}
// the greeting only shows when something landed since the last visit; dismiss it if it's there
const dismissGreeting = async () => {
  await loaded()
  // the greeting mounts a beat after the shelf answers; give it up to 1.5s (seen=now never gets one)
  if (P.get('seen') !== 'now') await find(() => q('.greet .greet-foot .primary, .greet .primary'), 1500).catch(() => null)
  const b = q('.greet .greet-foot .primary') || q('.greet .primary')
  if (b) { b.click(); await sleep(150) }
}


// each scene: what to do after mount. `shot` is 'full' (the whole page) or 'view' (just the viewport)
Object.assign(SCENES, {
  'signin':          { shot: 'view', run: async () => { await find(() => q('.signin form')) } },
  'feed':            { shot: 'full', run: async () => { await dismissGreeting(); await loaded() } },
  'feed-quiet':      { shot: 'full', run: async () => { await loaded() } },
  'scrolled':        { shot: 'view', run: async () => { await dismissGreeting(); await loaded(); scrollTo(0, 1400); await sleep(500) } },
  'greeting':        { shot: 'view', run: async () => { await find(() => q('.greet')) } },
  // run by shoot.mjs before every set: each guard has to stop a forbidden action or nothing gets shot
  'selftest':        { shot: 'view', run: async () => {
    await dismissGreeting(); await loaded()
    let refused = false
    await click('.line .stub-more'); await find(() => q('.stub-tray'))
    await click('.stub-tray button', 'nevermind')              // allowed: it only opens the confirm
    await find(() => byText('.stub-tray button', 'sure?'))
    try { await click('.stub-tray button', 'sure?') } catch { refused = true }
    if (!refused) throw new Error('selftest: driver pressed sure?')
    byText('.stub-tray button', 'sure?').click()               // straight past the driver: the listener must eat it
    await sleep(150)
    if (!violation || !byText('.stub-tray button', 'sure?') || q('.stub-row.leaving-pulled')) throw new Error('selftest: click listener let sure? through')
    violation = null
    // the stub client: every write throws and is recorded (the shooters then fail the run on the record)
    const { supabase } = await import('./mock-supabase.js')
    const writes = [
      () => supabase.from('media_requests').insert({}), () => supabase.from('media_requests').update({}),
      () => supabase.from('media_requests').delete(), () => supabase.functions.invoke('library-scan', { body: {} }),
      () => supabase.auth.signOut(),
    ]
    for (const f of writes) {
      let threw = false
      try { await f() } catch { threw = true }
      if (!threw) throw new Error('selftest: stub client allowed a write')
    }
    if (window.__writes.length !== writes.length) throw new Error(`selftest: ${window.__writes.length} writes recorded, expected ${writes.length}`)
    // the browser: a write to the database and a call to a writing function must both be failed before they're sent
    // (192.0.2.1 is a documentation address that goes nowhere even if they weren't; not a browser-banned port, so
    // every engine's router sees them). the shooters count exactly two blocked writes
    await fetch('http://192.0.2.1/rest/v1/media_requests', { method: 'POST', body: '{}' }).catch(() => {})
    await fetch('http://192.0.2.1/functions/v1/library-scan', { method: 'POST', body: '{}' }).catch(() => {})
  } },
  // keyboard focus, no clicks: the ring on paper (a shelf play link) and on night (the request button)
  'focus-paper':     { shot: 'view', run: async () => { await dismissGreeting(); const a = await find(() => q('.shelf .shelf-play')); a.focus({ focusVisible: true }); scrollToBlock('the shelf') } },
  'focus-night':     { shot: 'view', run: async () => { await dismissGreeting(); (await find(() => q('.fab'))).focus({ focusVisible: true }) } },
  // desktop sidebar: scroll well down, then check the rule. a stuck sidebar must end above the request button's
  // clearance; one that doesn't fit must not be sticky. "see all" only shows more rows, so it's safe to press.
  'sidebar':         { shot: 'view', run: () => sidebar(false, 1600) },
  'sidebar-full':    { shot: 'view', run: () => sidebar(true, 1600) },
  'sidebar-full-top':{ shot: 'view', run: () => sidebar(true, 520) },
  'sidebar-page':    { shot: 'full', run: () => sidebar(true, 0) },
  // the house lights, caught partway through the dim
  'lights':          { shot: 'view', settle: 0, run: async () => { await find(() => q('.room.house-lights')); await sleep(450) } },
  // the line. "..." only opens a tray and "see all" only shows more rows, so both are safe to press
  'tray-open':       { shot: 'view', run: async () => { await dismissGreeting(); await click('.line .stub-more'); await find(() => q('.stub-tray')); scrollToBlock('the line'); await sleep(500) } },
  'line-loading':    { shot: 'view', run: async () => { await find(() => q('.line .stub-row.skeleton')); scrollToBlock('the line'); await sleep(300) } },
  'line-error':      { shot: 'view', run: async () => { await find(() => byText('.line-block .case-plaque p', "couldn't load")); scrollToBlock('the line'); await sleep(300) } },
  'line-empty':      { shot: 'view', run: async () => { await find(() => q('.ghost-stub')); scrollToBlock('the line'); await sleep(300) } },
  // the desktop sidebar with both columns full: open the tray on its very last stub and prove both buttons
  // can be reached (on screen, and not under the slim sign or the request button), and a stuck sidebar still fits
  'tray-last':       { shot: 'view', run: async () => {
    await dismissGreeting(); await loaded()
    const seeAll = () => [...document.querySelectorAll('.line-col .link.more')].filter((b) => /see all/.test(b.textContent)).length
    while (P.get('expand') !== '0' && seeAll()) { const n = seeAll(); await click('.line-col .link.more', 'see all'); await find(() => seeAll() < n || null) }
    await sleep(400) // let the resize observer settle after "see all" before sampling
    const stuckBefore = getComputedStyle(q('.line-block')).position === 'sticky'
    const mores = [...document.querySelectorAll('.line .stub-more')]
    const last = mores[mores.length - 1]
    last.scrollIntoView({ block: 'center' }); await sleep(500)
    last.click(); await find(() => q('.stub-tray')); await sleep(1100)
    const sec = q('.line-block')
    const stuck = getComputedStyle(sec).position === 'sticky'
    if (stuck && sec.getBoundingClientRect().bottom > innerHeight - 88 + 1) throw new Error('sidebar is still sticky with the tray open, and cut off')
    const buttons = [...document.querySelectorAll('.stub-tray button')]
    if (buttons.length < 2) throw new Error('tray has fewer than two buttons')
    for (const b of buttons) {
      const r = b.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (r.top < 0 || r.bottom > innerHeight || !(hit === b || b.contains(hit))) throw new Error(`tray button "${b.textContent}" is not reachable (${Math.round(r.top)}..${Math.round(r.bottom)} in ${innerHeight}, under ${hit?.className})`)
    }
    window.__note = `sidebar ${stuckBefore ? 'stuck' : 'scrolling'} before, ${stuck ? 'stuck' : 'scrolling'} with the tray open (${Math.round(sec.getBoundingClientRect().height)}px tall, viewport ${innerHeight}px); both tray buttons on screen and uncovered`
  } },
  'stubs':           { shot: 'full', run: async () => { await find(() => document.querySelectorAll('.stub-row').length > 8 || null); await sleep(600) } },
  'shelf':           { shot: 'view', run: async () => { await dismissGreeting(); scrollToBlock('the shelf'); await sleep(300) } },
  'shelf-search':    { shot: 'view', run: async () => { await dismissGreeting(); await type('.shelf-search input', 'nas'); await sleep(200); scrollToBlock('the shelf'); await sleep(300) } },
  'shelf-albums':    { shot: 'view', run: async () => { await dismissGreeting(); await shelfFilter('albums'); scrollToBlock('the shelf'); await sleep(500) } },
  'shelf-empty-filter': { shot: 'view', run: async () => { await dismissGreeting(); await shelfFilter('shows'); await find(() => q('.shelf-none')); scrollToBlock('the shelf'); await sleep(300) } },
  'shelf-more':      { shot: 'full', run: async () => { await dismissGreeting(); await click('.shelf-actions .btn', 'more'); await find(() => document.querySelectorAll('.shelf-row').length > 20 || null); await sleep(400) } },
  // scroll to a named day heading (?day=sep 17)
  'shelf-day':       { shot: 'view', run: async () => {
    await dismissGreeting()
    const want = P.get('day')
    const more = () => byText('.shelf-actions .btn', 'more')
    let head = null
    while (!(head = byText('.shelf-day-head', want)) && more()) { more().click(); await sleep(250) }
    if (!head) throw new Error(`no day heading "${want}"`)
    window.__note = `heading reads "${head.querySelector('span').textContent}"`
    head.scrollIntoView({ block: 'center' }); await sleep(400)
  } },
  // time zone fixture (late=1): which day does a 9:30 pm eastern arrival land under? it must be the device's local day
  'shelf-late':      { shot: 'view', run: async () => {
    await dismissGreeting()
    const title = window.__harness.lateTitle
    const row = await find(() => [...document.querySelectorAll('.shelf .shelf-row')].find((r) => r.querySelector('.shelf-title')?.textContent === title))
    const day = row.closest('.shelf-day')
    const label = day.querySelector('.shelf-day-head span').textContent
    const local = new Date('2026-09-22T01:30:00Z')
    const expected = local.toLocaleDateString(undefined, { weekday: 'long' }).toLowerCase()
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (label !== expected && !(tz === 'UTC' && label === 'yesterday')) throw new Error(`"${title}" landed under "${label}", expected "${expected}" in ${tz}`)
    window.__note = `"${title}", added 9:30 pm eastern on monday sep 21 (01:30 utc tuesday): lands under "${label}" with the device in ${tz}`
    day.scrollIntoView({ block: 'center' }); await sleep(400)
  } },
  'shelf-loading':   { shot: 'view', run: async () => { await find(() => q('.shelf-row.skeleton')); scrollToBlock('the shelf'); await sleep(300) } },
  'shelf-failed':    { shot: 'view', run: async () => { await find(() => q('.shelf-block .case-plaque.error')); scrollToBlock('the shelf'); await sleep(300) } },
  'shelf-empty':     { shot: 'view', run: async () => { await find(() => q('.shelf-block .case-plaque.empty')); scrollToBlock('the shelf'); await sleep(300) } },
  // d5: the sheet for a movie, a show and an album, opened from the line and from the shelf
  'sheet-movie-shelf': { shot: 'view', run: async () => { await openFromShelf('Creed II'); await settleSheet() } },
  'sheet-movie-line':  { shot: 'view', run: async () => { await openFromLine('The Vow'); await settleSheet() } },
  'sheet-show-shelf':  { shot: 'view', run: async () => { await openFromShelf("Grey's Anatomy", 'shows'); await settleSheet() } },
  'sheet-show-line':   { shot: 'view', run: async () => { await openFromLine('One Tree Hill'); await settleSheet() } },
  'sheet-album-shelf': { shot: 'view', run: async () => { await openFromShelf('The Miseducation of Lauryn Hill', 'albums'); await settleSheet() } },
  'sheet-album-plain': { shot: 'view', run: async () => { await openFromShelf('Illmatic', 'albums'); await settleSheet() } },
  'sheet-album-line':  { shot: 'view', run: async () => { await openFromLine('The Miseducation of Lauryn Hill'); await settleSheet() } },
  'sheet-loading':     { shot: 'view', run: async () => { await openFromShelf('Creed II'); await find(() => q('.sheet-skeleton')); await sleep(300) } },
  'sheet-failed':      { shot: 'view', run: async () => { await openFromShelf('Creed II'); await find(() => q('.sheet-plaque')); await sleep(300) } },
  // the sheet scrolled to its foot, to show the tracklist end and the pinned actions
  'sheet-album-end':   { shot: 'view', run: async () => { await openFromShelf('The Miseducation of Lauryn Hill', 'albums'); await settleSheet(); const sh = q('.sheet'); sh.scrollTop = sh.scrollHeight; await sleep(400) } },
  // the confirm, in the sheet's foot and in the line's tray: opened, left alone for five seconds, measured, backed out
  // of with "keep it", then opened again for the picture. "sure?" is never pressed
  'sheet-confirm':     { shot: 'view', run: () => confirmCheck('.sheet-actions', () => openFromLine('One Tree Hill')) },
  'tray-confirm':      { shot: 'view', run: () => confirmCheck('.stub-tray', async () => { await dismissGreeting(); await loaded(); await click('.line .stub-more'); await find(() => q('.stub-tray')); scrollToBlock('the line') }) },
  'line':        { shot: 'view', run: async () => { await dismissGreeting(); await loaded(); scrollToBlock('the line'); await sleep(300) } },
  'form-empty':      { shot: 'view', run: async () => { await dismissGreeting(); await click('.fab'); scrollTo(0, 0) } },
  'form-results':    { shot: 'view', run: async () => { await dismissGreeting(); await click('.fab'); await type('.stub-form input', 'the notebook'); await find(() => q('.results:not(.skeleton) li')); await sleep(700) } },
  'form-owned':      { shot: 'view', run: async () => { await dismissGreeting(); await click('.fab'); await type('.stub-form input', data.owned_query); await find(() => q('.owned')); await sleep(700) } },
  'form-album':      { shot: 'view', run: async () => { await dismissGreeting(); await click('.fab'); await click('.picking .chip', 'album'); await type('.stub-form input', 'continuum'); await find(() => q('.results:not(.skeleton) li')); await sleep(700) } },
  'form-nomatch':    { shot: 'view', run: async () => { await dismissGreeting(); await click('.fab'); await type('.stub-form input', 'qxzv plorb'); await find(() => byText('.stub-form .hint', 'no matches')) } },
  'form-loading':    { shot: 'view', run: async () => { await dismissGreeting(); await click('.fab'); await type('.stub-form input', 'the notebook'); await find(() => q('.results.skeleton')) } },
  'shelf-nomatch':   { shot: 'view', run: async () => { await dismissGreeting(); await type('.shelf-search input', 'qxzv plorb'); await find(() => q('.shelf-none')); scrollToBlock('the shelf'); await sleep(300) } },
  'arrival-toast':   { shot: 'view', run: async () => { await dismissGreeting(); await loaded(); await window.__harness.arrive(); await find(() => q('.reel-toast')); await sleep(600) } },
  'loading':         { shot: 'full', run: async () => { await find(() => q('.shelf-row.skeleton')) } },
  'empty':           { shot: 'full', run: async () => { await find(() => byText('.case-plaque p', 'nothing on the servers')) } },
  'shelf-error':     { shot: 'full', run: async () => { await find(() => byText('.case-plaque.error p', "couldn't reach")) } },
  // now showing
  'cases':           { shot: 'full', run: async () => { await find(() => document.querySelectorAll('.case').length > 6 || null); await sleep(800) } },
  'rail-all':        { shot: 'full', run: async () => { await dismissGreeting(); await click('.sec-link', 'all '); await find(() => q('.cases.wall')); await sleep(600) } },
  'case-focus':      { shot: 'view', run: async () => { await dismissGreeting(); (await find(() => q('.cases .case'))).focus({ focusVisible: true }); scrollToBlock('now showing'); await sleep(300) } },
  // the shooter moves the mouse onto the lead case (no click) before it takes the picture
  'case-hover':      { shot: 'view', run: async () => { await dismissGreeting(); scrollToBlock('now showing'); await sleep(300); const r = (await find(() => q('.cases li.lead .case-glass'))).getBoundingClientRect(); window.__hover = { x: r.left + r.width / 2, y: r.top + r.height / 2 } } },
  // a poster that fails to load, the lead's among them: the real failure, simulated by pointing two images nowhere
  'posters-broken':  { shot: 'view', run: async () => {
    await dismissGreeting()
    const imgs = await find(() => { const l = document.querySelectorAll('.cases .case-mat img'); return l.length > 3 ? l : null })
    for (const img of [imgs[0], imgs[2]]) { img.removeAttribute('srcset'); img.src = 'http://127.0.0.1:9/broken.jpg' }
    await find(() => document.querySelectorAll('.cases .title-card').length >= 2 || null)
    scrollToBlock('now showing'); await sleep(400)
  } },
})
async function sidebar(expand, y) {
  await dismissGreeting(); await loaded()
  // expand every column, waiting for each to open before the next, so the measured height is the full one
  const seeAll = () => [...document.querySelectorAll('.line-col .link.more')].filter((b) => /see all/.test(b.textContent)).length
  while (expand && seeAll()) { const n = seeAll(); await click('.line-col .link.more', 'see all'); await find(() => seeAll() < n || null) }
  await sleep(300)
  scrollTo(0, y); await sleep(500)
  const el = q('.line-block')
  const r = el.getBoundingClientRect()
  const stuck = getComputedStyle(el).position === 'sticky'
  const room = innerHeight - 88
  if (stuck && r.bottom > room + 1) throw new Error(`sidebar is sticky but cut off: ends at ${Math.round(r.bottom)}, room to ${room}`)
  window.__note = `sidebar ${stuck ? 'sticks' : 'scrolls with the page'}: ${Math.round(r.height)}px tall, viewport ${innerHeight}px`
}

// open a sheet from the line (opening a column's "see all" if the title is below the fold of it)
async function openFromLine(title) {
  await dismissGreeting(); await loaded()
  const seeAll = () => [...document.querySelectorAll('.line-col .link.more')].filter((b) => /see all/.test(b.textContent))
  while (!byText('.line .stub-main', title) && seeAll().length) { seeAll()[0].click(); await sleep(150) }
  const b = await find(() => byText('.line .stub-main', title))
  b.scrollIntoView({ block: 'center' }); await sleep(150)
  await click('.line .stub-main', title)
  await find(() => q('.sheet'))
}
// open a sheet from the shelf, through a tab if given, showing more rows until the title turns up
async function openFromShelf(title, tab) {
  await dismissGreeting(); await loaded()
  if (tab) await shelfFilter(tab)
  const more = () => byText('.shelf-actions .btn', 'more')
  while (!byText('.shelf .shelf-main', title) && more()) { more().click(); await sleep(250) }
  const b = await find(() => byText('.shelf .shelf-main', title))
  b.scrollIntoView({ block: 'center' }); await sleep(150)
  await click('.shelf .shelf-main', title)
  await find(() => q('.sheet'))
}
const settleSheet = async () => { await find(() => q('.sheet-fields, .sheet-plaque')); await sleep(800) }

// wcag contrast of an element's text (or border) against the first opaque background behind it
function contrast(el, prop = 'color') {
  const rgb = (c) => (c.match(/[\d.]+/g) || []).map(Number)
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
  let bg = [255, 255, 255]
  for (let e = prop === 'color' ? el : el.parentElement; e; e = e.parentElement) {
    const c = rgb(getComputedStyle(e).backgroundColor)
    if (c.length >= 3 && (c[3] ?? 1) > 0.95) { bg = c; break }
  }
  const fg = rgb(getComputedStyle(el)[prop === 'color' ? 'color' : 'borderTopColor'])
  const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x)
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100
}
async function confirmCheck(scope, openIt) {
  await openIt()
  const btn = (t) => byText(`${scope} button`, t)
  const nm = await find(() => btn('nevermind'))
  const nmText = contrast(nm), nmBorder = contrast(nm, 'border')
  if (nmText < 4.5) throw new Error(`"nevermind" text contrast ${nmText}:1, needs 4.5`)
  if (nmBorder < 3) throw new Error(`"nevermind" border contrast ${nmBorder}:1, needs 3`)
  await click(`${scope} button`, 'nevermind')
  await find(() => btn('sure?'))
  await sleep(5000)                                          // no timer: it has to still be asking
  const sure = btn('sure?'), keep = btn('keep it')
  if (!sure || !keep) throw new Error('the confirm went away on its own within 5 seconds')
  const report = []
  for (const [name, b] of [['sure?', sure], ['keep it', keep]]) {
    const r = b.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (r.height < 47.5 || r.top < 0 || r.bottom > innerHeight || !(hit === b || b.contains(hit))) throw new Error(`"${name}" is not a reachable 48px target (${Math.round(r.top)}..${Math.round(r.bottom)}, ${Math.round(r.height)}px, under ${hit?.className})`)
    const c = contrast(b)
    if (c < 4.5) throw new Error(`"${name}" text contrast ${c}:1, needs 4.5`)
    report.push(`${name} ${c}:1`)
  }
  await click(`${scope} button`, 'keep it')
  await find(() => (btn('nevermind') && !btn('sure?')) || null)
  await click(`${scope} button`, 'nevermind')               // again, for the picture
  await find(() => btn('sure?')); await sleep(300)
  window.__note = `nevermind ${nmText}:1 (border ${nmBorder}:1); confirm still up after 5s: ${report.join(', ')}; keep it backed out`
}

// the marquee is sticky, so land the block a little below it rather than under it
function scrollToBlock(heading) {
  const b = byText('.block .sec-title', heading).closest('.block')
  scrollTo(0, b.getBoundingClientRect().top + scrollY - 170)
}
async function shelfFilter(label) { await click('.shelf-tab', label); await sleep(150) }

const s = SCENES[scene]
if (!s) throw new Error(`harness: no scene ${scene}`)
window.__shot = s.shot

await import('../../src/index.css')
const { default: App } = scene === 'cases' ? await import('./cases-preview.jsx') : scene === 'stubs' ? await import('./stubs-preview.jsx') : await import('../../src/App.jsx')
const { StrictMode, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
createRoot(document.getElementById('root')).render(createElement(StrictMode, null, createElement(App)))

try {
  await s.run()
  await sleep(s.settle ?? 900) // let entrance animations land
  await document.fonts?.ready
  window.__ready = violation ? 'error: ' + violation : 'ok'
} catch (e) {
  window.__ready = 'error: ' + e.message
}
