/**
 * ADDING A CLIENT TO THE BUSINESS'S GOOGLE SHEET (write side)
 *
 * The sheet is the business's client list, kept by hand in Google Sheets. clientLookup.ts reads
 * rows that match a search; this file is the other direction: when a client is added in the app,
 * the same details are sent to a second n8n webhook that writes the row into the sheet.
 *
 * The body is ONE JSON object keyed by the sheet's OWN column names — NAME, PHONE NUMBER,
 * EMAIL ADDRESS, HOME ADDRESS, LOCATION, GENDER, SOCIAL MEDIA HANDLE, PREFERRED CONTACT CHANNEL,
 * HOW THEY HEARD ABOUT US, CUSTOMER TYPE, CUSTOMER STATUS, FREQUENT SERVICES, NOTES — so the
 * Google Sheets node can map them by name. PHONE NUMBER is the key: the row with that number is
 * updated, or a new one is added, so the number is the client's identity on the sheet.
 *
 * No key or token is sent: the webhook is a plain public address, like the lookup one.
 */
import { clientsUpdateWebhookUrl } from '../lib/env'

/** The fields the Add-a-client form collects, named in the sheet's own words. */
export interface SheetClientDraft {
  name: string
  phone: string
  email: string
  address: string
  location: string
  gender: string
  socialHandle: string
  preferredChannel: string
  heardAbout: string
  customerType: string
  customerStatus: string
  frequentServices: string
  notes: string
}

/** A write either reached the sheet — with the sheet's own reply — or says why it did not. */
export type SheetWrite = { ok: true; message: string } | { ok: false; error: string }

const NOT_SET_UP = 'The Google Sheet is not set up for adding clients yet.'
const REACH_FAILED = 'The Google Sheet could not be reached. The client is saved here and can be sent again.'
/** How long a write waits for an answer before giving up politely. */
const ANSWER_MS = 15_000

/** The row as the sheet keeps it: the form's fields, keyed by the sheet's column names. */
export function sheetClientBody(draft: SheetClientDraft): Record<string, string> {
  const at = (value: string) => value.trim()
  return {
    NAME: at(draft.name),
    'PHONE NUMBER': at(draft.phone),
    'EMAIL ADDRESS': at(draft.email),
    'HOME ADDRESS': at(draft.address),
    LOCATION: at(draft.location),
    GENDER: at(draft.gender),
    'SOCIAL MEDIA HANDLE': at(draft.socialHandle),
    'PREFERRED CONTACT CHANNEL': at(draft.preferredChannel),
    'HOW THEY HEARD ABOUT US': at(draft.heardAbout),
    'CUSTOMER TYPE': at(draft.customerType),
    'CUSTOMER STATUS': at(draft.customerStatus),
    'FREQUENT SERVICES': at(draft.frequentServices),
    NOTES: at(draft.notes),
  }
}

/**
 * Send one client to the sheet. The body is the row as the sheet keeps it, keyed by column name,
 * and the sheet adds or updates the row with that phone number. Answers `ok: false` with a plain
 * sentence when the webhook is not set up, refuses the write, or cannot be reached in time.
 */
export async function sendClientToSheet(draft: SheetClientDraft): Promise<SheetWrite> {
  if (!clientsUpdateWebhookUrl) return { ok: false, error: NOT_SET_UP }
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), ANSWER_MS)
  try {
    const response = await fetch(clientsUpdateWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(sheetClientBody(draft)),
      signal: stop.signal,
      cache: 'no-store',
    })
    if (!response.ok) return { ok: false, error: `The Google Sheet answered ${response.status}.` }
    // The workflow answers with a short plain-text note ("Client … updated !!!"). It is passed
    // back so the form can show the sheet's own words as the confirmation.
    const reply = (await response.text()).replace(/\s+/g, ' ').trim().slice(0, 200)
    return { ok: true, message: reply }
  } catch {
    return { ok: false, error: REACH_FAILED }
  } finally {
    clearTimeout(timer)
  }
}
