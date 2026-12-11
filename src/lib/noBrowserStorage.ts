/**
 * PART 1 — THE BROWSER KEEPS NOTHING BUT THE SIGN-IN TOKEN, AND NOW IT REALLY DOES KEEP IT.
 *
 * An invoice app was keeping business records in the browser: the last invoice list it saw, the
 * client list, the queue, the office choice, the audit lines, the draft of a form. That is both a
 * privacy leak (a shared phone showed the last person's records) and the reason two devices could
 * disagree about the same office.
 *
 * Rather than rewrite thirty modules and risk breaking one of them, this file puts a **memory-only
 * store** in place of `localStorage` and `sessionStorage` before anything else runs. Every existing
 * call keeps working exactly as written — it simply writes into a map that disappears when the tab
 * closes, and nothing else ever reaches the disk.
 *
 * WHAT CHANGED, AND WHY — THE SIGN-IN TOKEN WAS BEING THROWN AWAY WITH EVERYTHING ELSE.
 *
 * Firebase Authentication writes its own state through the same two Web Storage APIs, under keys
 * that begin `firebase:` (`firebase:authUser:<apiKey>:[DEFAULT]`, plus its redirect and heartbeat
 * keys). Replacing `localStorage` outright therefore hid the token from Firebase too, and every
 * hard refresh, reload or reopen came back to the landing page asking for a password again.
 *
 * So the memory stores now PASS THROUGH exactly two kinds of key, and drop everything else:
 *
 *   · keys that start with `firebase:` — Firebase Authentication's own sign-in token, which the
 *     person allowed as the one exception, because without it everybody is signed out on reload;
 *   · nothing else. An invoice, a client, a draft, a queue entry, a status, a Drive record or a file
 *     still goes into memory and is gone when the tab closes.
 *
 * `indexedDB` is deliberately NOT touched: Firebase Authentication may keep the same token in its own
 * databases (`firebaseLocalStorageDb`, `firebase-heartbeat-database`,
 * `firebase-installations-database`), and Firestore is memory-only by `lib/firebase.ts`. Replacing the
 * whole API is not needed to keep our own records out of the browser, because no module of ours uses
 * it any more (drafts and waiting files moved to memory and to Firestore).
 *
 * The real storages are still CLEANED once on the way past, so records earlier builds wrote are
 * removed — but Firebase's own keys are left alone now, or the clean-up would sign everyone out.
 */

/** The only keys that are allowed to reach the device: Firebase Authentication's own. */
const KEEPS = /^firebase[:.]/i

function isFirebaseKey(key: string): boolean {
  return KEEPS.test(String(key))
}

class MemoryStorage implements Storage {
  private rows = new Map<string, string>()
  /** The real storage of the same name, for Firebase's keys only. */
  private readonly real: () => Storage | null

  constructor(real: () => Storage | null) {
    this.real = real
  }

  get length(): number {
    return this.rows.size + this.passThroughKeys().length
  }

  clear(): void {
    this.rows.clear()
    /* Firebase's token survives a plain `clear()` from app code, which must never sign anyone out. */
  }

  getItem(key: string): string | null {
    if (isFirebaseKey(key)) {
      try {
        return this.real()?.getItem(String(key)) ?? null
      } catch {
        return null
      }
    }
    const value = this.rows.get(String(key))
    return value === undefined ? null : value
  }

  key(index: number): string | null {
    const keys = [...this.rows.keys(), ...this.passThroughKeys()]
    return index >= 0 && index < keys.length ? keys[index] : null
  }

  removeItem(key: string): void {
    if (isFirebaseKey(key)) {
      try {
        this.real()?.removeItem(String(key))
      } catch {
        /* blocked: nothing to remove */
      }
      return
    }
    this.rows.delete(String(key))
  }

  setItem(key: string, value: string): void {
    if (isFirebaseKey(key)) {
      try {
        this.real()?.setItem(String(key), String(value))
      } catch {
        /* storage full or blocked: Firebase falls back to its own IndexedDB */
      }
      return
    }
    this.rows.set(String(key), String(value))
  }

  /** The Firebase keys sitting in the real storage, so `length` and `key(i)` count them too. */
  private passThroughKeys(): string[] {
    const found: string[] = []
    try {
      const storage = this.real()
      if (!storage) return found
      for (let index = 0; index < storage.length; index += 1) {
        const name = storage.key(index)
        if (name && isFirebaseKey(name)) found.push(name)
      }
    } catch {
      /* blocked: no keys to report */
    }
    return found
  }
}

/**
 * The real storages, captured ONCE before anything is replaced. They must be held as objects, not
 * looked up again later: after the swap below, `window.localStorage` is the shim itself, and asking
 * for it again would loop for ever.
 */
let realLocalStore: Storage | null = null
let realSessionStore: Storage | null = null

function captureRealStorages(): void {
  try {
    realLocalStore = window.localStorage
  } catch {
    realLocalStore = null
  }
  try {
    realSessionStore = window.sessionStorage
  } catch {
    realSessionStore = null
  }
}

const realLocal = (): Storage | null => realLocalStore
const realSession = (): Storage | null => realSessionStore

const localShim = new MemoryStorage(realLocal)
const sessionShim = new MemoryStorage(realSession)

let installed = false

/** Remove one storage's non-Firebase keys, leaving the sign-in token where it is. */
function forgetEverythingButFirebase(storage: Storage | null): void {
  if (!storage) return
  try {
    const doomed: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const name = storage.key(index)
      if (name && !isFirebaseKey(name)) doomed.push(name)
    }
    for (const name of doomed) storage.removeItem(name)
    /* The token is the one thing kept, so it is kept even if the loop could not read names. */
  } catch {
    /* unavailable or blocked: nothing was stored to clear */
  }
}

/** Put the memory stores in place and wipe whatever an earlier build left behind. */
export function keepNothingInTheBrowser(): void {
  if (installed || typeof window === 'undefined') return
  installed = true

  /* Hold on to the real storages first, so Firebase's keys still have somewhere to go afterwards. */
  captureRealStorages()

  /* First: empty the real ones — but never Firebase's keys — so old invoice lists, client lists and
     drafts are gone from the device itself and not just hidden from future reads. */
  forgetEverythingButFirebase(realLocal())
  forgetEverythingButFirebase(realSession())

  /* Then: point every later read and write at the memory stores. `defineProperty` instead of a plain
     assignment, because browsers expose these as read-only accessors. If a browser refuses, the app
     keeps working on its real storages — the screens never depend on this succeeding. */
  try {
    Object.defineProperty(window, 'localStorage', { configurable: true, get: () => localShim })
    Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => sessionShim })
  } catch {
    /* a browser that will not be redirected: the app still works, it just keeps its mirrors */
  }
}

keepNothingInTheBrowser()

export { isFirebaseKey, localShim, sessionShim }
