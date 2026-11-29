// shelf: what's actually on the servers.
// POST {}                 -> { items: [...] }  newest first, movies + shows from Jellyfin, albums from Navidrome
//                            needs a signed-in user
// GET  ?art=<signed id>   -> image bytes (Navidrome cover art, proxied so credentials stay server-side)
//                            needs an id signed by the POST above

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const JELLYFIN_URL = (Deno.env.get('JELLYFIN_URL') ?? '').replace(/\/$/, '')
const JELLYFIN_KEY = Deno.env.get('JELLYFIN_KEY') ?? ''
const NAVIDROME_URL = (Deno.env.get('NAVIDROME_URL') ?? '').replace(/\/$/, '')
const NAVIDROME_USER = Deno.env.get('NAVIDROME_USER') ?? ''
const NAVIDROME_PASS = Deno.env.get('NAVIDROME_PASS') ?? ''

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const hex = (s: string) => Array.from(new TextEncoder().encode(s)).map((b) => b.toString(16).padStart(2, '0')).join('')
const jellyfinHeaders = {
  Authorization: `MediaBrowser Token="${JELLYFIN_KEY}", Client="MovieNight", Device="edge", DeviceId="movienight", Version="1.0"`,
}

function subsonicUrl(path: string, params: Record<string, string>) {
  const u = new URL(`${NAVIDROME_URL}/rest/${path}`)
  u.searchParams.set('u', NAVIDROME_USER)
  u.searchParams.set('p', 'enc:' + hex(NAVIDROME_PASS))
  u.searchParams.set('v', '1.16.1')
  u.searchParams.set('c', 'movienight')
  u.searchParams.set('f', 'json')
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  return u
}

async function jellyfinItems() {
  if (!JELLYFIN_URL || !JELLYFIN_KEY) return []
  const u = `${JELLYFIN_URL}/Users/${Deno.env.get('JELLYFIN_USER_ID')}/Items?IncludeItemTypes=Movie,Series&Recursive=true&SortBy=DateCreated&SortOrder=Descending&Limit=500&Fields=DateCreated,ProductionYear,ProviderIds,Overview,UserData`
  const r = await fetch(u, { headers: jellyfinHeaders })
  if (!r.ok) return []
  const data = await r.json()
  return (data.Items ?? []).map((i: any) => ({
    key: `jf:${i.Id}`,
    type: i.Type === 'Series' ? 'show' : 'movie',
    title: i.Name,
    year: i.ProductionYear ?? null,
    artist: null,
    poster_url: i.ImageTags?.Primary ? `${JELLYFIN_URL}/Items/${i.Id}/Images/Primary?maxHeight=450&tag=${i.ImageTags.Primary}` : null,
    play_url: `${JELLYFIN_URL}/web/index.html#/details?id=${i.Id}`,
    added_at: i.DateCreated ?? null,
    external_id: i.ProviderIds?.Tmdb ?? null,
    library_item_id: i.Id,
    // per-user watched flag (the query is scoped to brandon's jellyfin user, so this is "has anyone here watched it")
    played: !!i.UserData?.Played,
  }))
}

async function navidromeAlbums() {
  if (!NAVIDROME_URL || !NAVIDROME_USER) return []
  const r = await fetch(subsonicUrl('getAlbumList2', { type: 'newest', size: '500' }))
  if (!r.ok) return []
  const data = await r.json()
  const albums = data?.['subsonic-response']?.albumList2?.album ?? []
  return Promise.all(albums.map(async (a: any) => ({
    key: `nd:${a.id}`,
    type: 'album',
    title: a.name,
    year: a.year ?? null,
    artist: a.artist ?? null,
    poster_url: `art:${await signArt(a.id)}`, // signed; the app turns this into a URL on this function
    play_url: `${NAVIDROME_URL}/app/#/album/${a.id}/show`,
    added_at: a.created ?? null,
    external_id: a.musicBrainzId ?? null,
    library_item_id: a.id,
    played: null,
  })))
}

// The gateway runs with VERIFY_JWT off and the anon key ships in the app bundle, so the function checks for a
// signed-in user itself: ask GoTrue who the bearer token belongs to (same check as the kitchen's write-up).
// The anon and service-role keys have no user behind them and are refused. Anonymous sign-ins are refused too.
async function getUser(req: Request) {
  const auth = req.headers.get('authorization') ?? ''
  if (!/^bearer\s+\S+$/i.test(auth)) return null
  const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/user`, {
    headers: { authorization: auth, apikey: Deno.env.get('SUPABASE_ANON_KEY') ?? '' },
  })
  if (!r.ok) return null
  const user = await r.json()
  return user?.id && user.role === 'authenticated' && user.is_anonymous !== true ? user : null
}

// Cover art is loaded by <img>, which can't send a token. So the signed-in POST hands out album ids with an expiry
// and a signature on them (<id>~<expiry>~<signature>), and the GET only answers one of those. The key is derived from
// the service key, so there's no extra secret to manage, and without one nothing is signed and nothing verifies.
const DAY = 24 * 3600
const encoder = new TextEncoder()
let artKeyPromise: Promise<CryptoKey> | null = null
function artKey() {
  return (artKeyPromise ??= (async () => {
    const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    if (!secret) throw new Error('no art signing key')
    const alg = { name: 'HMAC', hash: 'SHA-256' }
    const base = await crypto.subtle.importKey('raw', encoder.encode(secret), alg, false, ['sign'])
    const derived = await crypto.subtle.sign('HMAC', base, encoder.encode('movie-night shelf art v1'))
    return crypto.subtle.importKey('raw', derived, alg, false, ['sign', 'verify'])
  })())
}

async function signArt(id: string) {
  // good for one to two days, and the same all day so the browser can reuse what it already has
  const exp = (Math.floor(Date.now() / 1000 / DAY) + 2) * DAY
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await artKey(), encoder.encode(`${id}~${exp}`)))
  return `${id}~${exp}~${Array.from(sig).map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

// the album id if the signature is ours and hasn't expired, else null
async function verifyArt(signed: string) {
  const m = /^(.+)~(\d{1,12})~([0-9a-f]{64})$/.exec(signed)
  if (!m || Number(m[2]) * 1000 <= Date.now()) return null
  const sig = Uint8Array.from(m[3].match(/../g)!, (h) => parseInt(h, 16))
  const ok = await crypto.subtle.verify('HMAC', await artKey(), sig, encoder.encode(`${m[1]}~${m[2]}`))
  return ok ? m[1] : null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const url = new URL(req.url)

  // cover art proxy
  const art = url.searchParams.get('art')
  if (req.method === 'GET' && art) {
    const id = await verifyArt(art).catch(() => null)
    if (!id) return json({ error: 'not signed in' }, 401)
    const r = await fetch(subsonicUrl('getCoverArt', { id, size: '450' }))
    if (!r.ok) return new Response('no art', { status: 404, headers: cors })
    return new Response(r.body, {
      headers: { ...cors, 'Content-Type': r.headers.get('Content-Type') ?? 'image/jpeg', 'Cache-Control': 'private, max-age=86400' },
    })
  }

  try {
    if (!(await getUser(req))) return json({ error: 'not signed in' }, 401)

    const [jf, nd] = await Promise.all([jellyfinItems(), navidromeAlbums()])
    const items = [...jf, ...nd].sort((a, b) => (b.added_at ?? '').localeCompare(a.added_at ?? ''))
    return json({ items })
  } catch (e) {
    return json({ error: String(e) }, 500)
  }
})
