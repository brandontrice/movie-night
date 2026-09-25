import { useEffect, useState } from 'react'

// true once a scan has run longer than `after` ms (jellyfin can take the best part of a minute).
// each scan starts fresh; nothing is set synchronously inside the effect
export function useSlowScan(scanning, after = 8000) {
  const [slowFor, setSlowFor] = useState(null)
  const [scanId, setScanId] = useState(0)
  useEffect(() => {
    if (!scanning) return
    const id = Date.now()
    const t0 = setTimeout(() => setScanId(id), 0)
    const t = setTimeout(() => setSlowFor(id), after)
    return () => { clearTimeout(t0); clearTimeout(t) }
  }, [scanning, after])
  return scanning && slowFor !== null && slowFor === scanId
}
