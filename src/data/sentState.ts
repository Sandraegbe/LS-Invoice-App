/**
 * Whether an invoice has gone to its client, and how (goes in src\data).
 *
 * An invoice counts as sent when either the office pressed Send on WhatsApp (the invoice's own
 * sentAt), or the client's copy has been queued for, or has reached, Incoming Invoices in the Drive.
 * Both are read from records the app already keeps, so nothing new is written anywhere.
 */
import type { Invoice } from './invoices'
import { listJobs } from './sync'

export interface SentState {
  sent: boolean
  text: string
}

export function sentState(invoice: Invoice): SentState {
  const copies = listJobs().filter(
    (job) => job.invoiceNo === invoice.number && job.folder === 'incomingInvoices' && job.kind === 'pdf',
  )
  const inDrive = copies.some((job) => job.status === 'synced')
  if (invoice.sentAt && inDrive) return { sent: true, text: 'sent on WhatsApp and in Drive' }
  if (invoice.sentAt) return { sent: true, text: 'sent on WhatsApp' }
  if (inDrive) return { sent: true, text: 'sent through Drive' }
  if (copies.length > 0) return { sent: true, text: 'on its way through Drive' }
  return { sent: false, text: 'not sent' }
}
