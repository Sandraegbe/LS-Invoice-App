/**
 * THE SYNC QUEUE (phase 6, item 6)
 *
 * Everything the app owes Google Drive is written down here first, then uploaded in order:
 *
 *   pending → syncing → synced        or        pending → syncing → failed → (Retry) → synced
 *
 * Four promises are kept, and each one is visible on the sync panel:
 *   · incremental — a file's SHA-256 is remembered once it is uploaded, so the same bytes are
 *     never sent twice, even after the queue is cleared;
 *   · retrying — a failed job keeps its place and is tried again on a growing delay, and the
 *     person can press Retry to try immediately;
 *   · resuming — the queue lives in the browser's own storage and the file bytes live in its
 *     database, so reopening the app picks up exactly where it stopped;
 *   · slow lines — uploads are one at a time, never in parallel, so a weak connection is not
 *     asked to carry several files at once.
 *
 * A failure is written to the audit log with the reason, so the admin can see what Google
 * refused and when.
 */

import { blobIdFor, dropPending, putPending, readPending } from '../lib/blobstore'
import { firestoreDb } from '../lib/firebase'
import { compressPicture } from '../lib/image'
import { DriveError, MAX_FILE_BYTES, TOO_LARGE_MESSAGE, plainReason, uploadToDrive, type FolderKey } from './drive'
import { SharedDriveError, SUB_FOLDER_KEYS, ensureSubFolders, findSharedFile, loadSubFolders, sharedReadiness } from './driveShared'
import { findOffice, officeOfRecord, writingOffice } from './offices'
import { writeAudit } from './audit'
import { listInvoices, setDriveSyncStatus, type DriveSyncStatus } from './invoices'

/**
 * `waiting` is not a failure: Google needs to be waited for (its access has expired and has not
 * been renewed yet), so the file keeps its place and says "Waiting for Google".
 */
export type SyncStatus = 'pending' | 'syncing' | 'synced' | 'failed' | 'waiting'

export interface SyncJob {
  id: string
  /** The invoice this belongs to, so the invoice screen can show its own state. */
  invoiceNo: string
  kind: 'record' | 'image' | 'video' | 'pdf'
  folder: FolderKey
  /**
   * The sub account it belongs to, by id. Every copy is routed by this, never by the invoice
   * prefix text. A job without one is never sent anywhere: it waits where it is.
   */
  officeId?: string
  fileName: string
  mimeType: string
  /** How it is described to the person: the original file name, or "Paid invoice PDF". */
  label: string
  sha256: string
  size: number
  status: SyncStatus
  attempts: number
  error: string | null
  createdAt: string
  /** When the next automatic try may run, so a bad connection is not hammered. */
  nextTryAt: string
  syncedAt: string | null
  /** Set for a file whose bytes wait in the browser's database. */
  blobId?: string
  /** Set for a small JSON record, which travels inside the queue itself. */
  text?: string
  /** The one-write keys: `created:<no>`, `links:<no>`, `payment:<id>`, `pdf:<no>`. */
  key?: string
  /** Who pressed the button that owed the Drive this file. */
  writtenBy?: string
  /**
   * The picture was taken off the invoice after it had already reached the Drive. The file in
   * the Drive is left exactly as it is; the invoice simply stops counting it as one of its own.
   */
  removedFromInvoice?: boolean
  /** When the attempt that failed was made, so the reason is shown with its time. */
  failedAt?: string | null
  /**
   * True only when Drive was actually asked and said the file is not there. That — and nothing
   * else — is what puts a Re-upload button on the file.
   */
  missing?: boolean
}

/**
 * PHASE 63, ITEM 2 — THE QUEUE IS NOT IN THE BROWSER ANY MORE.
 *
 * It used to be two localStorage keys (ls-invoice.sync-queue and ls-invoice.sync-done), which meant
 * this phone's waiting list was its own and the PC showed a different count. It now lives in
 * Firestore, one document per office, syncQueues/{officeId}, holding that office's jobs and the
 * hashes of the files already in its Drive. Every device reads the same document through a live
 * listener, so the waiting / syncing / failed list and its count are the same everywhere, within a
 * second, with no refresh.
 *
 * What is NOT in that document is the file's own bytes: a waiting attachment is kept as its own
 * record beside it, `syncQueues/{officeId}/files/{blobId}` (see src/lib/blobstore.ts), so it is still
 * there after a reload, on any device, and uploads when that office is connected. Nothing of it is
 * kept in the browser.
 *
 * Nothing else about how syncing works has changed: the same keys, the same one-write rule, the
 * same five tries, the same 120 kept.
 */
const QUEUE_COLLECTION = 'syncQueues'
/** Old jobs are trimmed so one office's document never fills up. */
const KEEP_SYNCED = 120
/** After this many tries a job waits for a person rather than the clock. */
const MAX_AUTO_TRIES = 5

type Listener = () => void
const listeners = new Set<Listener>()

/** Told whenever a job changes, so the panel and the invoice screen stay current. */
export function subscribeSync(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function announce() {
  for (const listener of listeners) listener()
}

/* ------------------------------------------- what this page knows, filled from Firestore live */

/** Each office's own jobs, exactly as its document in Firestore holds them. */
let jobsByOffice = new Map<string, SyncJob[]>()
/** Each office's own "this exact file is already in the Drive" hashes. */
let doneByOffice = new Map<string, Record<string, string>>()

function byCreatedAt(left: SyncJob, right: SyncJob): number {
  return left.createdAt.localeCompare(right.createdAt)
}

function readQueue(): SyncJob[] {
  return [...jobsByOffice.values()].flat().sort(byCreatedAt)
}

function isJob(value: unknown): value is SyncJob {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<SyncJob>
  return typeof item.id === 'string' && typeof item.fileName === 'string' && typeof item.invoiceNo === 'string'
}

/** The document an office's jobs live in. A record with no office yet keeps its own place. */
function queueDocId(officeId: string): string {
  return officeId || 'unassigned'
}

function trim(jobs: SyncJob[]): SyncJob[] {
  const unsynced = jobs.filter((job) => job.status !== 'synced')
  const synced = jobs.filter((job) => job.status === 'synced').slice(-KEEP_SYNCED)
  return [...synced, ...unsynced].sort(byCreatedAt)
}

/** Write one office's document. A refusal (a rule, an offline phone) never loses the page's copy. */
async function saveOfficeQueue(officeId: string): Promise<void> {
  const id = queueDocId(officeId)
  const jobs = trim(jobsByOffice.get(id) ?? [])
  const done = doneByOffice.get(id) ?? {}
  const db = await firestoreDb()
  if (!db) return
  try {
    const { doc, setDoc, serverTimestamp } = await import('firebase/firestore')
    await setDoc(
      doc(db, QUEUE_COLLECTION, id),
      { officeId: id, jobs, done, updatedAt: serverTimestamp() },
      { merge: true },
    )
  } catch {
    /* the worker's queue in this page still holds it, and the next change writes it again */
  }
}

function writeQueue(jobs: SyncJob[]) {
  const offices = new Set<string>()
  const next = new Map<string, SyncJob[]>()
  for (const job of trim(jobs)) {
    const officeId = queueDocId(officeIdOfJob(job))
    offices.add(officeId)
    next.set(officeId, [...(next.get(officeId) ?? []), job])
  }
  // An office that has just lost its last job still has to have that written.
  for (const known of jobsByOffice.keys()) offices.add(known)
  jobsByOffice = next
  announce()
  for (const officeId of offices) void saveOfficeQueue(officeId)
}

/** The remembered hashes: "this exact file, under this exact name, is already in the Drive". */
function readDone(): Record<string, string> {
  const all: Record<string, string> = {}
  for (const done of doneByOffice.values()) Object.assign(all, done)
  return all
}

function rememberDone(job: SyncJob, fileId: string) {
  const officeId = queueDocId(officeIdOfJob(job))
  const done = { ...(doneByOffice.get(officeId) ?? {}) }
  done[`${job.sha256}:${job.fileName}`] = fileId
  // Keep the map to something one document will hold: the newest 500 hashes.
  const keys = Object.keys(done)
  for (const key of keys.slice(0, Math.max(0, keys.length - 500))) delete done[key]
  doneByOffice = new Map(doneByOffice).set(officeId, done)
  void saveOfficeQueue(officeId)
}

/**
 * PHASE 63: watch the queue of every office named, LIVE, and stop when the ids change.
 *
 * The app calls this once it is signed in — with the office the person is working in, or with every
 * office for an owner and an admin — so the list on the Drive card and the count beside an invoice
 * are the same on every open device.
 */
export async function watchQueues(officeIds: string[]): Promise<() => void> {
  const wanted = [...new Set(officeIds.filter((id) => id !== undefined))].map(queueDocId)
  if (wanted.length === 0) return () => undefined
  const db = await firestoreDb()
  if (!db) return () => undefined
  const { doc, onSnapshot } = await import('firebase/firestore')
  const stops = wanted.map((officeId) =>
    onSnapshot(doc(db, QUEUE_COLLECTION, officeId), (snapshot) => {
      const data = snapshot.exists() ? (snapshot.data() as Record<string, unknown>) : {}
      const jobs = Array.isArray(data.jobs) ? (data.jobs as unknown[]).filter(isJob) : []
      const done =
        data.done && typeof data.done === 'object' ? (data.done as Record<string, string>) : {}
      // A job whose file this page queued and has not written yet is not thrown away by an older
      // answer from the server: whatever the document says is the truth for this office.
      jobsByOffice = new Map(jobsByOffice).set(officeId, jobs)
      doneByOffice = new Map(doneByOffice).set(officeId, done)
      announce()
    }),
  )
  return () => {
    for (const stop of stops) stop()
  }
}

function newId(officeId = ''): string {
  const office = officeId ? `${officeId}~` : ''
  return `${office}job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

interface CommonJob {
  invoiceNo: string
  /** The sub account the record belongs to, when the caller already knows it. */
  officeId?: string
  folder: FolderKey
  fileName: string
  mimeType: string
  label: string
  /** A repeat of this key is refused: that is how "written once" is guaranteed. */
  key?: string
  writtenBy?: string
}

/**
 * Which sub account a copy belongs to, by id and by nothing else.
 *
 * The caller's own answer wins; then the invoice's own sub account, when this device already
 * holds that invoice; then whichever sub account the person is writing in. A record that still
 * ends up with none is never sent anywhere — it waits, and the screen says so.
 */
function subAccountOf(input: { invoiceNo: string; officeId?: string }): string {
  if (input.officeId) return officeOfRecord(input.officeId)
  try {
    const invoice = listInvoices().find((item) => item.number === input.invoiceNo)
    if (invoice) return officeOfRecord(invoice.officeId || invoice.office?.officeId)
  } catch {
    /* no invoice store on this device: fall back to the sub account being written in */
  }
  return officeOfRecord(writingOffice())
}

/** The sub account a queued job's copy belongs to, worked out for a job queued before phase 41. */
function officeIdOfJob(job: SyncJob): string {
  return subAccountOf({ invoiceNo: job.invoiceNo, officeId: job.officeId })
}

function alreadyOwed(jobs: SyncJob[], input: CommonJob): SyncJob | null {
  if (input.key) {
    const found = jobs.find((job) => job.key === input.key)
    if (found) return found
  }
  return null
}

/**
 * Queue a small record. The bytes are the text itself, so this survives a reopen with no help.
 */
export async function enqueueText(
  input: CommonJob & { text: string; sha256?: string },
): Promise<SyncJob | null> {
  const jobs = readQueue()
  if (alreadyOwed(jobs, input)) return null
  const hash = input.sha256 ?? (await hashText(input.text))
  const duplicate = jobs.find(
    (job) => job.status === 'synced' && job.fileName === input.fileName && job.sha256 === hash,
  )
  if (duplicate) return null
  // The same bytes under the same name that Drive already holds are never sent again, even after
  // the old job has been trimmed from the list.
  if (readDone()[`${hash}:${input.fileName}`]) return null
  const job: SyncJob = {
    id: newId(),
    invoiceNo: input.invoiceNo,
    officeId: subAccountOf(input),
    kind: 'record',
    folder: input.folder,
    fileName: input.fileName,
    mimeType: input.mimeType,
    label: input.label,
    sha256: hash,
    size: input.text.length,
    status: 'pending',
    attempts: 0,
    error: null,
    createdAt: new Date().toISOString(),
    nextTryAt: new Date().toISOString(),
    syncedAt: null,
    text: input.text,
    key: input.key,
    writtenBy: input.writtenBy,
  }
  writeQueue([...jobs, job])
  // Phase 41: nothing at all is asked of Google from a browser any more. The copy is sent to the
  // key keeper, which holds the key for the sub accounts' own Google account.
  return job
}

/**
 * ITEM 13 — A SUB ACCOUNT'S OWN WAITING FILES, PUT BACK IN ITS OWN LIST.
 *
 * The person's complaint was that invoices they already raised (LOS-2026-0015, LOS-2026-0011 and a
 * shipment or two) had no line in their own office's waiting list, because nothing had ever queued
 * them: the queue only ever held what a press on this device created. So the office looked empty even
 * though its records existed.
 *
 * This is the backfill. For one office — never for "all offices", and never with an empty id — it
 * walks the invoices this device can see, keeps the ones belonging to that office, and queues a record
 * copy for each that has no copy owed yet. Its folder comes from the office's own set, and the job is
 * a one-write job keyed `backfill:<no>`, so running it twice, or on a second device, adds nothing.
 *
 * It uploads nothing and it asks Google nothing: it only writes the job into `syncQueues/{officeId}`,
 * where the card's waiting count reads it. The upload happens when someone presses Sync now with that
 * office connected, exactly as for any other waiting file.
 */
const backfilledOffices = new Set<string>()

export async function ensureQueuedForOffice(officeId: string, writtenBy = ''): Promise<number> {
  if (!officeId) return 0
  // Once per office per visit: opening the Drive card again must not walk every invoice again.
  if (backfilledOffices.has(officeId)) return 0
  let invoices: ReturnType<typeof listInvoices> = []
  try {
    invoices = listInvoices()
  } catch {
    return 0
  }
  // The invoices have not loaded yet: try again on the next call rather than marking it done.
  if (invoices.length === 0) return 0
  backfilledOffices.add(officeId)
  // An invoice whose own record says everything is in the Drive is never queued again. This is the
  // lasting memory: the queue itself forgets old finished jobs, the invoice does not.
  const mine = invoices.filter(
    (invoice) =>
      (invoice.officeId || invoice.office?.officeId) === officeId &&
      (invoice as unknown as { driveSyncStatus?: string }).driveSyncStatus !== 'synced',
  )
  let added = 0
  for (const invoice of mine) {
    const job = await enqueueText({
      invoiceNo: invoice.number,
      officeId,
      folder: 'incomingInvoices',
      fileName: `${invoice.number}.json`,
      mimeType: 'application/json',
      label: `${invoice.number} record`,
      text: JSON.stringify(invoice),
      key: `backfill:${invoice.number}`,
      writtenBy,
    })
    if (job) added += 1
  }
  return added
}

/** The hash of a file's bytes, as the recorders compute it elsewhere. */
async function hashBlob(blob: Blob): Promise<string> {
  try {
    const subtle = globalThis.crypto?.subtle
    if (!subtle) return `len${blob.size}`
    const bytes = await subtle.digest('SHA-256', await blob.arrayBuffer())
    return Array.from(new Uint8Array(bytes))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
  } catch {
    return `len${blob.size}`
  }
}

async function hashText(text: string): Promise<string> {
  try {
    const subtle = globalThis.crypto?.subtle
    if (!subtle) return `len${text.length}`
    const bytes = await subtle.digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(bytes))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
  } catch {
    return `len${text.length}`
  }
}

/**
 * Queue a file. Its bytes go to that office's own waiting list in Firestore (see blobstore.ts), so
 * they survive a reload and travel with the office rather than the device. The hash is what stops an
 * unchanged file being uploaded a second time.
 *
 * ITEM 19 adds two rules here: a picture is compressed to under 700 KB before it is stored, and a
 * video is never stored — it becomes a link on the invoice instead.
 */
export async function enqueueBlob(
  input: CommonJob & { blob: Blob; sha256: string },
): Promise<SyncJob | null> {
  const jobs = readQueue()
  if (alreadyOwed(jobs, input)) return null
  const done = readDone()
  if (done[`${input.sha256}:${input.fileName}`]) return null
  const duplicate = jobs.find((job) => job.fileName === input.fileName && job.sha256 === input.sha256)
  if (duplicate) return null

  const officeId = subAccountOf(input)

  // ITEM 19 — a video is added as a link, never as a file. Nothing is stored and the line says so.
  if (input.mimeType.startsWith('video/')) {
    const now = new Date().toISOString()
    const asLink: SyncJob = {
      id: newId(officeId),
      invoiceNo: input.invoiceNo,
      officeId,
      kind: 'video',
      folder: input.folder,
      fileName: input.fileName,
      mimeType: input.mimeType,
      label: input.label,
      sha256: input.sha256,
      size: input.blob.size,
      status: 'failed',
      attempts: MAX_AUTO_TRIES,
      error: 'A video is added to the invoice as a link, never stored as a file. Paste the link on the invoice instead.',
      createdAt: now,
      nextTryAt: now,
      syncedAt: null,
      failedAt: now,
      missing: false,
      blobId: '',
      key: input.key,
      writtenBy: input.writtenBy,
    }
    writeQueue([...jobs, asLink])
    announce()
    return asLink
  }

  // 20 MB is the ceiling for every file, checked here so it is refused before anything is sent:
  // no bytes are kept, no upload is tried, and the line says exactly why, with the time.
  if (input.blob.size > MAX_FILE_BYTES) {
    const now = new Date().toISOString()
    const refused: SyncJob = {
      id: newId(officeId),
      invoiceNo: input.invoiceNo,
      officeId,
      kind: input.folder === 'images' ? 'image' : input.mimeType === 'application/pdf' ? 'pdf' : 'record',
      folder: input.folder,
      fileName: input.fileName,
      mimeType: input.mimeType,
      label: input.label,
      sha256: input.sha256,
      size: input.blob.size,
      status: 'failed',
      attempts: MAX_AUTO_TRIES,
      error: TOO_LARGE_MESSAGE,
      createdAt: now,
      nextTryAt: now,
      syncedAt: null,
      failedAt: now,
      missing: false,
      blobId: '',
      key: input.key,
      writtenBy: input.writtenBy,
    }
    writeQueue([...jobs, refused])
    announce()
    return refused
  }

  /* ITEM 19 — a picture is brought under 700 KB before it becomes a Firestore record. */
  const stored = await compressPicture(input.blob)
  const id = blobIdFor(officeId, `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`)
  const kept = await putPending(id, stored, input.fileName)
  const job: SyncJob = {
    id,
    invoiceNo: input.invoiceNo,
    officeId: subAccountOf(input),
    kind: input.folder === 'images' ? 'image' : input.folder === 'videos' ? 'video' : input.mimeType === 'application/pdf' ? 'pdf' : 'record',
    folder: input.folder,
    fileName: input.fileName,
    mimeType: input.mimeType,
    label: input.label,
    sha256: input.sha256,
    size: input.blob.size,
    status: 'pending',
    attempts: 0,
    error: kept
      ? null
      : 'This browser could not keep the file in its own storage, so attach it again when the connection is back.',
    createdAt: new Date().toISOString(),
    nextTryAt: new Date().toISOString(),
    syncedAt: null,
    blobId: id,
    key: input.key,
    writtenBy: input.writtenBy,
  }
  writeQueue([...jobs, { ...job, status: kept ? 'pending' : 'failed', attempts: kept ? 0 : MAX_AUTO_TRIES }])
  // Phase 41: this used to be the "right after a Save" moment when Google could be asked quietly.
  // Nothing is asked of Google from a browser any more; the copy goes to the key keeper instead.
  return job
}

export function listJobs(): SyncJob[] {
  return readQueue()
}

export function jobsFor(invoiceNo: string): SyncJob[] {
  return readQueue().filter((job) => job.invoiceNo === invoiceNo)
}

export interface SyncSummary {
  total: number
  pending: number
  syncing: number
  synced: number
  waiting: number
  failed: number
}

export function summarise(jobs: SyncJob[] = readQueue()): SyncSummary {
  const summary: SyncSummary = { total: jobs.length, pending: 0, syncing: 0, synced: 0, waiting: 0, failed: 0 }
  for (const job of jobs) summary[job.status] += 1
  return summary
}

/**
 * The invoice's own line: Synced only when every one of its files is verified in the Drive,
 * otherwise "Partly synced (2 of 3)".
 */
export function invoiceLine(jobs: SyncJob[]): string {
  const done = jobs.filter((job) => job.status === 'synced').length
  const total = jobs.length
  if (total === 0) return 'No files yet'
  return done === total ? `Synced (${done} of ${total})` : `Partly synced (${done} of ${total})`
}

/** One invoice's line in the list: "2 of 5 files in the Drive, 1 waiting, 1 failed". */
export function invoiceState(invoiceNo: string): { status: SyncStatus; summary: SyncSummary } {
  const summary = summarise(jobsFor(invoiceNo))
  if (summary.failed > 0) return { status: 'failed', summary }
  if (summary.pending + summary.syncing + summary.waiting > 0) return { status: 'pending', summary }
  if (summary.synced > 0) return { status: 'synced', summary }
  return { status: 'pending', summary }
}

/**
 * Ask the invoice's Drive folder whether this exact file is already there.
 *
 *   found    — it is there, under the same name, with the same size or the same SHA-256;
 *   missing  — Drive was asked and said no, which is the only case a Re-upload is offered;
 *   unknown  — the check itself could not run, so nothing may be called Failed on that ground.
 */
async function lookInDrive(
  job: SyncJob,
): Promise<{ at: 'found'; fileId: string } | { at: 'missing' } | { at: 'unknown'; needsSignIn: boolean }> {
  const officeId = officeIdOfJob(job)
  if (!officeId) return { at: 'missing' }
  try {
    const found = await findSharedFile({
      officeId,
      folder: job.folder,
      name: job.fileName,
      size: job.size,
      sha256: job.sha256,
    })
    return found ? { at: 'found', fileId: found.id } : { at: 'missing' }
  } catch (cause) {
    // The look-up could not be answered: the copy is simply sent, and the Worker reuses a file
    // that is already there under the same name, so nothing is ever written twice.
    return { at: 'unknown', needsSignIn: cause instanceof SharedDriveError && cause.problem === 'unreachable' }
  }
}

let running: Promise<void> | null = null

/**
 * Send what is owed, one file at a time. Called by the Retry button, when the connection comes
 * back, and on a slow timer while the app is open. PHASE 12: the timer never asks Google without
 * the gate in data/drive.ts, so a pass with no token simply leaves every file where it is.
 */
export function runSync(): Promise<void> {
  if (running) return running
  running = (async () => {
    let jobs = readQueue()
    const now = () => new Date().toISOString()
    for (const job of jobs) {
      if (job.status === 'synced' || job.status === 'syncing') continue
      if (job.attempts >= MAX_AUTO_TRIES && job.status === 'failed') continue
      if (job.nextTryAt && job.nextTryAt > now()) continue

      // Phase 41: nothing is sent to Google from this browser. A copy waits — with the real reason
      // on the screen, never "Failed" — until the sub accounts' Google Drive is connected and this
      // sub account has its folders. Nothing is ever lost, and a wait is never a failure.
      const ready = await sharedReadiness(officeIdOfJob(job))
      if (!ready.ready) {
        update(job.id, {
          status: 'pending',
          error: ready.reason,
          nextTryAt: new Date(Date.now() + 60_000).toISOString(),
        })
        jobs = readQueue()
        noteOnInvoice(job.invoiceNo)
        break
      }

      jobs = update(job.id, { status: 'syncing', error: null })
      const body = job.text !== undefined ? job.text : job.blobId ? await readPending(job.blobId) : null
      if (body === null) {
        update(job.id, {
          status: 'failed',
          attempts: MAX_AUTO_TRIES,
          error: 'The file is no longer in this browser. Attach it again on the invoice.',
          failedAt: now(),
          missing: true,
        })
        noteOnInvoice(job.invoiceNo)
        continue
      }

      // A file that was tried before may already be in the Drive — Google can take a file whose
      // answer never arrives. It is looked for by its exact name, and its size or hash, so the
      // same bytes are never sent twice.
      if (job.attempts > 0) {
        const seen = await lookInDrive(job)
        if (seen.at === 'found') {
          rememberDone(job, seen.fileId)
          if (job.blobId && job.kind !== 'image') await dropPending(job.blobId)
          update(job.id, {
            status: 'synced',
            syncedAt: now(),
            error: null,
            failedAt: null,
            missing: false,
          })
          jobs = readQueue()
          noteOnInvoice(job.invoiceNo)
          continue
        }
        if (seen.at === 'unknown' && seen.needsSignIn) {
          update(job.id, {
            status: 'waiting',
            error: 'Waiting for Google',
            nextTryAt: new Date(Date.now() + 30_000).toISOString(),
          })
          jobs = readQueue()
          noteOnInvoice(job.invoiceNo)
          break
        }
      }

      try {
        const uploaded = await uploadToDrive({
          officeId: officeIdOfJob(job),
          folder: job.folder,
          name: job.fileName,
          mimeType: job.mimeType,
          body,
          appProperties: {
            invoiceNo: job.invoiceNo,
            lsInvoiceKey: job.key ?? '',
            lsInvoiceSha256: job.sha256,
          },
        })
        rememberDone(job, uploaded.id)
        // Pictures stay in the browser's store until the paid PDF has been made from them, so
        // the invoice can still be stamped paid when the connection has gone. Everything else
        // is let go the moment Drive has it.
        if (job.blobId && job.kind !== 'image') await dropPending(job.blobId)
        update(job.id, {
          status: 'synced',
          syncedAt: now(),
          error: null,
          failedAt: null,
          missing: false,
          attempts: job.attempts + 1,
        })
        jobs = readQueue()
        noteOnInvoice(job.invoiceNo)
      } catch (cause) {
        const attempts = job.attempts + 1
        const signIn = cause instanceof DriveError && cause.kind === 'needs-sign-in'
        if (signIn) {
          // Nothing reached the Drive and nothing is lost: this is a wait, not a failure.
          update(job.id, {
            status: 'waiting',
            error: 'Waiting for Google',
            attempts,
            nextTryAt: new Date(Date.now() + 30_000).toISOString(),
          })
          jobs = readQueue()
          noteOnInvoice(job.invoiceNo)
          break
        }

        const reason = plainReason(cause)
        // Before anything is called Failed, Drive is asked whether the file is there after all.
        const seen = await lookInDrive(job)
        if (seen.at === 'found') {
          rememberDone(job, seen.fileId)
          if (job.blobId && job.kind !== 'image') await dropPending(job.blobId)
          update(job.id, {
            status: 'synced',
            syncedAt: now(),
            error: null,
            failedAt: null,
            missing: false,
            attempts,
          })
          writeAudit({
            action: 'sync.verified',
            actorEmail: job.writtenBy ?? '',
            target: job.invoiceNo,
            detail: `${job.label} (${job.fileName}) was already in ${job.folder}, so it was not sent a second time`,
          })
          jobs = readQueue()
          noteOnInvoice(job.invoiceNo)
          continue
        }
        if (seen.at === 'unknown' && seen.needsSignIn) {
          update(job.id, {
            status: 'waiting',
            error: 'Waiting for Google',
            attempts,
            nextTryAt: new Date(Date.now() + 30_000).toISOString(),
          })
          jobs = readQueue()
          noteOnInvoice(job.invoiceNo)
          break
        }

        const waitMinutes = Math.min(30, 2 ** attempts)
        const nextTry = new Date(Date.now() + waitMinutes * 60_000)
        update(job.id, {
          status: 'failed',
          attempts,
          error: reason,
          failedAt: now(),
          missing: seen.at === 'missing',
          nextTryAt: nextTry.toISOString(),
        })
        if (attempts === 1 || attempts % 3 === 0) {
          writeAudit({
            action: 'sync.failed',
            actorEmail: job.writtenBy ?? '',
            target: job.invoiceNo,
            detail: `${job.label} (${job.fileName}) did not reach ${job.folder}: ${reason}`,
          })
        }
        jobs = readQueue()
        noteOnInvoice(job.invoiceNo)
      }
    }
  })()
    .catch(() => undefined)
    .finally(() => {
      running = null
      announce()
    })
  return running
}

/**
 * Write the invoice's own driveSyncStatus after each job: pending while anything is still owed,
 * failed if something gave up, synced once everything is in the Drive. The invoice screen and
 * the Drive panel both read this, so they can never disagree.
 */
async function noteOnInvoice(invoiceNo: string): Promise<void> {
  if (!invoiceNo) return
  const state = invoiceState(invoiceNo)
  const status: DriveSyncStatus =
    state.summary.failed > 0
      ? 'failed'
      : state.summary.pending > 0 || state.summary.syncing > 0 || state.summary.waiting > 0
        ? 'pending'
        : 'synced'
  try {
    await setDriveSyncStatus(invoiceNo, status)
  } catch {
    /* the Drive copy is the record of truth; a closed store must not stop the queue */
  }
}

function update(id: string, patch: Partial<SyncJob>): SyncJob[] {  const jobs = readQueue().map((job) => (job.id === id ? { ...job, ...patch } : job))
  writeQueue(jobs)
  return jobs
}

/**
 * The paid PDF has been made from this invoice's pictures, so the copies kept for it can go.
 * Called once, right after the PDF is queued.
 */
export async function releaseInvoiceImages(invoiceNo: string): Promise<void> {
  for (const job of readQueue()) {
    if (job.invoiceNo !== invoiceNo || job.kind !== 'image' || !job.blobId) continue
    await dropPending(job.blobId)
    update(job.id, { blobId: undefined })
  }
}

/** Try this one again now, whatever its delay. */
export async function retryJob(id: string): Promise<void> {
  const job = readQueue().find((item) => item.id === id)
  if (!job) return
  update(id, { status: 'pending', attempts: 0, error: null, nextTryAt: new Date().toISOString() })
  writeAudit({
    action: 'sync.retried',
    actorEmail: job.writtenBy ?? '',
    target: job.invoiceNo,
    detail: `${job.label} (${job.fileName}) was put back in the queue by hand`,
  })
  await runSync()
}

/** Every job that stopped trying, put back. With an invoice number, only that invoice's. */
export async function retryAllFailed(invoiceNo?: string): Promise<void> {
  for (const job of readQueue()) {
    if (job.status !== 'failed') continue
    if (invoiceNo && job.invoiceNo !== invoiceNo) continue
    update(job.id, { status: 'pending', attempts: 0, error: null, nextTryAt: new Date().toISOString() })
  }
  await runSync()
}

/**
 * The names of the files taken off this invoice since. Nothing in the Drive is ever deleted:
 * a removed picture is one the invoice no longer lists, and the record says so.
 */
export function removedNames(invoiceNo: string): Set<string> {
  const names = new Set<string>()
  for (const job of readQueue()) {
    if (job.invoiceNo === invoiceNo && job.removedFromInvoice) names.add(job.fileName)
  }
  return names
}

/**
 * Take a photo (or a video) off the invoice. A file that never reached the Drive is simply
 * dropped from the queue; one already in the Drive is marked as no longer on the invoice and
 * left there untouched.
 */
export function removeMediaFromInvoice(invoiceNo: string, fileName: string): void {
  const jobs = readQueue()
  const job = jobs.find((item) => item.invoiceNo === invoiceNo && item.fileName === fileName)
  if (!job) return
  if (job.status !== 'synced') {
    writeQueue(jobs.filter((item) => item.id !== job.id))
    return
  }
  update(job.id, { removedFromInvoice: true })
}

/**
 * Re-upload one file that is genuinely missing from the Drive, under the very same name, so the
 * invoice's numbering does not change. The Drive is asked first: a file that is already there is
 * marked Synced and never written a second time.
 */
export async function reuploadFile(input: {
  /** The sub account the file belongs to, when the caller already knows it. */
  officeId?: string
  invoiceNo: string
  fileName: string
  folder: FolderKey
  mimeType: string
  blob: Blob
  label: string
  writtenBy?: string
}): Promise<void> {
  const hash = await hashBlob(input.blob)
  try {
    const already = await findSharedFile({
      officeId: subAccountOf(input),
      folder: input.folder,
      name: input.fileName,
      size: input.blob.size,
      sha256: hash,
    })
    if (already) {
      for (const job of readQueue()) {
        if (job.invoiceNo === input.invoiceNo && job.fileName === input.fileName) {
          update(job.id, {
            status: 'synced',
            syncedAt: new Date().toISOString(),
            error: null,
            failedAt: null,
            missing: false,
          })
        }
      }
      writeAudit({
        action: 'sync.verified',
        actorEmail: input.writtenBy ?? '',
        target: input.invoiceNo,
        detail: `${input.label} (${input.fileName}) was already in ${input.folder}, so nothing was sent twice`,
      })
      noteOnInvoice(input.invoiceNo)
      announce()
      return
    }
  } catch {
    /* the look-up could not run: the file is sent as asked, the same way as before */
  }
  const jobs = readQueue().filter(
    (job) => !(job.invoiceNo === input.invoiceNo && job.fileName === input.fileName),
  )
  writeQueue(jobs)
  await enqueueBlob({
    invoiceNo: input.invoiceNo,
    officeId: subAccountOf(input),
    folder: input.folder,
    fileName: input.fileName,
    mimeType: input.mimeType,
    blob: input.blob,
    sha256: hash,
    label: input.label,
    writtenBy: input.writtenBy,
  })
  writeAudit({
    action: 'sync.retried',
    actorEmail: input.writtenBy ?? '',
    target: input.invoiceNo,
    detail: `${input.label} (${input.fileName}) was attached again by hand`,
  })
  await runSync()
}

/**
 * PHASE 54, "Sync now": one pass over THIS office's own queue, right now, and how many records it
 * sent. Nothing is deleted and nothing is reset — a job that still cannot go keeps its place, its
 * tries and its reason, and the card says so. Another office's queue is never touched.
 */
export interface SyncNowResult {
  sent: number
  waiting: number
  reason: string
}

/**
 * PHASE 56 — this office's own Drive folder, made now if it has none. Used by "Sync now" so that one
 * press is enough to get LOS / PH / ABJ and its six folders. A failure here is a wait, not a fault:
 * every record stays queued and the card says plainly that it is still waiting.
 */
async function ensureOfficeFolderNow(officeId: string): Promise<void> {
  if (!officeId) return
  try {
    const kept = await loadSubFolders(officeId)
    if (kept && kept.root && SUB_FOLDER_KEYS.every((key) => kept.folders[key])) return
    const office = findOffice(officeId)
    if (!office) return
    await ensureSubFolders({ id: office.id, orgId: office.orgId, name: office.name, prefix: office.prefix })
  } catch {
    /* the Drive is not reachable just now: nothing is lost, and Sync now can be pressed again */
  }
}

export async function syncNowForOffice(officeId: string): Promise<SyncNowResult> {
  const mineNow = () => readQueue().filter((job) => officeIdOfJob(job) === officeId)
  const sentBefore = mineNow().filter((job) => job.status === 'synced').length
  // PHASE 56 — "Sync now" makes this office's OWN folder first, if it has none yet: a folder at the
  // top of the account named only with its invoice code, holding the six folders. Repeating it uses
  // the ids already saved, so a second press cannot make a second folder.
  await ensureOfficeFolderNow(officeId)
  const ready = await sharedReadiness(officeId)
  if (!ready.ready) {
    return { sent: 0, waiting: mineNow().filter((job) => job.status !== 'synced').length, reason: ready.reason }
  }
  for (const job of mineNow()) {
    if (job.status === 'synced') continue
    if (job.missing) continue
    if (job.status === 'failed' && job.attempts >= MAX_AUTO_TRIES) continue
    update(job.id, { status: 'pending', error: null, nextTryAt: new Date(Date.now() - 1000).toISOString() })
  }
  await runSync()
  const after = mineNow()
  const sent = Math.max(0, after.filter((job) => job.status === 'synced').length - sentBefore)
  const left = after.filter((job) => job.status !== 'synced')
  const reason = left.find((job) => job.error)?.error ?? (left.length ? 'Waiting for the next try.' : '')
  return { sent, waiting: left.length, reason }
}

/**
 * A fresh token is in hand, so everything that was waiting for Google carries on by itself, from
 * exactly where it stopped: waiting jobs are put back at the front of the line.
 */
export async function resumeWaiting(): Promise<void> {
  let changed = false
  for (const job of readQueue()) {
    if (job.status !== 'waiting') continue
    update(job.id, {
      status: 'pending',
      error: null,
      nextTryAt: new Date(Date.now() - 1000).toISOString(),
    })
    changed = true
  }
  if (changed) announce()
  await runSync()
}

let timer: number | null = null

/**
 * Run while the app is open: a pass at once, then every 20 seconds, and immediately whenever
 * the phone says the connection is back.
 */
export function startSync(): () => void {
  if (typeof window === 'undefined') return () => undefined
  const tick = () => {
    void runSync()
  }
  tick()
  timer = window.setInterval(tick, 20_000)
  window.addEventListener('online', tick)
  return () => {
    if (timer !== null) window.clearInterval(timer)
    timer = null
    window.removeEventListener('online', tick)
  }
}

/** The sentence a person reads for one file's state. */
export function statusWord(status: SyncStatus): string {
  switch (status) {
    case 'synced':
      return 'In the Drive'
    case 'syncing':
      return 'Sending…'
    case 'failed':
      return 'Failed'
    case 'waiting':
      // Phase 10: waiting for a fresh Google token is a few quiet seconds, not a fault to
      // explain. The file keeps its place and the row reads as still on its way.
      return 'Syncing…'
    default:
      return 'Waiting'
  }
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}