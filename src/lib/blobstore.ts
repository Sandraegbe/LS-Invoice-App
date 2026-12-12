/**
 * WHERE A FILE WAITS UNTIL GOOGLE DRIVE HAS IT — ITEM 19.
 *
 * This used to be IndexedDB: the bytes sat on the one device that chose the file, so a reload on
 * another phone lost them and a browser could hold a copy of a business record. Both are wrong for
 * an invoice app, so the bytes now live where the rest of the waiting list lives — **Firestore, under
 * the office the file belongs to**:
 *
 *     syncQueues/{officeId}/files/{blobId}   →   { dataUrl, mimeType, size, fileName, createdAt }
 *
 * The rules already allow exactly this: `syncQueues/{officeId}` has a `match /{document=**}` for the
 * office itself, its admins and the owner, so no rule change was needed.
 *
 * Consequences, all of them wanted:
 *   · a file still waiting is there after a reload, on any device, and uploads when that office is
 *     connected — not only on the phone that chose it;
 *   · nothing is kept in the browser's storage at all: only a small in-memory map for the session,
 *     which is gone the moment the tab closes;
 *   · once Drive confirms the upload the document is deleted (together with the job), so the list
 *     never grows without end.
 *
 * A picture is compressed to under 700 KB before it is stored (see `compressPicture`), and a video is
 * never stored at all — it is added as a link.
 */
import { firestoreDb } from './firebase'
import { dataUrlToBlob } from './image'

/** Collection that holds every office's waiting list. */
const QUEUE_COLLECTION = 'syncQueues'
/** Sub-collection holding one document per waiting file. */
const FILES = 'files'

/** This visit only: a file just chosen is read back instantly without a round trip. */
const memory = new Map<string, Blob>()

/**
 * A blob id carries its office at the front, `office ~ random`, so reading or dropping a file needs
 * nothing but the id it was stored under. An id made before this change has no `~` and simply finds
 * nothing — the invoice screen already says to attach it again.
 */
export function blobIdFor(officeId: string, seed: string): string {
  return `${officeId || 'unassigned'}~${seed}`
}

function officeOfBlob(id: string): string {
  const at = id.indexOf('~')
  if (at <= 0) return ''
  return id.slice(0, at)
}

/** The document a waiting file lives in, or null when the file has no office to belong to. */
async function fileDoc(id: string) {
  const officeId = officeOfBlob(id)
  if (!officeId || officeId === 'unassigned') return null
  const db = await firestoreDb()
  if (!db) return null
  const { doc } = await import('firebase/firestore')
  return doc(db, QUEUE_COLLECTION, officeId, FILES, id)
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onerror = () => resolve('')
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.readAsDataURL(blob)
  })
}

/**
 * Keep a file under its id until the sync has uploaded it. `true` means it is safe in Firestore (or
 * at least in this visit's memory); `false` means neither place would take it.
 */
export async function putPending(id: string, value: Blob | string, fileName = ''): Promise<boolean> {
  const blob = typeof value === 'string' ? new Blob([value], { type: 'text/plain' }) : value
  memory.set(id, blob)
  const target = await fileDoc(id)
  if (!target) return false
  const dataUrl = await blobToDataUrl(blob)
  if (!dataUrl) return false
  try {
    const { setDoc, serverTimestamp } = await import('firebase/firestore')
    await setDoc(target, {
      dataUrl,
      mimeType: blob.type || 'application/octet-stream',
      size: blob.size,
      fileName,
      createdAt: serverTimestamp(),
    })
    return true
  } catch {
    // A refused write (offline, or a rule): the file is still usable in this visit, and the job's
    // own line says so. Nothing is left in the browser's storage either way.
    return false
  }
}

/** Read it back. Null means the file was never kept, or has already been uploaded and removed. */
export async function readPending(id: string): Promise<Blob | null> {
  const fromMemory = memory.get(id)
  if (fromMemory) return fromMemory
  const target = await fileDoc(id)
  if (!target) return null
  try {
    const { getDoc } = await import('firebase/firestore')
    const snapshot = await getDoc(target)
    if (!snapshot.exists()) return null
    const dataUrl = String((snapshot.data() as { dataUrl?: unknown }).dataUrl ?? '')
    if (!dataUrl.startsWith('data:')) return null
    const blob = await dataUrlToBlob(dataUrl)
    if (blob) memory.set(id, blob)
    return blob
  } catch {
    return null
  }
}

/** Forget it: called once Drive has confirmed the upload, and when a job is abandoned. */
export async function dropPending(id: string): Promise<void> {
  memory.delete(id)
  const target = await fileDoc(id)
  if (!target) return
  try {
    const { deleteDoc } = await import('firebase/firestore')
    await deleteDoc(target)
  } catch {
    /* already gone, or refused: the queue document is the list of record either way */
  }
}

/** How many files are waiting, for the Sync screen's own sentence. */
export async function countPending(ids: string[]): Promise<number> {
  let count = 0
  for (const id of ids) {
    if (memory.has(id) || (await readPending(id))) count += 1
  }
  return count
}
