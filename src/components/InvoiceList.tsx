import { useEffect, useMemo, useState } from 'react'
import { SearchBox } from './SearchBox'
import { useInvoicesVersion } from '../data/invoices'
import { formatDateDDMMYYYY, formatNaira } from '../lib/format'
import { dropDraft, listDrafts, useDraft, useScrollMemory, type WaitingDraft } from '../lib/drafts'
import { loadInvoices, invoicesLoading, searchInvoices, sendBlockers, treatTag, type Invoice, type InvoiceFilter } from '../data/invoices'
import { sentState } from '../data/sentState'
import { SendInvoiceDialog } from './SendInvoiceDialog'
import { subscribeSync } from '../data/sync'
import { NO_SUB_ACCOUNT, ALL_OFFICES, officeOfRecord, selectedOffice } from '../data/offices'

const FILTERS: { id: InvoiceFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unpaid', label: 'Not paid' },
  { id: 'part-paid', label: 'Part paid' },
  { id: 'paid', label: 'Paid' },
  { id: 'unsent', label: 'Not sent' },
]

interface InvoiceListProps {
  orgId: string
  /** Who is signed in. Passed by the shell; the list itself takes no money. */
  user: { email: string; name: string }
  onOpen: (id: string) => void
  onCreate: () => void
  /**
   * PHASE 25, ITEM 1 — "Edit draft" opens the invoice screen WITHOUT touching the draft.
   *
   * This prop exists because the old code sent it to `onCreate`, which is the *start a new one*
   * path: that path asks "start a new one and discard the waiting draft?" and deletes it when the
   * person agrees, so pressing "Continue draft" could destroy the very draft it was offering.
   */
  onEditDraft: (id?: string) => void
  /**
   * PHASE 39, ITEM 1d — the "Save invoices found in this browser to the database" card is gone from
   * this screen, so the only owner/admin card left here is none at all. The prop is kept because the
   * shell still hands every screen the same pair of values, and the list simply no longer draws
   * anything for it.
   */
  mayManage?: boolean
}

/**
 * The Invoices section: what is owed, a search box, the four filters the desk
 * actually uses, and one card per invoice that reads like the sheet itself.
 *
 * There is no "Record payment" entry point here: a payment is taken inside the invoice itself,
 * on its Payment card (this task, point 1).
 */
export function InvoiceList({ orgId, user, onOpen, onEditDraft }: InvoiceListProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<InvoiceFilter | ''>('')
  const [tick, setTick] = useState(0)
  /** The year being looked at ('all' shows every year) and the invoice whose pop-up is open. */
  const [period, setPeriod] = useState('all')
  const [popId, setPopId] = useState<string | null>(null)
  /** The invoice whose WhatsApp send box is open: Send opens it straight from the card. */
  const [sendId, setSendId] = useState<string | null>(null)
  /**
   * PHASE 30, ITEM 1 — the screen follows the one copy of the invoices. A payment taken on another
   * device, or a write this person has just made, changes `live` and the list is read again.
   */
  const live = useInvoicesVersion()

  /**
   * The list keeps its own place: the search words, the chosen filter and how far down the person
   * had scrolled all come back when they return to this section.
   */
  const view = useDraft<{ query: string; filter: InvoiceFilter | '' }>({
    email: user.email,
    form: 'view:invoices',
    value: { query, filter },
    restore: (saved) => {
      if (typeof saved.query === 'string') setQuery(saved.query)
    },
  })
  useScrollMemory(user.email, 'invoices', view.loaded)

  const [syncTick, setSyncTick] = useState(0)
  useEffect(() => subscribeSync(() => setSyncTick((value) => value + 1)), [])
  const invoices = useMemo(
    () =>
      searchInvoices(query, filter || 'all', orgId).filter((invoice) => filter !== 'unsent' || !sentState(invoice).sent),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, filter, orgId, tick, live, syncTick],
  )
  /**
   * PHASE 32, ITEM 1 — INSTANT SWITCHING. Reading the list is what asks the data layer for the
   * chosen sub account's records, and it is read here, after those calls, so the moment the sub
   * account changes this screen says "Loading…" instead of leaving the last one's rows on it.
   */
  const loading = invoicesLoading()

  /**
   * PHASE 20, ITEM 1 — A FAILED READ IS TOLD, NOT HIDDEN. If the invoices saved on this device
   * cannot be read, the section says so and offers Retry, instead of showing an empty list that
   * would read as "nothing saved".
   */
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let live = true
    void loadInvoices(orgId).then((result) => {
      if (live) setProblem(result.ok ? '' : result.error)
    })
    return () => {
      live = false
    }
  }, [orgId, tick, live])

  /**
   * PHASE 20, ITEM 4 — THE PERSON'S OWN DRAFTS, ALWAYS. They belong to whoever typed them and to no
   * sub account, so they are listed here whichever sub account is selected, before and after any
   * data is moved. A draft becomes an invoice only when it is saved as one.
   */
  const [drafts, setDrafts] = useState<WaitingDraft[]>([])
  useEffect(() => {
    let live = true
    void listDrafts(user.email).then((found) => {
      if (live) setDrafts(found.filter((draft) => draft.form.startsWith('invoice:')))
    })
    return () => {
      live = false
    }
  }, [user.email, tick])

  /**
   * What "Edit draft" does: the screen that draft belongs to, with the draft already in it. A new
   * invoice's draft opens the new-invoice screen; the draft of an invoice being changed opens that
   * invoice's own edit screen. Neither is the start-a-new-one path, which would offer to delete it.
   */
  const continueDraft = (form: string) => {
    const id = form === 'invoice:new' ? '' : form.slice('invoice:'.length)
    onEditDraft(id || undefined)
  }

  /** What "Discard draft" does — after a confirmation, because it cannot be brought back. */
  const deleteDraft = (form: string) => {
    const sure = window.confirm('Discard this unfinished draft for good? What has been typed will not come back.')
    if (!sure) return
    void dropDraft(user.email, form).then(() => setDrafts((waiting) => waiting.filter((draft) => draft.form !== form)))
  }

  /** The day a row sits under: the payment day; on every list but All, the day it was raised when nothing is paid yet. */
  const dayOf = (invoice: Invoice) => paidOn(invoice) || invoice.issuedAt || ''
  /** Every month that has an invoice, newest first ("Nov 2026"), plus a "No payment yet" group on the All list only. */
  const allGroups = useMemo(() => {
    const out: { key: string; label: string; totalKobo: number; rows: Invoice[] }[] = []
    const ordered = [...invoices].sort((left, right) => dayOf(right).localeCompare(dayOf(left)))
    for (const invoice of ordered) {
      const day = dayOf(invoice)
      const when = day ? new Date(day) : null
      const key = when ? `${when.getFullYear()}-${String(when.getMonth()).padStart(2, '0')}` : 'none'
      let group = out.find((item) => item.key === key)
      if (!group) {
        group = {
          key,
          label: when ? `${when.toLocaleString('en-GB', { month: 'short' })} ${when.getFullYear()}` : 'No payment yet',
          totalKobo: 0,
          rows: [],
        }
        out.push(group)
      }
      group.rows.push(invoice)
      group.totalKobo += invoice.totalKobo
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoices, filter])
  /** The one picker: a year, or a month inside a year. Flat list, newest first, for the arrows. */
  const yearsWithMonths = useMemo(() => {
    const out: { year: string; months: { value: string; label: string }[] }[] = []
    for (const group of allGroups) {
      if (group.key === 'none') continue
      const yearText = group.key.slice(0, 4)
      let entry = out.find((item) => item.year === yearText)
      if (!entry) {
        entry = { year: yearText, months: [] }
        out.push(entry)
      }
      entry.months.push({ value: `m:${group.key}`, label: group.label })
    }
    return out
  }, [allGroups])
  const flatPeriods = useMemo(
    () => ['all', ...yearsWithMonths.flatMap((entry) => [`y:${entry.year}`, ...entry.months.map((month) => month.value)])],
    [yearsWithMonths],
  )
  const activePeriod = flatPeriods.includes(period) ? period : 'all'
  const months = allGroups.filter((group) =>
    activePeriod === 'all'
      ? true
      : group.key === 'none'
        ? false
        : activePeriod.startsWith('y:')
          ? group.key.startsWith(`${activePeriod.slice(2)}-`)
          : group.key === activePeriod.slice(2),
  )
  /** With no year or month picked, every list is plain rows: no month headings, no "No payment yet". Picking a year or month brings the headings in. */
  const plainRows = activePeriod === 'all'
  const shown = plainRows
    ? [{ key: 'plain', label: '', totalKobo: 0, rows: months.flatMap((month) => month.rows) }]
    : months
  /** Nothing is listed until a button is pressed, a year or month is picked, or something is typed in the search box. */
  const blank = !filter && !query.trim() && activePeriod === 'all'
  const popped = popId ? (invoices.find((invoice) => invoice.id === popId) ?? null) : null

  /** While every sub account is on the screen, a record with none says so on its own row. */
  const markingNone = selectedOffice() === ALL_OFFICES

  return (
    <div className="flex flex-col gap-3">
      {/* PHASE 39, ITEM 1 — THE TOP OF THE LIST IS THE SEARCH BOX AND THE LIST.
          The "Still owed", "Received" and count card is gone from every view, and so is the
          "Save invoices found in this browser to the database" card, so nothing sits above the
          search box. The only way to start an invoice is the round gold "New invoice" button. */}

      {drafts.length > 0 && filter === 'all' ? (
        <div className="rounded-[8px] border border-line bg-white px-3 py-2">
          <ul className="flex flex-col">
            {drafts.map((draft) => (
              <li key={draft.form} className="flex flex-wrap items-center justify-between gap-2 border-t border-line py-1.5 first:border-t-0">
                <span className="min-w-0 text-[12px] text-ink">
                  <span className="font-semibold">Unfinished: </span>
                  {draftSummary(draft)}
                </span>
                <span className="flex gap-1.5">
                  <button type="button" className="btn-line admin-small" onClick={() => continueDraft(draft.form)}>
                    Edit draft
                  </button>
                  <button type="button" className="btn-line admin-small" onClick={() => deleteDraft(draft.form)}>
                    Discard draft
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {problem ? (
        <div className="app-card">
          <h2 className="text-[17px] font-semibold text-ink">The invoices could not be read</h2>
          <p className="mt-2 text-[14px] leading-6 text-body">{problem}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn-line admin-small" onClick={() => setTick((value) => value + 1)}>
              Retry
            </button>
          </div>
        </div>
      ) : null}

      {/* ITEM 8 — the search sits directly under the page title, above the filters and the list,
          and is the same box every other section uses. Typing filters as it goes: no Enter, no
          button, no reload, and the box is never remounted, so the caret stays in it. */}
      <SearchBox
        value={query}
        onChange={setQuery}
        placeholder="Search invoices"
        count={query.trim() ? invoices.length : undefined}
      />

      {/* THE FILTERS: one connected strip, then the year with its arrows. */}
      <div className="flex overflow-hidden rounded-[8px] border border-line bg-white">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`flex-1 border-r border-line px-2 py-2 text-[12px] last:border-r-0 ${
              filter === item.id ? 'bg-ink font-semibold text-white' : 'text-body'
            }`}
            aria-pressed={filter === item.id}
            onClick={() => {
              setFilter(filter === item.id ? '' : item.id)
              setTick((value) => value + 1)
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="flex items-center justify-center gap-2">
        <button
          type="button"
          className="inv-filter"
          aria-label="Earlier month"
          disabled={flatPeriods.indexOf(activePeriod) >= flatPeriods.length - 1}
          onClick={() => setPeriod(flatPeriods[flatPeriods.indexOf(activePeriod) + 1])}
        >
          ‹
        </button>
        <select
          className="admin-input w-auto max-w-[170px]"
          value={activePeriod}
          onChange={(event) => setPeriod(event.target.value)}
          aria-label="Year and month"
        >
          <option value="all">All dates</option>
          {yearsWithMonths.map((entry) => (
            <optgroup key={entry.year} label={entry.year}>
              <option value={`y:${entry.year}`}>All of {entry.year}</option>
              {entry.months.map((month) => (
                <option key={month.value} value={month.value}>
                  {month.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <button
          type="button"
          className="inv-filter"
          aria-label="Later month"
          disabled={flatPeriods.indexOf(activePeriod) <= 0}
          onClick={() => setPeriod(flatPeriods[flatPeriods.indexOf(activePeriod) - 1])}
        >
          ›
        </button>
      </div>

      {blank ? null : loading ? (
        <div className="app-card">
          <p className="text-[14px] text-muted">Loading…</p>
        </div>
      ) : invoices.length === 0 ? (
        /* Nothing under this button: the space stays blank. Only a search with no result says so, in one line. */
        query.trim() ? <p className="px-1 text-[13px] text-muted">No invoice matches that search.</p> : null
      ) : (
        <div className="overflow-hidden rounded-[10px] border border-line bg-white">
          {shown.map((month) => (
            <section key={month.key}>
              {plainRows ? null : (
                <div className="flex items-baseline justify-between gap-2 bg-cream px-4 py-2">
                  <h3 className="text-[14px] font-semibold text-ink">{month.label}</h3>
                  <span className="text-[13px] text-muted">{formatNaira(month.totalKobo)}</span>
                </div>
              )}
              <ul>
                {month.rows.map((invoice) => {
                  // The date block always shows a date: the payment day, or the day it was raised when nothing is paid yet.
                  const day = paidOn(invoice) || invoice.issuedAt || ''
                  const when = day ? new Date(day) : null
                  const badge = badgeFor(invoice)
                  return (
                    <li key={invoice.id} className={`border-t border-line${plainRows ? ' first:border-t-0' : ''}`}>
                      <button
                        type="button"
                        className="flex w-full items-center gap-3 px-4 py-3 text-left"
                        onClick={() => setPopId(invoice.id)}
                      >
                        <span className="w-9 shrink-0 text-center leading-tight text-muted">
                          <span className="block text-[11px]">{when ? when.toLocaleString('en-GB', { month: 'short' }) : ''}</span>
                          <span className="block text-[18px] text-ink">{when ? String(when.getDate()).padStart(2, '0') : '—'}</span>
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-semibold text-ink">{invoice.clientName || 'Client not named yet'}</span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                            {invoice.number}
                            <span className={`rounded-[4px] border px-1.5 py-[1px] text-[11px] ${badge.tone}`}>{badge.text}</span>
                            {!invoice.clientName?.trim() || !invoice.clientPhone?.trim() ? (
                              <span className="rounded-[4px] border border-amber-500 bg-amber-50 px-1.5 py-[1px] text-[11px] text-amber-700">
                                Add client details
                              </span>
                            ) : null}
                            {markingNone && officeOfRecord(invoice.officeId || invoice.office?.officeId) === '' ? (
                              <span className="rounded-full border border-line px-2 py-[1px]">{NO_SUB_ACCOUNT}</span>
                            ) : null}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block text-[15px] font-semibold text-ink">{formatNaira(invoice.totalKobo)}</span>
                          <span className="block text-[12px] text-muted">{formatNaira(invoice.balanceKobo)}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
          {shown[0]?.rows.length === 0 || months.length === 0 ? (
            <p className="px-4 py-4 text-[13px] text-muted">Nothing in this period. Pick another year or month.</p>
          ) : null}
        </div>
      )}

      {popped ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label={`Invoice ${popped.number}`}
          onClick={() => setPopId(null)}
        >
          <div className="w-full max-w-[420px] rounded-[12px] bg-white p-4" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="truncate text-[17px] font-semibold text-ink">{popped.clientName}</h3>
                <p className="text-[12px] text-muted">
                  {popped.number}
                  {paidOn(popped) ? ` · paid ${formatDateDDMMYYYY(paidOn(popped))}` : ' · no payment yet'}
                </p>
              </div>
              <button type="button" className="inv-filter" onClick={() => setPopId(null)}>
                Close
              </button>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-[13px]">
              <dt className="text-muted">Phone</dt>
              <dd className="text-right text-ink">{popped.clientPhone || '—'}</dd>
              <dt className="text-muted">Total</dt>
              <dd className="text-right text-ink">{formatNaira(popped.totalKobo)}</dd>
              <dt className="text-muted">Paid</dt>
              <dd className="text-right text-ink">{formatNaira(popped.paidKobo)}</dd>
              <dt className="text-muted">Balance</dt>
              <dd className="text-right text-ink">{formatNaira(popped.balanceKobo)}</dd>
              <dt className="text-muted">Lines</dt>
              <dd className="text-right text-ink">
                {popped.lines.length} · {popped.speed === 'express' ? 'Express' : 'Standard'}
              </dd>
              <dt className="text-muted">Status</dt>
              <dd className="text-right text-ink">
                {badgeFor(popped).text}
                {` · ${sentState(popped).text}`}
                {treatTag(popped) ? ` · ${treatTag(popped)}` : ''}
              </dd>
            </dl>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                className="btn-dark justify-center"
                onClick={() => {
                  setPopId(null)
                  onOpen(popped.id)
                }}
              >
                Preview
              </button>
              <button
                type="button"
                className="btn-line justify-center"
                onClick={() => {
                  setPopId(null)
                  onEditDraft(popped.id)
                }}
              >
                Edit
              </button>
              <button
                type="button"
                className="btn-line col-span-2 justify-center"
                onClick={() => {
                  if (sendBlockers(popped).length === 0) {
                    setSendId(popped.id)
                    setPopId(null)
                  } else {
                    setPopId(null)
                    onOpen(popped.id)
                  }
                }}
              >
                {sendBlockers(popped).length === 0 ? 'Send on WhatsApp' : 'Payments and more'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {sendId && invoices.find((invoice) => invoice.id === sendId) ? (
        <SendInvoiceDialog
          invoice={invoices.find((invoice) => invoice.id === sendId)!}
          actorEmail={user.email}
          onClose={() => setSendId(null)}
          onSent={() => setTick((value) => value + 1)}
        />
      ) : null}
    </div>
  )
}

/**
 * The date a row shows is the day the money came in: the newest payment on the invoice. The issued
 * date is never shown here; it stays on the invoice, where demurrage reads it.
 */
function paidOn(invoice: Invoice): string {
  const last = invoice.payments.length > 0 ? invoice.payments[invoice.payments.length - 1] : null
  return last && last.at ? last.at : ''
}

/** The short status on a row: the same words the filters use. */
function badgeFor(invoice: Invoice): { text: string; tone: string } {
  if (invoice.status === 'paid') return { text: 'Paid', tone: 'border-green-600 bg-green-50 text-green-700' }
  if (invoice.status === 'part-paid') return { text: 'Part paid', tone: 'border-amber-500 bg-amber-50 text-amber-700' }
  return { text: 'Not paid', tone: 'border-line text-muted' }
}

/** One line about a waiting draft, so the person knows which one to carry on with. */
function draftSummary(draft: WaitingDraft): string {
  const value = (draft.value ?? {}) as { clientName?: unknown; lines?: unknown }
  const client = typeof value.clientName === 'string' && value.clientName.trim() ? value.clientName.trim() : 'A new invoice'
  const lines = Array.isArray(value.lines) ? value.lines.length : 0
  const when = new Date(draft.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  return `${client} · ${lines} line${lines === 1 ? '' : 's'} · saved ${when}`
}

/**
 * The stamp a card carries: the same word the invoice sheet and the PDF show, decided by the Paid
 * stamp switch alone. Always "PAID" — never "PART PAID", whatever the balance — and null when the
 * invoice carries no stamp.
 */
export function stampFor(invoice: Invoice): 'PAID' | null {
  return invoice.stampOn ? 'PAID' : null
}