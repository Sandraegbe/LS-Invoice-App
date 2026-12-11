/**
 * PAYMENTS WAITING FOR THE OWNER OR AN ADMIN TO CONFIRM (goes in src\data).
 *
 * When an office records a payment, one small record is written here, one per payment:
 *
 *   paymentChecks/{invoiceId}_{paymentNo}
 *
 * The owner and the admins see it as a pop-up and answer by typing one of three phrases:
 *   Payment confirmed       the Paid stamp goes on and the client's copy may go to the Drive
 *   Payment not confirmed   nothing is stamped and nothing goes to the Drive
 *   Wait                    asked again after half an hour
 *
 * Nothing else about the invoice is written here. The stamp itself is switched on through the same
 * setPaidStamp every other Paid stamp goes through.
 */

import { firestoreDb } from '../lib/firebase'
import { currentUser } from './auth'
import type { Invoice, Payment } from './invoices'
import { ringOwners } from './push'

export const PAYMENT_CHECKS_COLLECTION = 'paymentChecks'

export type PaymentDecision = 'pending' | 'confirmed' | 'not-confirmed' | 'wait'

export interface PaymentCheck {
  id: string
  orgId: string
  invoiceId: string
  invoiceNo: string
  clientName: string
  officeId: string
  officeName: string
  /** 'payment' (default) or 'treat-unpaid': the same pop-up serves both. */
  kind?: 'payment' | 'treat-unpaid' | 'free-handover'
  paymentNo: number
  amountKobo: number
  method: string
  recordedBy: string
  decision: PaymentDecision
  /** True while the answer is still pending or told to wait; the owner's query reads only these. */
  open: boolean
  snoozeUntil: string
  decidedBy: string
  decidedAt: string
  createdAt: string
}

/** The three phrases, as typed, and what each one means. Case and spacing do not matter. */
export function decisionOf(typed: string): PaymentDecision | null {
  const word = typed.trim().toLowerCase().replace(/\s+/g, ' ')
  if (word === 'payment confirmed') return 'confirmed'
  if (word === 'payment not confirmed') return 'not-confirmed'
  if (word === 'wait') return 'wait'
  return null
}

/** One record for one payment. A payment that already has one is left exactly as it is. */
export async function createPaymentCheck(invoice: Invoice, payment: Payment | null, actorEmail: string): Promise<void> {
  if (!payment) return
  const db = await firestoreDb()
  if (!db) return
  const orgId = currentUser()?.orgId || invoice.orgId
  if (!orgId) return
  const paymentNo = invoice.payments.length
  const id = `${invoice.id}_${paymentNo}`
  try {
    const { doc, getDoc, setDoc } = await import('firebase/firestore')
    const ref = doc(db, PAYMENT_CHECKS_COLLECTION, id)
    if ((await getDoc(ref)).exists()) return
    const row: Omit<PaymentCheck, 'id'> = {
      orgId,
      invoiceId: invoice.id,
      invoiceNo: invoice.number,
      clientName: invoice.clientName || '',
      officeId: invoice.officeId || '',
      officeName: invoice.officeName || '',
      paymentNo,
      amountKobo: payment.amountKobo,
      method: String(payment.method ?? ''),
      recordedBy: actorEmail,
      decision: 'pending',
      open: true,
      snoozeUntil: '',
      decidedBy: '',
      decidedAt: '',
      createdAt: new Date().toISOString(),
    }
    await setDoc(ref, row)
    void ringOwners(id)
  } catch {
    /* the payment itself is already saved; a record that could not be written is simply not asked about */
  }
}

/** The office pressed Treat Unpaid: tell the owner and the admins, so they can decline. */
export async function createTreatCheck(invoice: Invoice, actorEmail: string): Promise<void> {
  const db = await firestoreDb()
  if (!db) return
  const orgId = currentUser()?.orgId || invoice.orgId
  if (!orgId) return
  try {
    const { doc, setDoc } = await import('firebase/firestore')
    const row: Omit<PaymentCheck, 'id'> = {
      orgId,
      kind: 'treat-unpaid',
      invoiceId: invoice.id,
      invoiceNo: invoice.number,
      clientName: invoice.clientName || '',
      officeId: invoice.officeId || '',
      officeName: invoice.officeName || '',
      paymentNo: 0,
      amountKobo: invoice.balanceKobo,
      method: '',
      recordedBy: actorEmail,
      decision: 'pending',
      open: true,
      snoozeUntil: '',
      decidedBy: '',
      decidedAt: '',
      createdAt: new Date().toISOString(),
    }
    const checkId = `treat_${invoice.id}_${Date.now()}`
    await setDoc(doc(db, PAYMENT_CHECKS_COLLECTION, checkId), row)
    void ringOwners(checkId)
  } catch {
    /* the request itself is saved on the invoice; the alert is the part that failed */
  }
}

/** Items were handed over with the balance ticked "Discounted or free": tell the owner and the admins. */
export async function createFreeCheck(invoice: Invoice, actorEmail: string): Promise<void> {
  const db = await firestoreDb()
  if (!db) return
  const orgId = currentUser()?.orgId || invoice.orgId
  if (!orgId) return
  try {
    const { doc, setDoc } = await import('firebase/firestore')
    const row: Omit<PaymentCheck, 'id'> = {
      orgId,
      kind: 'free-handover',
      invoiceId: invoice.id,
      invoiceNo: invoice.number,
      clientName: invoice.clientName || '',
      officeId: invoice.officeId || '',
      officeName: invoice.officeName || '',
      paymentNo: 0,
      amountKobo: invoice.balanceKobo,
      method: '',
      recordedBy: actorEmail,
      decision: 'pending',
      open: true,
      snoozeUntil: '',
      decidedBy: '',
      decidedAt: '',
      createdAt: new Date().toISOString(),
    }
    const checkId = `free_${invoice.id}_${Date.now()}`
    await setDoc(doc(db, PAYMENT_CHECKS_COLLECTION, checkId), row)
    void ringOwners(checkId)
  } catch {
    /* the collection itself is saved; the alert is the part that failed */
  }
}

/** Listen to the payments still waiting for an answer in this business. Returns the way to stop. */
export async function watchOpenPaymentChecks(
  orgId: string,
  onChange: (rows: PaymentCheck[]) => void,
): Promise<() => void> {
  const db = await firestoreDb()
  if (!db || !orgId) return () => undefined
  const { collection, onSnapshot, query, where } = await import('firebase/firestore')
  return onSnapshot(
    query(collection(db, PAYMENT_CHECKS_COLLECTION), where('orgId', '==', orgId), where('open', '==', true)),
    (snapshot) => {
      const rows = snapshot.docs
        .map((row) => ({ ...(row.data() as Omit<PaymentCheck, 'id'>), id: row.id }))
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      onChange(rows)
    },
    () => onChange([]),
  )
}

/** Write the answer. Only these fields change. */
export async function answerPaymentCheck(
  id: string,
  decision: Exclude<PaymentDecision, 'pending'>,
  by: string,
): Promise<void> {
  const db = await firestoreDb()
  if (!db) throw new Error('The database is not connected.')
  const { doc, updateDoc } = await import('firebase/firestore')
  const now = new Date()
  await updateDoc(doc(db, PAYMENT_CHECKS_COLLECTION, id), {
    decision,
    open: decision === 'wait',
    snoozeUntil: decision === 'wait' ? new Date(now.getTime() + 30 * 60_000).toISOString() : '',
    decidedBy: by,
    decidedAt: now.toISOString(),
  })
}