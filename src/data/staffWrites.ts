/**
 * THE ONE WRITE EVERY BUTTON ON "STAFF AND PERMISSIONS" GOES THROUGH.
 *
 * Two documents are involved and each is written in its own way, but the caller never has to know:
 *
 *   users/{uid}          a person who has signed in
 *   invites/{email}      the invite for an address that has not (or has since) signed in
 *
 * The rules the whole thing keeps to:
 *
 *   1. `patch` holds the fields that changed and NOTHING else. A Disable sends { disabled } and the
 *      stamp; it never rebuilds the document out of what the screen happens to be showing.
 *   2. A field whose value is `null` is deleted (`deleteField()`), not written as null.
 *   3. `updatedAt` is added here, so no button has to remember it: the server's own time on a person,
 *      the ISO string the invites collection keeps on an invite.
 *   4. A permissions map is always all six keys as booleans; see `fullPermissionMap`.
 */
import { firestoreDb } from '../lib/firebase'
import { INVITES_COLLECTION, inviteKey } from './staff'
import { PERMISSION_KEYS, type Permissions } from './users'

/** How long a button waits for the server before it says so (ITEM 3: eight seconds). */
export const WRITE_TIMEOUT_MS = 8000

/** Thrown by `withWriteTimeout` when the server never answered. */
export const NO_ANSWER = 'NO_ANSWER'

/** Which document a row's buttons write. */
export type StaffTarget = { kind: 'person'; uid: string } | { kind: 'invite'; email: string }

/** `users/<uid>` or `invites/<email>` — the words shown in "Not saved: … on …". */
export function targetPath(target: StaffTarget): string {
  return target.kind === 'person' ? `users/${target.uid}` : `${INVITES_COLLECTION}/${inviteKey(target.email)}`
}

function collectionOf(target: StaffTarget): string {
  return target.kind === 'person' ? 'users' : INVITES_COLLECTION
}

function idOf(target: StaffTarget): string {
  return target.kind === 'person' ? target.uid : inviteKey(target.email)
}

/**
 * All six permission keys, as real booleans. A key that is missing, null or not true reads false, so
 * a map written by this file can never hold half a map or a null.
 */
export function fullPermissionMap(stored: unknown): Permissions {
  const map = (stored ?? {}) as Record<string, unknown>
  const out = {} as Permissions
  for (const key of PERMISSION_KEYS) out[key] = map[key] === true
  return out
}

/** The map as it is stored on the server right now, or null when there is no document to read. */
export async function readStoredPermissions(target: StaffTarget): Promise<Permissions | null> {
  const db = await firestoreDb()
  if (!db) return null
  const { doc, getDoc } = await import('firebase/firestore')
  const snapshot = await getDoc(doc(db, collectionOf(target), idOf(target)))
  if (!snapshot.exists()) return null
  return fullPermissionMap((snapshot.data() as { permissions?: unknown }).permissions)
}

/**
 * Write only the fields in `patch` (plus the stamp) with updateDoc, and wait for the server to
 * answer. A refusal rejects with Firebase's own error, so the screen can show its code.
 */
export async function writeStaffPatch(target: StaffTarget, patch: Record<string, unknown>): Promise<void> {
  const db = await firestoreDb()
  if (!db) throw new Error('the database is not connected')
  const { deleteField, doc, serverTimestamp, updateDoc } = await import('firebase/firestore')
  const body: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(patch)) {
    body[key] = value === null ? deleteField() : value
  }
  // The stamp belongs to the document's own shape: Firestore's time on a person, an ISO string on
  // an invite, which is what the invites collection has always stored.
  body.updatedAt = target.kind === 'person' ? serverTimestamp() : new Date().toISOString()
  await updateDoc(doc(db, collectionOf(target), idOf(target)), body)
}

/** Give up on a write that the server never answered, rather than leaving a row frozen. */
export async function withWriteTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(NO_ANSWER)), WRITE_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * The words for a red line under a row: Firebase's own code and the document it was writing, e.g.
 * `permission-denied on users/K3j…`, or the eight-second sentence when nothing came back at all.
 */
export function refusalOf(cause: unknown, path: string): string {
  if (cause instanceof Error && cause.message === NO_ANSWER) {
    return 'No answer from the server. Try again.'
  }
  const code = (cause as { code?: unknown } | null)?.code
  if (typeof code === 'string' && code.trim() !== '') {
    return `${code.trim()} on ${path}`
  }
  const message = cause instanceof Error ? cause.message.trim() : String(cause ?? '').trim()
  return message === '' ? `no answer from the server on ${path}` : message
}
