/**
 * The one place Firebase is started.
 *
 * The six values come from env.ts (which reads the .env file); nothing else in the
 * app touches Firebase's setup. Both handles are returned through promises and are
 * `null` while those six values are still empty, so the page runs on its local
 * fallback until the project exists. Importing firebase is deferred to the first
 * real call, which keeps the first paint and the local checks free of it.
 */
import { firebaseConfig, firebaseConfigured } from './env'

type FirebaseApp = import('firebase/app').FirebaseApp
type FirebaseAuth = import('firebase/auth').Auth
type Firestore = import('firebase/firestore').Firestore

let appPromise: Promise<FirebaseApp> | null = null
let authPromise: Promise<FirebaseAuth> | null = null
let dbPromise: Promise<Firestore> | null = null

async function app(): Promise<FirebaseApp> {
  if (!appPromise) {
    appPromise = (async () => {
      // Dynamic imports keep firebase out of the first paint and out of the
      // local word/render checks, which never call any of this.
      const { initializeApp, getApps, getApp } = await import('firebase/app')
      return getApps().length > 0 ? getApp() : initializeApp(firebaseConfig)
    })()
  }
  return appPromise
}

/** The Firebase Authentication handle, or null while the six values are empty. */
export async function firebaseAuth(): Promise<FirebaseAuth | null> {
  if (!firebaseConfigured()) return null
  if (!authPromise) {
    authPromise = (async () => {
      const { getAuth, setPersistence, browserLocalPersistence } = await import('firebase/auth')
      const auth = getAuth(await app())
      /* PART 1 — THE SIGN-IN TOKEN OUTLIVES THE TAB.
         The persistence is stated here, in the one place the handle is made, so it is in force
         before any sign-in — Google's, email and password's, or one that comes back from a page
         Google sent us to. `browserLocalPersistence` is the setting that keeps the token in the
         browser's own storage; `lib/noBrowserStorage.ts` passes exactly those `firebase:` keys
         through and nothing else. Email-and-password sign-in still overrides this with the session
         store when "Remember me" is unticked, because that is what the tick box promises. A browser
         that refuses it still signs in, it just forgets sooner. */
      try {
        await setPersistence(auth, browserLocalPersistence)
      } catch {
        /* an old or locked-down browser: the sign-in still works for this visit */
      }
      return auth
    })()
  }
  return authPromise
}

/** The Firestore handle, or null while the six values are empty. */
export async function firestoreDb(): Promise<Firestore | null> {
  if (!firebaseConfigured()) return null
  if (!dbPromise) {
    dbPromise = (async () => {
      // ITEM 23 — FIRESTORE KEEPS NOTHING IN THE BROWSER.
      // The cache is stated explicitly as memory-only, so there is no IndexedDB persistence, no
      // multi-tab persistence and no persistentLocalCache anywhere: close the tab and nothing the
      // database read is left behind. This is what the modular SDK does by default; naming it here
      // means a later edit cannot quietly switch persistence on.
      const { initializeFirestore, memoryLocalCache } = await import('firebase/firestore')
      return initializeFirestore(await app(), { localCache: memoryLocalCache() })
    })()
  }
  return dbPromise
}
