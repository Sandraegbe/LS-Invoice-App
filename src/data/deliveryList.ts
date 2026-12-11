import { listInvoices, treatActive, type Invoice, type InvoiceLine } from './invoices'
import { paidLines, assigneesLabel, assigneesOf, assignedRows, type NamedPerson } from './worklist'
import { lineNameOf, pickupStatusOf, speedLabel } from './pickup'
import type { TableColumn } from '../lib/tablePdf'

/** How often the list is made. */
export type Rhythm = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly'

export const RHYTHMS: { id: Rhythm; label: string }[] = [
  { id: 'weekly', label: 'Weekly' },
  { id: 'biweekly', label: 'Biweekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'quarterly', label: 'Quarterly' },
  { id: 'yearly', label: 'Yearly' },
]

export interface Period {
  from: Date
  /** The first moment after the period. */
  to: Date
  label: string
}

const DAY = 86400000

function startOfDay(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate())
}

export function shortDate(value: Date | string): string {
  const when = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(when.getTime())) return ''
  return when.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}

/**
 * The period that has finished, `back` periods ago (0 is the last complete one).
 * Weeks run Monday to Sunday, so an invoice made Monday to Saturday falls inside one.
 */
export function periodBefore(rhythm: Rhythm, back: number, now = new Date()): Period {
  const today = startOfDay(now)
  let from: Date
  let to: Date
  if (rhythm === 'weekly' || rhythm === 'biweekly') {
    const sinceMonday = (today.getDay() + 6) % 7
    const thisMonday = new Date(today.getTime() - sinceMonday * DAY)
    const weeks = rhythm === 'weekly' ? 1 : 2
    to = new Date(thisMonday.getFullYear(), thisMonday.getMonth(), thisMonday.getDate() - back * weeks * 7)
    from = new Date(to.getFullYear(), to.getMonth(), to.getDate() - weeks * 7)
  } else if (rhythm === 'monthly') {
    to = new Date(today.getFullYear(), today.getMonth() - back, 1)
    from = new Date(to.getFullYear(), to.getMonth() - 1, 1)
  } else if (rhythm === 'quarterly') {
    const quarterStart = Math.floor(today.getMonth() / 3) * 3
    to = new Date(today.getFullYear(), quarterStart - back * 3, 1)
    from = new Date(to.getFullYear(), to.getMonth() - 3, 1)
  } else {
    to = new Date(today.getFullYear() - back, 0, 1)
    from = new Date(to.getFullYear() - 1, 0, 1)
  }
  const last = new Date(to.getTime() - DAY)
  const label = `${shortDate(from)} to ${shortDate(last)}`
  return { from, to, label }
}

/** Working days only: Saturday and Sunday are skipped. */
export function addBusinessDays(start: Date, days: number): Date {
  const out = new Date(start.getFullYear(), start.getMonth(), start.getDate())
  let left = days
  while (left > 0) {
    out.setDate(out.getDate() + 1)
    const weekday = out.getDay()
    if (weekday !== 0 && weekday !== 6) left -= 1
  }
  return out
}

export const STANDARD_WORKING_DAYS = 21

export interface DeliveryRow {
  key: string
  invoiceNumber: string
  client: string
  treatment: string
  level: string
  delivery: string
  deliverySort: number
  description: string
  unpaidApproved: boolean
  staff: string
}

/** The day money was taken, or the day the unpaid item was approved for treatment. */
function startDay(invoice: Invoice, unpaidApproved: boolean): Date | null {
  let text = ''
  if (unpaidApproved) text = invoice.treatUnpaid?.decidedAt || invoice.treatUnpaid?.at || ''
  else {
    const last = [...invoice.payments].sort((a, b) => (b.at || '').localeCompare(a.at || ''))[0]
    text = last?.at || invoice.paymentConfirmedAt || invoice.issuedAt || ''
  }
  const when = text ? new Date(text) : null
  return when && !Number.isNaN(when.getTime()) ? when : null
}

function rowFor(invoice: Invoice, line: InvoiceLine, unpaidApproved: boolean): DeliveryRow {
  const express = (line.speed || invoice.speed) === 'express'
  const days = line.expressDays ?? invoice.expressDays
  const from = startDay(invoice, unpaidApproved)
  let delivery: Date | null = null
  if (from) {
    delivery = express && days ? new Date(from.getFullYear(), from.getMonth(), from.getDate() + days) : addBusinessDays(from, STANDARD_WORKING_DAYS)
  }
  const level = express ? `${speedLabel('express')}${days ? ` · ${days} ${days === 1 ? 'day' : 'days'}` : ''}` : speedLabel('standard')
  return {
    key: `${invoice.id}:${line.id}`,
    invoiceNumber: invoice.number,
    client: invoice.clientName || 'Client',
    treatment: line.service || line.category || '',
    level,
    delivery: delivery ? shortDate(delivery) : '',
    deliverySort: delivery ? delivery.getTime() : 0,
    description: [lineNameOf(line), line.description].filter(Boolean).join(' · '),
    unpaidApproved,
    staff: assigneesLabel(line),
  }
}

/** Every paid item made inside the period, plus unpaid items approved for treatment. */
export function deliveryRows(orgId: string, period: Period): DeliveryRow[] {
  const rows: DeliveryRow[] = []
  for (const invoice of listInvoices(orgId)) {
    const made = invoice.issuedAt ? new Date(invoice.issuedAt).getTime() : NaN
    if (!(made >= period.from.getTime() && made < period.to.getTime())) continue
    const approved = invoice.treatUnpaid?.status === 'permitted' && (treatActive(invoice) || invoice.balanceKobo > 0)
    if (approved) {
      for (const line of invoice.lines) rows.push(rowFor(invoice, line, line.notPaid || invoice.balanceKobo > 0))
    } else if (invoice.balanceKobo <= 0 && invoice.payments.length > 0) {
      for (const line of paidLines(invoice)) rows.push(rowFor(invoice, line, false))
    }
  }
  return rows.sort((a, b) => a.client.localeCompare(b.client) || a.deliverySort - b.deliverySort)
}

/* ------------------------------------------------------------------ one member of staff's list */

/** A person the way lists and duties key them: their email, or their lower-case name when they have none. */
export const personKey = (person: { email?: string; name: string }) => (person.email || person.name).trim().toLowerCase()

/** The separate pieces of work a treatment names, for ticking who does which. */
export function treatmentParts(treatment: string): string[] {
  const parts = treatment
    .split(/,|\+|&|\/|;|\band\b/i)
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length > 0 ? parts : treatment.trim() ? [treatment.trim()] : []
}

export interface StaffRow extends DeliveryRow {
  invoiceId: string
  lineId: string
  /** When the line was given to somebody; empty on a line given before dates were kept. */
  assignedOn: string
  people: NamedPerson[]
  /** The pieces the treatment is made of. */
  parts: string[]
  /** The line's whole treatment, before it was split between people. */
  wholeTreatment: string
  /** The day the invoice was made, and whether the line's work has been approved. */
  madeOn: string
  approved: boolean
  /** The person this row was found for, as lists and duties key them. */
  me: string
}

export interface StaffEntry {
  key: string
  name: string
  count: number
}

/** Every person who has an item that is not yet collected, with how many. */
export function staffEntries(orgId: string): StaffEntry[] {
  const found = new Map<string, StaffEntry>()
  for (const { line } of assignedRows(listInvoices(orgId))) {
    if (pickupStatusOf(line) === 'collected') continue
    for (const person of assigneesOf(line)) {
      const key = personKey(person)
      const entry = found.get(key) ?? { key, name: person.name, count: 0 }
      entry.count += 1
      found.set(key, entry)
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** The items one person has to work on, with only their own part of the treatment when it is shared. */
export function staffRows(orgId: string, nameOrKey: string): StaffRow[] {
  const wanted = nameOrKey.trim().toLowerCase()
  const out: StaffRow[] = []
  for (const { invoice, line } of assignedRows(listInvoices(orgId))) {
    if (pickupStatusOf(line) === 'collected') continue
    const people = assigneesOf(line)
    const owner = people.find((person) => personKey(person) === wanted || person.name.trim().toLowerCase() === wanted)
    if (!owner) continue
    const key = personKey(owner)
    const unpaid = invoice.treatUnpaid?.status === 'permitted' && (line.notPaid || invoice.balanceKobo > 0)
    const base = rowFor(invoice, line, unpaid)
    const mine = people.length > 1 ? (line.duties?.[key] ?? []) : []
    out.push({
      ...base,
      treatment: mine.length > 0 ? mine.join(', ') : base.treatment,
      invoiceId: invoice.id,
      lineId: line.id,
      assignedOn: line.assignedAt || '',
      people,
      parts: treatmentParts(base.treatment),
      wholeTreatment: base.treatment,
      madeOn: invoice.issuedAt,
      approved: line.workApproved === true,
      me: key,
    })
  }
  return out.sort((a, b) => a.client.localeCompare(b.client) || a.deliverySort - b.deliverySort)
}

export const UNPAID_NOTE = 'unpaid item approved for treatment'

/** How many items each client has in the list. */
export function itemsPerClient(rows: DeliveryRow[]): Record<string, number> {
  return rows.reduce<Record<string, number>>((count, row) => {
    count[row.client] = (count[row.client] ?? 0) + 1
    return count
  }, {})
}

/** The days the person typed (YYYY-MM-DD), as a period; the last day is included. */
export function customPeriod(fromDay: string, toDay: string): Period {
  const from = fromDay ? new Date(`${fromDay}T00:00:00`) : new Date(0)
  const last = toDay ? new Date(`${toDay}T00:00:00`) : new Date()
  const to = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1)
  return { from, to, label: `${shortDate(from)} to ${shortDate(last)}` }
}

/** The columns the printed table and the shared file use, so every copy reads the same. */
export const DELIVERY_COLUMNS: TableColumn[] = [
  { head: 'Client', share: 0.15 },
  { head: 'Items', share: 0.06, center: true },
  { head: 'Invoice', share: 0.13 },
  { head: 'Item description', share: 0.25 },
  { head: 'Treatment required', share: 0.15 },
  { head: 'Service level', share: 0.12 },
  { head: 'Est. delivery', share: 0.14 },
]

/** The rows of the table: the client and the item count show once, on the client's first row. */
export function deliveryCells(rows: DeliveryRow[]): { cells: string[][]; notes: string[] } {
  const counts = itemsPerClient(rows)
  let last = ''
  const cells: string[][] = []
  const notes: string[] = []
  for (const row of rows) {
    const first = row.client !== last
    last = row.client
    cells.push([
      first ? row.client : '',
      first ? String(counts[row.client]) : '',
      row.invoiceNumber,
      row.description,
      row.treatment,
      row.level,
      row.delivery,
    ])
    notes.push(row.unpaidApproved ? UNPAID_NOTE : '')
  }
  return { cells, notes }
}

/** The list as a table in plain text (a monospaced block, which WhatsApp keeps in columns), for when a file cannot be shared. */
export function deliveryText(title: string, period: Period, rows: DeliveryRow[]): string {
  const { cells, notes } = deliveryCells(rows)
  const body = cells.map((row, index) => {
    const line = [...row]
    if (notes[index]) line[3] = `${line[3]} (${notes[index]})`
    return line.join(' | ')
  })
  const head = DELIVERY_COLUMNS.map((column) => column.head).join(' | ')
  return ['*' + title + '*', period.label, '', '```', head, ...body, '```'].join('\n')
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** A print-ready A4 page of the list. */
export function deliveryHtml(title: string, period: Period, rows: DeliveryRow[], letterhead = '', footer = ''): string {
  const counts = itemsPerClient(rows)
  let last = ''
  const body = rows
    .map((row) => {
      const first = row.client !== last
      last = row.client
      return `<tr>
<td>${first ? escapeHtml(row.client) : ''}</td>
<td style="text-align:center">${first ? counts[row.client] : ''}</td>
<td>${escapeHtml(row.invoiceNumber)}</td>
<td>${escapeHtml(row.description)}${row.unpaidApproved ? `<br><small>${UNPAID_NOTE}</small>` : ''}</td>
<td>${escapeHtml(row.treatment)}</td>
<td>${escapeHtml(row.level)}</td>
<td>${escapeHtml(row.delivery)}</td>
</tr>`
    })
    .join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
@page { size: A4; margin: 12mm }
body { font: 12px Arial, sans-serif; color: #111 }
h1 { font-size: 16px; margin: 0 0 2px } p { margin: 0 0 10px; color: #444 }
table { width: 100%; border-collapse: collapse } th, td { border: 1px solid #999; padding: 4px 6px; vertical-align: top; text-align: left }
th { background: #eee } small { color: #555 }
</style></head><body>
${letterhead}
<h1>${escapeHtml(title)}</h1><p>${escapeHtml(period.label)}</p>
<table><thead><tr><th>Client</th><th>Items</th><th>Invoice</th><th>Item description</th><th>Treatment required</th><th>Service level</th><th>Estimated delivery</th></tr></thead>
<tbody>${body}</tbody></table>
${footer}
</body></html>`
}