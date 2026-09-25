import { useEffect, useRef, useState } from 'react'
import { supabase } from './lib/supabase'
import { sized } from './lib/images'
import { dateShort } from './lib/time'
import { useSlowScan } from './lib/useSlowScan'
import { lastInput } from './lib/modality'

const READY = { movie: 'ready to watch', show: 'ready to watch', album: 'ready to listen' }
const TRAIL = {
  requested: (who) => `${who} asked for it`,
  grabbed: (who) => `${who} grabbed it`,
  imported: (who, r) => READY[r.type],
  watched: (who) => `${who} watched it`,
}
const FOCUSABLE = 'button:not(:disabled), a[href], input, [tabindex]:not([tabindex="-1"])'

// "3:24" + "4:05" ... -> "58:12" (or "1:02:40")
function totalLength(tracks) {
  let s = 0
  for (const t of tracks) { const [m, sec] = (t.length || '').split(':').map(Number); if (!Number.isNaN(m) && !Number.isNaN(sec)) s += m * 60 + sec }
  if (!s) return null
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}

/* the detail sheet, set as the screen: a backdrop lit like a projector beam, the poster on a stub over its edge,
   the facts as ticket fields, the trail as dated stamps, and the actions pinned to the foot.
   no body scroll lock (that pattern trapped an iphone once): the sheet contains its own scroll instead.
   on a phone it can be swiped down to close, but only from its top, so it never fights its own scroll */
export default function Sheet({ row, trail, who, cache, isAdmin, scanning, missed, canPull, pulling, onImported, onAskPull, onKeep, onPull, onClose }) {
  const key = row.external_id ? `${row.type}:${row.external_id}` : null
  const [load, setLoad] = useState({ key: null, failed: false })
  const [attempt, setAttempt] = useState(0)
  const d = key ? cache.current[key] ?? null : null
  const failed = !d && load.key === key && load.failed
  const loading = !!key && !d && !failed

  // details, once per title, kept in the shared cache; a failed answer can be retried
  useEffect(() => {
    if (!key || cache.current[key]) return
    let live = true
    supabase.functions.invoke('details', { body: { type: row.type, external_id: row.external_id } }).then(({ data, error }) => {
      if (!live) return
      if (error || !data || data.error) setLoad({ key, failed: true })
      else { cache.current[key] = data; setLoad({ key, failed: false }) }
    })
    return () => { live = false }
  }, [key, row.type, row.external_id, cache, attempt])
  const retry = () => { setLoad({ key, failed: false }); setAttempt((n) => n + 1) }

  // focus: into the sheet on open, trapped while open; handed back to what opened it only if it was opened from the
  // keyboard (after a tap, focusing the row again leaves it looking pressed on a phone)
  const sheetRef = useRef(null)
  const closeRef = useRef(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])
  useEffect(() => {
    const sheet = sheetRef.current
    const opener = document.activeElement
    const byKeyboard = lastInput() === 'keyboard'
    if (byKeyboard) closeRef.current?.focus({ preventScroll: true })
    else sheetRef.current?.focus({ preventScroll: true })
    const onKey = (e) => { if (e.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (byKeyboard && opener && document.contains(opener)) opener.focus({ preventScroll: true })
      else if (sheet?.contains(document.activeElement)) document.activeElement.blur()
    }
  }, [])
  const trap = (e) => {
    if (e.key !== 'Tab') return
    const f = [...sheetRef.current.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null)
    if (!f.length) return
    const first = f[0], last = f[f.length - 1]
    if (e.shiftKey && (document.activeElement === first || document.activeElement === sheetRef.current)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }

  // swipe down to close (phones, where it's a bottom sheet): only when the sheet is scrolled to its top and the finger
  // moves down; an upward move, or any move while scrolled, is left to the sheet's own scroll
  useEffect(() => {
    const el = sheetRef.current
    if (!el) return
    const phone = matchMedia('(max-width: 719px)')
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    let y0 = null, t0 = 0, dy = 0, dragging = false
    const start = (e) => {
      if (!phone.matches || e.touches.length !== 1 || el.scrollTop > 0) { y0 = null; return }
      y0 = e.touches[0].clientY; t0 = performance.now(); dy = 0; dragging = false
    }
    const move = (e) => {
      if (y0 === null) return
      dy = e.touches[0].clientY - y0
      if (!dragging) {
        if (dy > 8 && el.scrollTop <= 0) dragging = true
        else { if (dy < -8) y0 = null; return }
      }
      e.preventDefault()
      el.style.transition = 'none'
      el.style.transform = `translateY(${Math.max(0, dy)}px)`
    }
    const end = () => {
      if (y0 === null) return
      const speed = dy / Math.max(1, performance.now() - t0)
      y0 = null
      if (!dragging) return
      dragging = false
      el.style.transition = ''
      if (dy > 110 || speed > 0.6) {
        el.style.transform = 'translateY(100%)'
        setTimeout(() => onCloseRef.current(), reduce.matches ? 0 : 180)
      } else el.style.transform = ''
    }
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', end)
    return () => {
      el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end)
    }
  }, [])

  const slow = useSlowScan(scanning)
  const album = row.type === 'album', show = row.type === 'show'
  const poster = d?.poster_url || row.poster_url

  // the facts, as ticket fields
  const fields = d ? [
    ['year', d.year],
    show ? ['seasons', d.seasons] : null,
    album ? ['tracks', d.tracks?.length || null] : ['runtime', d.runtime ? (show ? `${d.runtime} min episodes` : `${d.runtime} min`) : null],
    album ? ['label', d.label] : ['rated', d.rating],
    album ? null : ['tmdb', d.score ? `${d.score}/10` : null],
  ].filter((f) => f && f[1]) : []
  const credit = d?.director && !album ? [show ? 'created by' : 'directed by', d.director] : null
  const total = d?.tracks?.length ? totalLength(d.tracks) : null

  return (
    <div className="sheet-wrap" onClick={onClose}>
      <section
        ref={sheetRef} className={'sheet' + (album ? ' album' : '')} role="dialog" aria-modal="true" aria-labelledby="sheet-title"
        tabIndex={-1} onClick={(e) => e.stopPropagation()} onKeyDown={trap}
      >
        <span className="sheet-grab" aria-hidden="true" />
        <div className={'sheet-screen' + (d?.backdrop_url ? '' : ' dark')} style={d?.backdrop_url ? { backgroundImage: `url(${d.backdrop_url})` } : undefined}>
          <button ref={closeRef} type="button" className="sheet-close" onClick={onClose}>close</button>
        </div>

        <div className="sheet-head">
          <span className={'sheet-poster' + (poster ? '' : ' blank')}>
            {poster && <img src={sized(poster, 400)} alt="" width="120" height={album ? 120 : 180} decoding="async" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />}
          </span>
          <div className="sheet-titles">
            <h2 id="sheet-title">{row.title}</h2>
            {row.artist && <p className="sheet-sub">{row.artist}</p>}
            {d?.tagline && <p className="sheet-tag">{d.tagline}</p>}
          </div>
        </div>

        <div className="sheet-body">
          {fields.length > 0 && (
            <dl className="sheet-fields">
              {fields.map(([k, v]) => <div key={k} className="field"><dt>{k}</dt><dd>{v}</dd></div>)}
            </dl>
          )}
          {loading && <div className="sheet-skeleton" aria-hidden="true"><span /><span /><span /></div>}
          {loading && <p className="sr-only" role="status">loading the details</p>}
          {failed && (
            <div className="sheet-plaque" role="alert">
              <p>couldn't load the details</p>
              <button type="button" className="btn sheet-btn quiet" onClick={retry}>try again</button>
            </div>
          )}
          {!key && <div className="sheet-plaque"><p>no extra details for this one</p></div>}

          {d?.genres?.length > 0 && <ul className="sheet-tags">{d.genres.map((g) => <li key={g}>{g}</li>)}</ul>}
          {d?.overview && <p className="sheet-overview">{d.overview}</p>}
          {credit && <p className="sheet-line"><span>{credit[0]}</span> {credit[1]}</p>}
          {d?.cast?.length > 0 && <p className="sheet-line"><span>with</span> {d.cast.map((c) => c.name).join(', ')}</p>}
          {d?.tracks?.length > 0 && (
            <div className="sheet-tracks">
              <ol className="tracks">
                {d.tracks.map((t) => <li key={t.n}><span className="n">{t.n}</span><span className="t">{t.title}</span>{t.length && <span className="len">{t.length}</span>}</li>)}
              </ol>
              {total && <p className="tracks-total">{d.tracks.length} tracks · {total}</p>}
            </div>
          )}
          {row.note && <p className="sheet-note">{row.note}</p>}

          {trail.length > 0 && (
            <ol className="sheet-trail" aria-label="what happened">
              {trail.map((ev) => (
                <li key={ev.id} className={ev.event}>
                  <span className="what">{TRAIL[ev.event]?.(who(ev.actor), row) ?? ev.event}</span>
                  <span className="when">{dateShort(ev.at)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="sheet-actions">
          {missed && !pulling && row.status !== 'imported' && <p className="sheet-note-line" role="status">not on the shelf yet. it'll move over by itself once it lands</p>}
          {row.status === 'imported' && row.play_url ? (
            <a className="btn sheet-btn primary" href={row.play_url} target="_blank" rel="noreferrer">{READY[row.type]}, play it</a>
          ) : row.status === 'imported' ? (
            <span className="stamp imported">{READY[row.type]}</span>
          ) : pulling ? null : isAdmin ? (
            <button type="button" className={'btn sheet-btn ink' + (scanning ? ' busy' : '')} disabled={scanning} onClick={onImported}>
              {scanning ? (slow ? 'still looking, jellyfin can be slow' : 'scanning the shelf') : missed ? 'try again' : 'imported'}
            </button>
          ) : (
            <span className={'stamp ' + row.status}>{row.status === 'grabbed' ? 'grabbing it' : 'on the list'}</span>
          )}
          {canPull && (pulling ? (
            <>
              <button type="button" className="btn sheet-btn danger" onClick={onPull}>sure? take it off the list</button>
              <button type="button" className="btn sheet-btn quiet" onClick={onKeep}>keep it</button>
            </>
          ) : (
            <button type="button" className="btn sheet-btn quiet" disabled={scanning} onClick={onAskPull}>nevermind</button>
          ))}
        </div>
      </section>
    </div>
  )
}
