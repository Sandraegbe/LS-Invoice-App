/**
 * THE APP UPDATES ITSELF — no button to press.
 *
 * The running build's own stamp is compiled into the bundle (src/version.ts). When the app opens,
 * every thirty seconds, and again whenever the tab or the installed app comes back into view or the
 * phone comes back online, the deployed /version.json is fetched with the cache switched off. When
 * its stamp differs from this build's, the page reloads itself onto the new version. Firebase keeps
 * its own token, so the person stays signed in, in the same place, and an unfinished form comes back
 * from the draft kept in their own record.
 *
 * One safety rule: the page never reloads while a box is being typed in. In that case a slim bar says
 * an update is waiting and the reload happens by itself the moment the person leaves the box (or
 * taps Update). A reload is also never repeated for the same version, so a stale copy somewhere can
 * not make the page reload forever: the address carries the stamp it reloaded for.
 *
 * Nothing is written to the browser's storage, and a phone that is offline simply does nothing.
 */
import { useEffect, useState } from 'react'
import { BUILD_STAMP } from '../version'

const EVERY_MS = 20_000
const RETRY_MS = 5_000

/** True while the person has the cursor in a box, so a reload would cut into their typing. */
function typingNow(): boolean {
  const element = document.activeElement as HTMLElement | null
  if (!element) return false
  const tag = element.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable === true
}

/** Reload onto the new version, once per version. */
function reloadFor(stamp: string): void {
  try {
    const url = new URL(window.location.href)
    if (url.searchParams.get('v') === stamp) return
    url.searchParams.set('v', stamp)
    window.location.replace(url.toString())
  } catch {
    window.location.reload()
  }
}

export function VersionWatcher() {
  const [waiting, setWaiting] = useState('')

  useEffect(() => {
    let live = true
    let inFlight = false
    let newer = ''
    let retry = 0

    const tryUpdate = () => {
      if (!live || !newer) return
      if (typingNow()) {
        setWaiting(newer)
        window.clearTimeout(retry)
        retry = window.setTimeout(tryUpdate, RETRY_MS)
        return
      }
      reloadFor(newer)
    }

    const check = async () => {
      if (!live || inFlight) return
      inFlight = true
      try {
        // `cache: 'no-store'` asks for the file itself every time, never a held copy; the query
        // string is the second belt for a proxy that ignores the first.
        const answer = await fetch(`/version.json?t=${Date.now()}`, {
          cache: 'no-store',
          headers: { 'cache-control': 'no-cache' },
        })
        if (!answer.ok) return
        const data: unknown = await answer.json()
        const stamp =
          typeof data === 'object' && data !== null && typeof (data as { version?: unknown }).version === 'string'
            ? String((data as { version: string }).version)
            : ''
        if (live && stamp && stamp !== BUILD_STAMP) {
          newer = stamp
          tryUpdate()
        }
      } catch {
        // Offline, or the file is not there yet: nothing to say, and never a broken screen.
      } finally {
        inFlight = false
      }
    }

    void check()
    const timer = window.setInterval(() => void check(), EVERY_MS)
    const onWake = () => {
      if (document.visibilityState === 'visible') void check()
    }
    const onOnline = () => void check()
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('focus', onWake)
    window.addEventListener('pageshow', onWake)
    window.addEventListener('online', onOnline)
    // Leaving a box is the moment a waiting update can go ahead.
    const onLeave = () => {
      window.setTimeout(tryUpdate, 300)
    }
    document.addEventListener('focusout', onLeave)
    return () => {
      live = false
      window.clearInterval(timer)
      window.clearTimeout(retry)
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('focus', onWake)
      window.removeEventListener('pageshow', onWake)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('focusout', onLeave)
    }
  }, [])

  if (!waiting) return null

  return (
    <div className="app-newversion" role="status">
      <span>An update is ready and will apply as soon as you finish typing.</span>
      <button type="button" className="app-newversion__press" onClick={() => reloadFor(waiting)}>
        Update now
      </button>
    </div>
  )
}