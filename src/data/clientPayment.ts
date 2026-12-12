/**
 * RECORDING A PAYMENT ON THE BUSINESS'S GOOGLE SHEET (write side)
 *
 * When money is recorded against an invoice, the client's row on the business's Google Sheet is
 * brought up to date: TOTAL AMOUNT SPENT (what they have paid across every invoice) and
 * OUTSTANDING BALANCE (what they still owe across every invoice). The numbers are worked out in
 * the app, from the client's own invoices, so the sheet mirrors what the app holds.
 *
 * The body is ONE JSON object keyed by the sheet's OWN column names — NAME, PHONE NUMBER,
 * EMAIL ADDRESS, TOTAL AMOUNT SPENT, OUTSTANDING BALANCE — and PHONE NUMBER is the key: the row
 * with that number is updated, so the number is the client's identity on the sheet. Money is sent
 * in Naira (the app keeps whole kobo; the sheet keeps Naira), as a number, not a formatted string.
 *
 * No key or token is sent: the webhook is a plain public address, like the client ones.
 */
import { clientsPaymentsWebhookUrl } from '../lib/env'
import { listInvoices } from './invoices'
import { findClientByPhone } from './clients'

/** The client's money, in Naira, as the sheet's own columns name it. */
export interface SheetPaymentDraft {
  name: string
  phone: string
  email: string
  totalSpentNaira: number
  outstandingNaira: number
}

/** A write either reached the sheet or says, in a plain sentence, why it did not. */
export type SheetPaymentWrite = { ok: true } | { ok: false; error: string }

const NOT_SET_UP = 'The Google Sheet is not set up for payments yet.'
const REACH_FAILED = 'The Google Sheet could not be reached; the payment is saved here.'
/** How long a write waits for an answer before giving up politely. */
const ANSWER_MS = 15_000

/** Naira with at most two decimal places, so a whole amount reads as 1250 and not 1250.00. */
function naira(value: number): number {
  return Math.round(value * 100) / 100
}

/** The row as the sheet keeps it: the client's money, keyed by the sheet's column names. */
export function sheetPaymentBody(draft: SheetPaymentDraft): Record<string, string | number> {
  return {
    NAME: draft.name.trim(),
    'PHONE NUMBER': draft.phone.trim(),
    'EMAIL ADDRESS': draft.email.trim(),
    'TOTAL AMOUNT SPENT': naira(draft.totalSpentNaira),
    'OUTSTANDING BALANCE': naira(draft.outstandingNaira),
  }
}

/**
 * The client's totals across every invoice of theirs, in Naira: what they have paid (spent) and
 * what remains owed (outstanding). Read from the app's own invoices, and kept in whole kobo until
 * the last moment.
 */
export function clientMoneyTotals(
  orgId: string,
  clientId: string,
): { totalSpentNaira: number; outstandingNaira: number } {
  let paidKobo = 0
  let owedKobo = 0
  for (const invoice of listInvoices(orgId)) {
    if (invoice.clientId !== clientId) continue
    paidKobo += Math.max(0, invoice.paidKobo)
    owedKobo += Math.max(0, invoice.balanceKobo)
  }
  return { totalSpentNaira: paidKobo / 100, outstandingNaira: owedKobo / 100 }
}

/**
 * Send one client's money to the sheet, matched by phone number. The name and email are taken from
 * the saved client where one is found, falling back to the invoice's own copy of the name.
 */
export async function sendPaymentToSheet(draft: SheetPaymentDraft): Promise<SheetPaymentWrite> {
  if (!clientsPaymentsWebhookUrl) return { ok: false, error: NOT_SET_UP }
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), ANSWER_MS)
  try {
    const response = await fetch(clientsPaymentsWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(sheetPaymentBody(draft)),
      signal: stop.signal,
      cache: 'no-store',
    })
    if (!response.ok) return { ok: false, error: `The Google Sheet answered ${response.status}.` }
    return { ok: true }
  } catch {
    return { ok: false, error: REACH_FAILED }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Bring a client's row up to date after a payment: work out their totals from every invoice of
 * theirs and send them, matched by phone number. Called with the invoice's own copy of the client
 * name and number, so it still works when no client record is found.
 */
export async function recordPaymentOnSheet(
  orgId: string,
  clientId: string,
  clientName: string,
  clientPhone: string,
): Promise<SheetPaymentWrite> {
  if (!clientsPaymentsWebhookUrl) return { ok: false, error: NOT_SET_UP }
  const client = findClientByPhone(clientPhone)
  const totals = clientMoneyTotals(orgId, clientId)
  return sendPaymentToSheet({
    name: client?.name || clientName,
    phone: client?.phone || clientPhone,
    email: client?.email ?? '',
    ...totals,
  })
}
