/**
 * THE PEOPLE OF ONE BUSINESS, as the Ownership screen sees them.
 *
 * A person is a `users/{uid}` document: their address, their name, their role (admin or staff)
 * and their permissions. Phase 5A already writes that document when someone registers or accepts
 * an invite; this module reads the list and changes one field of it — the role.
 *
 * Two things keep it honest:
 *   • with the six Firebase values filled in, everything goes through Firestore, and the rules
 *     decide whether this person may read the list or change a role;
 *   • with them empty (the build and the checks, and the file opened on a phone) the same shapes
 *     are kept in localStorage, so the screen can be tried out without a project.
 * Either way there is one data layer, and no screen talks to Firebase itself.
 */
import { firebaseAuth, firestoreDb } from '../lib/firebase'
import { normalisePermissions, type Permissions, type Role } from './users'

export interface Person {
  uid: string
  email: string
  name: string
  role: Role
  permissions: Permissions
  orgId: string
  disabled: boolean
  /**
   * ITEM 15 — when this person was taken off the list, and by whom. Set instead of deleting them:
   * their document, their history and every audit line that names them stay exactly where they are.
   * Nothing is ever removed from the database, and "Enable" clears both fields again.
   */
  removedAt?: string
  removedBy?: string
  /**
   * When this person's document was made, as an ISO string: the order every list of people uses.
   * Written at first sign-in (`toDocument`), so an older document may have none and sorts last.
   */
  createdAt?: string
}

/** One timestamp in milliseconds, whichever shape it arrives in: ISO string, epoch, or Firebase's. */
function whenMillis(value: unknown): number {
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  const stamp = value as { seconds?: unknown; toMillis?: unknown } | null
  if (stamp && typeof stamp.toMillis === 'function') {
    try {
      const millis = (stamp.toMillis as () => number)()
      return Number.isFinite(millis) ? millis : 0
    } catch {
      return 0
    }
  }
  if (stamp && typeof stamp.seconds === 'number') return stamp.seconds * 1000
  return 0
}

const STORE_KEY = 'ls-invoice.people'

function readLocal(): Person[] {
  try {
    const raw = window.localStorage.getItem(STORE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is Person => Boolean(item) && typeof item.email === 'string')
  } catch {
    return []
  }
}

function writeLocal(people: Person[]) {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(people))
  } catch {
    /* private mode: the next visit starts empty and nothing else breaks */
  }
}

function toPerson(uid: string, data: Record<string, unknown>): Person {
  const role: Role = data.role === 'admin' ? 'admin' : 'staff'
  return {
    uid,
    email: String(data.email ?? '').toLowerCase(),
    name: String(data.name ?? ''),
    role,
    permissions: normalisePermissions(data.permissions, role),
    orgId: String(data.orgId ?? ''),
    disabled: data.disabled === true,
    removedAt: data.removedAt ? String(data.removedAt) : undefined,
    removedBy: data.removedBy ? String(data.removedBy) : undefined,
    createdAt: whenMillis(data.createdAt) > 0 ? new Date(whenMillis(data.createdAt)).toISOString() : undefined,
  }
}

/** Everyone in this business, admins first, then by name. */
export async function listPeople(orgId: string): Promise<Person[]> {
  const db = await firestoreDb()
  if (!db) return sortPeople(readLocal().filter((person) => person.orgId === orgId))
  try {
    const { collection, getDocs, query, where } = await import('firebase/firestore')
    const found = await getDocs(query(collection(db, 'users'), where('orgId', '==', orgId)))
    return sortPeople(found.docs.map((doc) => toPerson(doc.id, doc.data() as Record<string, unknown>)))
  } catch {
    // Refused or offline: the screen says plainly that the list could not be read.
    return []
  }
}

/**
 * The order every list of people uses: the newest person first.
 *
 * ITEM 15 also lives here: anyone carrying `removedAt` has been taken off the list, so they are left
 * out of every list in the app at once — the Admin screen, the ownership handover, the staff names —
 * while their document stays in the database. One filter, one rule, no screen forgetting it.
 */
function sortPeople(people: Person[]): Person[] {
  return people
    .filter((person) => !person.removedAt)
    .sort((a, b) => {
      const left = whenMillis(a.createdAt)
      const right = whenMillis(b.createdAt)
      // Newest first; a document that never recorded a creation time goes to the end, by address.
      if (left !== right) return right - left
      return a.email.localeCompare(b.email)
    })
}

/** The person's own row, read by address — used to find the uid when handing over ownership. */
export async function findPersonByEmail(email: string): Promise<Person | null> {
  const wanted = email.trim().toLowerCase()
  const db = await firestoreDb()
  if (!db) return readLocal().find((person) => person.email === wanted) ?? null
  try {
    const { collection, getDocs, query, where } = await import('firebase/firestore')
    const found = await getDocs(query(collection(db, 'users'), where('email', '==', wanted)))
    const first = found.docs[0]
    return first ? toPerson(first.id, first.data() as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Give someone the admin role, or take it away again.
 *
 * The rules allow this only for an admin of the same business (`manageStaff`), and the app never
 * lets anyone make themselves staff or demote the last admin by accident — see OwnershipPanel.
 */
export async function setPersonRole(uid: string, role: Role): Promise<void> {
  const db = await firestoreDb()
  if (!db) {
    const people = readLocal()
    writeLocal(people.map((person) => (person.uid === uid ? { ...person, role } : person)))
    return
  }
  const { doc, updateDoc, serverTimestamp } = await import('firebase/firestore')
  await updateDoc(doc(db, 'users', uid), { role, updatedAt: serverTimestamp() })
}

/** Who is signed in right now, as far as the data layer knows. */
export async function signedInUid(): Promise<string> {
  const auth = await firebaseAuth()
  if (auth?.currentUser) return auth.currentUser.uid
  return readLocal()[0]?.uid ?? ''
}

/* ------------------------------------------------- every one of them, strictly */

/**
 * PHASE 44 — THE SAME LIST, READ WITHOUT HIDING A REFUSAL.
 *
 * `listPeople` above answers with an empty list when the rules refuse the read, which is right for a
 * screen that only shows names. The Admin and Ownership screens have to tell "nobody yet" apart from
 * "not allowed", so they use this one: it raises whatever the server said.
 */
export async function listPeopleStrict(orgId: string): Promise<Person[]> {
  const db = await firestoreDb()
  if (!db) return sortPeople(readLocal().filter((person) => person.orgId === orgId))
  const { collection, getDocs, query, where } = await import('firebase/firestore')
  const found = await getDocs(query(collection(db, 'users'), where('orgId', '==', orgId)))
  return sortPeople(found.docs.map((doc) => toPerson(doc.id, doc.data() as Record<string, unknown>)))
}

/**
 * ITEM 18 — THE PEOPLE OF THIS BUSINESS, LIVE.
 *
 * The same rows listPeopleStrict returns, re-sent whenever a `users` document changes, so a person who
 * signs in with their invite appears in the admin's list, and a tick another admin changes shows up,
 * without a refresh. Returns the stop function; a refusal goes to onError.
 */
export async function watchPeopleStrict(
  orgId: string,
  onChange: (people: Person[]) => void,
  onError?: (cause: unknown) => void,
): Promise<() => void> {
  const db = await firestoreDb()
  if (!db) return () => undefined
  const { collection, onSnapshot, query, where } = await import('firebase/firestore')
  return onSnapshot(
    query(collection(db, 'users'), where('orgId', '==', orgId)),
    (snapshot) => {
      onChange(sortPeople(snapshot.docs.map((entry) => toPerson(entry.id, entry.data() as Record<string, unknown>))))
    },
    (cause) => onError?.(cause),
  )
}

/** Their five ticks (and the sixth, always false for staff), written and waited for. */
export async function setPersonPermissions(uid: string, permissions: Permissions): Promise<void> {
  const db = await firestoreDb()
  if (!db) {
    const people = readLocal()
    writeLocal(people.map((person) => (person.uid === uid ? { ...person, permissions } : person)))
    return
  }
  const { doc, updateDoc, serverTimestamp } = await import('firebase/firestore')
  await updateDoc(doc(db, 'users', uid), { permissions, updatedAt: serverTimestamp() })
}

/**
 * Switch one account off, or back on. A switched-off person may sign in but writes nothing.
 *
 * ITEM 15 — switching one back on also clears the "taken off the list" mark, so an account that was
 * removed can be brought back with the one switch beside it rather than by editing the database.
 */
export async function setPersonDisabled(uid: string, disabled: boolean): Promise<void> {
  const db = await firestoreDb()
  if (!db) {
    const people = readLocal()
    writeLocal(
      people.map((person) =>
        person.uid === uid
          ? disabled
            ? { ...person, disabled }
            : { ...person, disabled, removedAt: undefined, removedBy: undefined }
          : person,
      ),
    )
    return
  }
  const { deleteField, doc, updateDoc, serverTimestamp } = await import('firebase/firestore')
  await updateDoc(
    doc(db, 'users', uid),
    disabled
      ? { disabled, updatedAt: serverTimestamp() }
      : { disabled, removedAt: deleteField(), removedBy: deleteField(), updatedAt: serverTimestamp() },
  )
}

/**
 * ITEM 15 — "REMOVE" TAKES THE PERSON OFF THE LIST; IT NEVER DELETES THEM.
 *
 * Their own document stays exactly where it is, and three fields change: the account is switched off,
 * and the day and the person who took them off the list are written beside it. Nothing is deleted —
 * the person's history, the audits that name them and the invoices they raised all still point at a
 * document that exists. The list skips anyone carrying `removedAt`, and "Enable" beside them brings
 * them back (see setPersonEnabled, which clears the mark).
 */
export async function removePerson(uid: string, by = ''): Promise<void> {
  const db = await firestoreDb()
  if (!db) {
    const people = readLocal()
    writeLocal(
      people.map((person) =>
        person.uid === uid
          ? { ...person, disabled: true, removedAt: new Date().toISOString(), removedBy: by }
          : person,
      ),
    )
    return
  }
  const { doc, serverTimestamp, updateDoc } = await import('firebase/firestore')
  await updateDoc(doc(db, 'users', uid), {
    disabled: true,
    removedAt: serverTimestamp(),
    removedBy: by,
    updatedAt: serverTimestamp(),
  })
}
