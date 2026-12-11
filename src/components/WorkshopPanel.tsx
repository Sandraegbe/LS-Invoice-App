/**
 * PHASE 8, REBUILT FOR PHASE 11 — THE TWO WORKSHOP SECTIONS.
 *
 *   Assigned Invoices   only invoices that are ready to be worked on: nothing owed, or a payment
 *                       confirmed and the client's agreement to finish paying on the pick-up date.
 *                       Inside those, only the paid lines. Each row says the client, the invoice,
 *                       the item, the work to be done, Standard or Express, the office it was
 *                       raised in, and who has been given it — one line, any number of people.
 *   Pickup              a New collection screen: pick a client, tick that client's invoices whose
 *                       items are still waiting, type who is collecting and whether they are the
 *                       customer or acting for them, and sign once. Saving sets those items to
 *                       Collected and gives the delivery note its one signature.
 *
 * Three rules run through everything here:
 *
 *   · NO PERMISSION TICK opens either section. The admin and every active member of staff get in.
 *   · NO FIRESTORE INDEX is needed: the lists come from reads that were already made, and the
 *     filtering and sorting happen in the app (see ../data/worklist).
 *   · NOTHING IS LOST ON THE WAY OUT: the filter, the scroll position, the invoice left open, the
 *     names half-typed and an unfinished signature all come back when the person returns.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { SignPad, clearSignStrokes, type SignActions } from './SignPad'
import { SearchBox } from './SearchBox'
import { PeriodPicker, inPeriod, isRecent } from './PeriodPicker'
import { StaffWork } from './StaffWork'
import { Fold } from './Fold'
import { formatNaira } from '../lib/format'
import {
  bookShipmentWork,
  byRaisedNewestFirst,
  listInvoices,
  markSent,
  savePickupCollection,
  sendBlockers,
  setLineAssignees,
  setLineShipment,
  setWorkApproved,
  treatTag,
  useInvoicesVersion,
  type Invoice,
  type InvoiceLine,
} from '../data/invoices'
import { listInvites } from '../data/staff'
import { listPeople } from '../data/people'
import { currentOfficeId, officeOf } from '../data/offices'
import {
  flushShippingRecords,
  listShipments,
  officeNameOf,
  otherOffices,
  pickupDayWord,
  receiveShipment,
  serviceLevelWord,
  setShipmentAssignees,
  setWorkFinished,
  shipBack,
  shipLine,
  shipmentReason,
  shipmentStatusLabel,
  shipmentsProblem,
  subscribeShipments,
  unship,
  watchShipments,
  writeShippingRecord,
  ymd,
  type ShipmentRecord,
} from '../data/shipments'
import { createFreeCheck } from '../data/paymentChecks'
import { listJobs, statusWord, subscribeSync, type SyncJob } from '../data/sync'
import { sendDeliveryNote, collectedItems, invoiceReleasedBy } from '../data/deliveryNotes'
import { buildDeliveryNotePdf } from '../lib/deliveryNote'
import { readSettings } from '../data/settings'
import { queuePickupRecords } from '../data/pickupRecords'
import { writeAudit } from '../data/audit'
import { SectionBoundary } from './SectionBoundary'
import { invoicePdfBlob } from './InvoiceFiles'
import { dayOf } from '../data/records'
import { lineNameOf, pickupLabel, pickupStatusOf, speedLabel, type PickupStatus } from '../data/pickup'
import {
  addSavedName,
  assigneesLabel,
  assigneesOf,
  assignedRows,
  paidLines,
  qualifies,
  readPlace,
  readSign,
  loadSavedNames,
  rememberStaffName,
  removeSavedName,
  savedNames,
  waitingLines,
  writePlace,
  writeSign,
  type NamedPerson,
  type WorkRow,
} from '../data/worklist'
import { useDraft } from '../lib/drafts'
import { DraftCard } from './DraftCard'

interface Viewer {
  email: string
  name: string
  role: 'admin' | 'staff'
  permissions: Record<string, boolean>
}

interface Props {
  viewer: Viewer
  orgId: string
  /** Which of the two sections the address asked for. */
  start?: 'assigned' | 'pickup'
}

const SMALL = 'text-[12px] leading-5 text-muted'
/** The pressed look every button of this kind has: black with white words. */
const BLACK = { background: '#000', color: '#fff', borderColor: '#000' }
const WHITE = { color: '#fff' }
const PANEL = 'rounded-md border border-line bg-white p-3 space-y-2'

/**
 * PHASE 60, ITEM 1 — THE ONE SENTENCE A SHIPPED LINE SAYS AT ITS OWN OFFICE.
 *
 * "Shipped to [office] on [date], [Standard or Express], estimated pick-up [date or Not set]."
 * The two facts come off the shipment's own item map (items 2 and 3); a shipment written before
 * this phase has neither, so the invoice the line belongs to is asked instead, and a line with no
 * pick-up date says "Not set" rather than nothing at all.
 */
function shippedSentence(invoice: Invoice, ship: ShipmentRecord): string {
  const office = ship.destinationOfficeName || 'the other sub account'
  const back = ship.originOfficeName || 'this office'
  const day = ship.shippedAt ? dayOf(ship.shippedAt) : ''
  const level = ship.item?.serviceLevel ? serviceLevelWord(ship.item) : speedLabel(invoice.speed)
  const pickup = pickupDayWord(ship.item) || invoice.pickupDate || ''
  /*
   * STEP 0, ITEM 12 — THE SENTENCE FOLLOWS THE SHIPMENT'S REAL STATUS.
   *
   * Every word below is read from the shipment document itself (its status, its offices, its dates),
   * never from a sentence saved when the shipment was made, so a line that has come back cannot keep
   * saying "Shipped to …" for ever. Received items say where they are now — back at this office.
   */
  if (ship.status === 'received') {
    const home = ship.receivedAt ? dayOf(ship.receivedAt) : ''
    return `Back at ${back}${home ? ` on ${home}` : ''}, received after work at ${office}.`
  }
  if (ship.status === 'shipped-back') {
    return `On its way back from ${office}, shipped there on ${day || 'a day not recorded'}, ${level}.`
  }
  return `Shipped to ${office} on ${day || 'a day not recorded'}, ${level}, estimated pick-up ${dayWordOf(pickup) || 'Not set'}.`
}

/** A store's own YYYY-MM-DD said the way a person reads it, or '' when there is nothing to say. */
function dayWordOf(value: string | undefined): string {
  const word = (value ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(word)) return ''
  return dayOf(`${word}T12:00:00`)
}

/* --------------------------------------------------------------------------------- the signature pad */

/* The pad lives in ./SignPad and only the New collection screen draws it. That screen puts Clear
   and "Undo last stroke" in its own row below the pad, so the pad hands those two actions over
   through this ref rather than drawing a second pair of buttons. An invoice never has a pad. */

/* ------------------------------------------------------------------------------ Assigned Invoices */

function AssignedSection({
  invoices,
  roster,
  viewer,
  orgId,
  officeKey,
  onChanged,
}: {
  invoices: Invoice[]
  roster: { email: string; name: string }[]
  viewer: Viewer
  orgId: string
  /** The office whose list of typed names is used; '' falls back to the office of the business. */
  officeKey: string
  onChanged: () => void
}) {
  const [place, setPlace] = useState(() => readPlace('assigned'))
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [typed, setTyped] = useState<Record<string, string>>(() => readPlace('assigned').typed)
  const namesKey = officeKey || orgId
  const [names, setNames] = useState<string[]>(() => savedNames(namesKey))

  // Phase 23, item 5: this sub account's own list of names comes out of the database when the
  // section opens, so a new browser offers the same names the last one did.
  useEffect(() => {
    let live = true
    void loadSavedNames(namesKey).then((found) => {
      if (live) setNames(found)
    })
    return () => {
      live = false
    }
  }, [namesKey])
  const [openId, setOpenId] = useState<string>(() => readPlace('assigned').openId)

  /* ---------------------------------------------------------------- PHASE 34: shipments, both ways
     This one list holds the shipments that LEFT this office and the ones ADDRESSED to it. A press
     anywhere writes to it, so the other side sees it as soon as its own browser hears the change. */
  const [ships, setShips] = useState<ShipmentRecord[]>(() => listShipments(orgId))
  const [shipProblem, setShipProblem] = useState<string | null>(null)
  const [shipBusy, setShipBusy] = useState<string>('')
  /** The line waiting for the "take it back?" question to be answered. */
  const [confirming, setConfirming] = useState<string>('')

  useEffect(() => {
    setShips(listShipments(orgId))
    const off = subscribeShipments(() => {
      setShips(listShipments(orgId))
      setShipProblem(shipmentsProblem() || null)
    })
    void watchShipments(orgId)
      .then(() => setShipProblem(shipmentsProblem() || null))
      .catch((problem) => setShipProblem(shipmentReason(problem)))
    // Only the origin office's own sync turns a press into a file in its Clients folder; on a
    // destination device this finds nothing to do, so nothing about a shipment reaches its Drive.
    void flushShippingRecords(orgId, viewer.email).catch(() => {})
    return off
  }, [orgId, viewer.email])

  function retryShips() {
    setShipProblem(null)
    void import('../data/shipments')
      .then((module) => module.reloadShipments(orgId))
      .then((said) => setShipProblem(said || null))
      .catch((problem) => setShipProblem(shipmentReason(problem)))
  }

  /* The unfinished choice: a line whose "which office?" question is open, and the office picked so
     far. It is kept as a draft under the person's own sign-in, and reopens where it was left. */
  const shipDraft = useDraft<{ open: string; to: string }>({
    email: viewer.email,
    form: 'assigned:ship',
    value: { open: place.shipOpen, to: place.shipTo },
    keep: (saved) => (saved.open ?? '') !== '',
    restore: (saved) => {
      setPlace(writePlace('assigned', { shipOpen: saved.open ?? '', shipTo: saved.to ?? '' }))
    },
  })

  const rows = assignedRows(invoices)
  /** The year and month being looked at ('all' is every date). */
  const [period, setPeriod] = useState('all')
  const needle = place.filter.trim().toLowerCase()
  const shown = rows.filter((row) => {
    if (!inPeriod(row.invoice.issuedAt, period)) return false
    if (!needle) return true
    const haystack = [
      row.invoice.clientName,
      row.invoice.number,
      row.invoice.officeName,
      lineNameOf(row.line),
      row.line.description,
      speedLabel(row.invoice.speed),
      assigneesLabel(row.line),
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(needle)
  })

  /** Which of the three tabs is showing: invoices being worked on, invoices waiting for staff, or the saved names. */
  /** The saved name pressed under Cobblers & Technicians, whose items are listed. */
  const [staffPick, setStaffPick] = useState('')
  const [tab, setTab] = useState<'' | 'work' | 'pending' | 'saved' | 'shipped'>('')

  /** Every name already on an item here, so a person assigned earlier is on the saved list too. */
  const assignedNames = Array.from(
    new Set(rows.flatMap((row) => assigneesOf(row.line).map((person) => person.name.trim()).filter(Boolean))),
  )
  const staffList = [...names, ...assignedNames.filter((name) => !names.some((saved) => saved.toLowerCase() === name.toLowerCase()))]

  const byInvoice = shown.reduce<Record<string, WorkRow[]>>((groups, row) => {
    const key = row.invoice.id
    groups[key] = [...(groups[key] ?? []), row]
    return groups
  }, {})

  function keepPlace(patch: Partial<typeof place>) {
    setPlace(writePlace('assigned', patch))
  }

  /** An invoice is pending while any of its lines that is still here has nobody on it. */
  const isPending = (group: WorkRow[]) =>
    group.some((row) => !shipOf(row) && assigneesOf(row.line).length === 0)
  const visibleGroups =
    tab === 'saved' || tab === 'shipped' || (tab === '' && !needle && period === 'all')
      ? []
      : Object.entries(byInvoice).filter(([, group]) => {
          if (tab === '') return true
          if (tab === 'pending') return isPending(group)
          // Finished work older than two months stays out of sight until it is searched for or a month is picked.
          return !isPending(group) && (!(!needle && period === 'all') || isRecent(group[0].invoice.issuedAt, 60))
        })

  /* ------------------------------------------------------------------ PHASE 34: the six presses
     Every one of them: writes the shipment (who and when travel with it), writes a Shipping update
     record under the ORIGIN office, and leaves a line in the audit log. Nothing here touches the
     invoice except the line's single pointer. */

  /** The live shipment hanging off a line of this list, or null when the item is at home. */
  function shipOf(row: WorkRow): ShipmentRecord | null {
    return (
      ships.find(
        (record) =>
          record.invoiceId === row.invoice.id && record.lineId === row.line.id && record.status !== 'received',
      ) ?? null
    )
  }

  function originOf(row: WorkRow): string {
    return row.invoice.office?.officeId || officeKey || orgId
  }

  async function pressShip(row: WorkRow, destinationOfficeId: string) {
    setError(null)
    setNotice(null)
    const key = `${row.invoice.id}:${row.line.id}`
    setShipBusy(key)
    try {
      const shipment = await shipLine({
        invoice: row.invoice,
        line: row.line,
        destinationOfficeId,
        actor: { email: viewer.email, name: viewer.name, role: viewer.role },
      })
      await setLineShipment(row.invoice.id, row.line.id, shipment.shipmentId)
      await writeShippingRecord({
        shipment,
        event: `Shipped to ${shipment.destinationOfficeName}`,
        by: viewer.name || viewer.email,
        fromOffice: shipment.originOfficeName,
        toOffice: shipment.destinationOfficeName,
      })
      writeAudit({
        action: 'shipment.shipped',
        actorEmail: viewer.email,
        orgId,
        officeId: shipment.originOfficeId,
        target: `${row.invoice.number} · ${lineNameOf(row.line)}`,
        detail: `Shipped to ${shipment.destinationOfficeName}`,
      })
      setNotice(`${lineNameOf(row.line)} is now with ${shipment.destinationOfficeName}.`)
      keepPlace({ shipOpen: '', shipTo: '' })
      await flushShippingRecords(orgId, viewer.email).catch(() => {})
      setShips(listShipments(orgId))
      onChanged()
    } catch (cause) {
      setError(shipmentReason(cause))
    } finally {
      setShipBusy('')
    }
  }

  async function pressUnship(row: WorkRow, shipment: ShipmentRecord) {
    setError(null)
    setNotice(null)
    const key = `${row.invoice.id}:${row.line.id}`
    setShipBusy(key)
    try {
      await unship(shipment.id)
      await writeShippingRecord({
        shipment,
        event: `Taken back from ${shipment.destinationOfficeName}`,
        by: viewer.name || viewer.email,
        fromOffice: shipment.originOfficeName,
        toOffice: shipment.destinationOfficeName,
      })
      writeAudit({
        action: 'shipment.unshipped',
        actorEmail: viewer.email,
        orgId,
        officeId: shipment.originOfficeId,
        target: `${row.invoice.number} · ${lineNameOf(row.line)}`,
        detail: `Taken back from ${shipment.destinationOfficeName} before any work started`,
      })
      await setLineShipment(row.invoice.id, row.line.id, '')
      setNotice(`${lineNameOf(row.line)} is back at ${shipment.originOfficeName}.`)
      setConfirming('')
      await flushShippingRecords(orgId, viewer.email).catch(() => {})
      setShips(listShipments(orgId))
      onChanged()
    } catch (cause) {
      setError(shipmentReason(cause))
    } finally {
      setShipBusy('')
    }
  }

  async function commit(row: WorkRow, people: NamedPerson[], said: string) {
    setError(null)
    setNotice(null)
    try {
      await setLineAssignees(row.invoice.id, row.line.id, people, {
        email: viewer.email,
        role: viewer.role,
        permissions: viewer.permissions,
      })
      writeAudit({
        action: 'invoice.assignees',
        actorEmail: viewer.email,
        orgId,
        target: `${row.invoice.number} · ${lineNameOf(row.line)}`,
        detail: `${people.length ? people.map((person) => person.name).join(', ') : 'Nobody'} — ${said}`,
      })
      setNotice(said)
      onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That change could not be saved.')
    }
  }

  function addPerson(row: WorkRow, person: NamedPerson, typedByHand: boolean) {
    const people = assigneesOf(row.line)
    const already = people.some(
      (item) => (item.email || item.name).toLowerCase() === (person.email || person.name).toLowerCase(),
    )
    if (already) {
      setError(`${person.name} is already on ${lineNameOf(row.line)}.`)
      return
    }
    if (typedByHand) {
      setNames(addSavedName(namesKey, person.name))
      writeAudit({
        action: 'assignee-name.added',
        actorEmail: viewer.email,
        orgId,
        target: person.name,
        detail: `${person.name} added to this office's list of names`,
      })
    }
    commit(row, [...people, person], `${person.name} is now on ${lineNameOf(row.line)}.`)
  }

  function dropPerson(row: WorkRow, person: NamedPerson) {
    commit(
      row,
      assigneesOf(row.line).filter(
        (item) => (item.email || item.name).toLowerCase() !== (person.email || person.name).toLowerCase(),
      ),
      `${person.name} is no longer on ${lineNameOf(row.line)}.`,
    )
  }

  function forgetName(name: string) {
    setNames(removeSavedName(namesKey, name))
    writeAudit({
      action: 'assignee-name.removed',
      actorEmail: viewer.email,
      orgId,
      target: name,
      detail: `${name} removed from this office's list of names`,
    })
    setNotice(`${name} is off the office's list.`)
  }

  /**
   * WORK APPROVED (this task, item 5).
   *
   * The switch that lets an item be collected. Admins, the owner and every active member of staff of
   * this sub account may turn it on or off, so it is here for anyone who can see this screen; who
   * did it and when are written beside the line and into the audit log.
   */
  async function toggleApproved(row: WorkRow) {
    setError(null)
    setNotice(null)
    // PHASE 34: an item that is away being worked on in another sub account cannot be approved for
    // collection here — it has to come back and be received first.
    const away = shipOf(row)
    if (away) {
      setError(
        `That line is with ${away.destinationOfficeName}. It can be approved for collection once it has come back and you have pressed Received.`,
      )
      return
    }
    const next = row.line.workApproved !== true
    try {
      await setWorkApproved(row.invoice.id, row.line.id, next, { email: viewer.email })
      writeAudit({
        action: next ? 'invoice.work-approved' : 'invoice.work-approval-withdrawn',
        actorEmail: viewer.email,
        orgId,
        target: `${row.invoice.number} · ${lineNameOf(row.line)}`,
        detail: next
          ? `Work approved on ${lineNameOf(row.line)} of ${row.invoice.number}, so it can be collected`
          : `Work approval taken off ${lineNameOf(row.line)} of ${row.invoice.number}, so it cannot be collected`,
      })
      setNotice(
        next
          ? `Work approved on ${lineNameOf(row.line)}. It can be collected now.`
          : `Work approval taken off ${lineNameOf(row.line)}. It cannot be collected now.`,
      )
      onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That change could not be saved.')
    }
  }

  return (
    <div className="space-y-4">
      {/* ITEM 8 — the search box is back on this section, at the top of the content above the list,
          and it filters as you type without ever leaving the box. PHASE 38 had removed it; the
          person wants one on Assigned, Pickup and Demurrage alike. */}
      <SearchBox
        value={place.filter}
        onChange={(next) => keepPlace({ filter: next })}
        placeholder="Search assigned"
        count={needle ? shown.length : undefined}
      />
      <div className="flex justify-center">
        <div className="inline-flex flex-wrap justify-center" role="tablist">
          {(
            [
              ['work', 'Assigned'],
              ['pending', 'To Assign'],
              ['saved', 'Cobblers & Technicians'],
              ['shipped', 'Items from Other Office'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`rounded-none border border-line px-3 py-2 text-[13px] font-semibold ${
                tab === id ? 'bg-black text-white' : 'bg-white text-ink'
              }`}
              style={{ borderRadius: 0 }}
              onClick={() => setTab(tab === id ? '' : id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <PeriodPicker value={period} onChange={setPeriod} days={rows.map((row) => row.invoice.issuedAt)} />
      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="text-[13px] text-ink-soft">{notice}</p> : null}
      {shipProblem ? (
        <p className="form-error">
          {shipProblem}{' '}
          <button type="button" className="underline" onClick={retryShips}>
            Retry
          </button>
        </p>
      ) : null}

      {shipDraft.waiting ? (
        <DraftCard
          thing="shipping choice"
          savedAt={shipDraft.savedAt}
          photosElsewhere={shipDraft.mediaElsewhere}
          note="The line you opened and the sub account you had chosen are kept in your own record under your sign-in alone, until you use it or delete it."
          onDelete={async () => {
            await shipDraft.discard()
            keepPlace({ shipOpen: '', shipTo: '' })
          }}
          onContinue={() => void shipDraft.restoreNow()}
          onStartNew={async () => {
            await shipDraft.discard()
            keepPlace({ shipOpen: '', shipTo: '' })
          }}
        />
      ) : null}

      {rows.length === 0 && tab !== '' ? (
        <p className={SMALL}>
          No invoice is ready to work on yet.
        </p>
      ) : null}

      {rows.length > 0 && (tab === 'work' || tab === 'pending') && visibleGroups.length === 0 ? (
        <p className={SMALL}>{tab === 'pending' ? 'Nothing is waiting to be assigned.' : 'No invoice has been fully assigned yet.'}</p>
      ) : null}

      {visibleGroups.map(([invoiceId, group]) => {
        const invoice = group[0].invoice
        const open = openId === invoiceId
        return (
          <div key={invoiceId} className={PANEL}>
            <button
              type="button"
              className="flex w-full items-start justify-between gap-2 text-left"
              aria-expanded={open}
              onClick={() => {
                const next = open ? '' : invoiceId
                setOpenId(next)
                keepPlace({ openId: next })
              }}
            >
              <span className="min-w-0">
                <strong className="block truncate text-[14px]">{invoice.clientName || 'Client'}</strong>
                <span className={SMALL}>
                  {invoice.number}
                  {treatTag(invoice) ? ` · ${treatTag(invoice)}` : ''}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-[12px] text-muted">
                  {group.length} {group.length === 1 ? 'item' : 'items'} · {dayOf(invoice.issuedAt)}
                </span>
                <span className="text-[12px] text-muted">{open ? 'Close' : 'Open'}</span>
              </span>
            </button>

            {open ? (
            <ul className="space-y-2">
              {group.map((row) => {
                const key = `${invoice.id}:${row.line.id}`
                const people = assigneesOf(row.line)
                const typedName = typed[key] ?? ''
                // PHASE 34: where this line's item is, and where it could go.
                const ship = shipOf(row)
                const others = otherOffices(originOf(row), orgId)
                const openShip = place.shipOpen === key
                const busy = shipBusy === key
                const atHome = invoice.officeName || officeNameOf(originOf(row)) || 'this office'
                return (
                  <li key={row.line.id} className="border-t border-line pt-2 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <strong className="text-[13px]">{lineNameOf(row.line)}</strong>
                      <span className={SMALL}>{row.line.description || 'No work written down'}</span>
                      <span className={SMALL}>
                        {row.line.service || 'Service not named'} · {speedLabel(invoice.speed)}
                      </span>
                      <span className={SMALL}>{invoice.officeName || 'This office'}</span>
                    </div>

                    {/* --------------------------------------------------- PHASE 34, item 2: where it is
                        The location line, and the one button that sends the item to the other sub
                        account and — while nobody there has started — brings it back again. */}
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={SMALL}>
                        {ship
                          ? ship.status === 'shipped-back'
                            ? `At ${ship.originOfficeName} — in transit back, waiting to be received in Pickup`
                            : `At ${ship.destinationOfficeName} — ${shipmentStatusLabel(ship.status).toLowerCase()}`
                          : `At ${atHome}`}
                      </span>

                      {!ship ? (
                        others.length === 0 ? (
                          <span className={SMALL}>There is no other sub account to send this to.</span>
                        ) : others.length === 1 ? (
                          <button
                            type="button"
                            className="btn-line admin-small"
                            disabled={busy}
                            aria-label={`Ship ${lineNameOf(row.line)} of ${invoice.number} to ${others[0].name}`}
                            onClick={() => void pressShip(row, others[0].id)}
                          >
                            {busy ? 'Shipping…' : `Shipped to ${others[0].name}`}
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn-line admin-small"
                              aria-expanded={openShip}
                              onClick={() => keepPlace({ shipOpen: openShip ? '' : key, shipTo: '' })}
                            >
                              Shipped to…
                            </button>
                            {openShip ? (
                              <span className="flex flex-wrap items-center gap-2">
                                <label className={SMALL}>
                                  Which office?
                                  <select
                                    className="admin-input h-[32px] ml-1"
                                    value={place.shipTo}
                                    aria-label={`Which office ${lineNameOf(row.line)} of ${invoice.number} goes to`}
                                    onChange={(event) => keepPlace({ shipTo: event.target.value })}
                                  >
                                    <option value="">Choose a sub account…</option>
                                    {others.map((office) => (
                                      <option key={office.id} value={office.id}>
                                        {office.name}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <button
                                  type="button"
                                  className="btn-line admin-small"
                                  disabled={busy || !place.shipTo}
                                  onClick={() => {
                                    const chosen = others.find((office) => office.id === place.shipTo)
                                    if (chosen) void pressShip(row, chosen.id)
                                  }}
                                >
                                  {busy ? 'Shipping…' : 'Ship it'}
                                </button>
                              </span>
                            ) : null}
                          </>
                        )
                      ) : ship.status === 'shipped' && ship.originOfficeId === originOf(row) ? (
                        confirming === key ? (
                          <span className="flex flex-wrap items-center gap-2">
                            <span className={SMALL}>Take it back from {ship.destinationOfficeName}?</span>
                            <button
                              type="button"
                              className="btn-line admin-small"
                              disabled={busy}
                              onClick={() => void pressUnship(row, ship)}
                            >
                              {busy ? 'Taking it back…' : 'Yes, take it back'}
                            </button>
                            <button type="button" className="btn-line admin-small" onClick={() => setConfirming('')}>
                              No, leave it
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="btn-line admin-small"
                            aria-pressed
                            aria-label={`Take ${lineNameOf(row.line)} of ${invoice.number} back from ${ship.destinationOfficeName}`}
                            onClick={() => setConfirming(key)}
                          >
                            Shipped to {ship.destinationOfficeName}
                          </button>
                        )
                      ) : (
                        <span className={SMALL}>
                          Shipped to {ship.destinationOfficeName} — {shipmentStatusLabel(ship.status).toLowerCase()}
                          {ship.workFinishedBy ? ` by ${ship.workFinishedBy}` : ''}
                          {ship.workFinishedAt ? ` on ${ymd(ship.workFinishedAt)}` : ''}
                        </span>
                      )}
                    </div>

                    {/* PHASE 60, ITEM 1: once the item has been shipped, this line stops offering the
                        Work approved switch at all — the only thing it says is the one sentence, and
                        it is not tickable from here while another sub account has the item. */}
                    {ship ? (
                      <p className={SMALL}>{shippedSentence(invoice, ship)}</p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="tag gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={row.line.workApproved === true}
                            aria-label={`Work approved for ${lineNameOf(row.line)} on ${invoice.number}`}
                            onChange={() => toggleApproved(row)}
                          />
                          <span>Work approved</span>
                        </label>
                        <span className={SMALL}>
                          {row.line.workApproved === true
                            ? `on — ${row.line.workApprovedBy || 'staff'}${
                                row.line.workApprovedAt ? `, ${dayOf(row.line.workApprovedAt)}` : ''
                              }`
                            : 'off — this line cannot be collected yet'}
                        </span>
                      </div>
                    )}

                    {/* PHASE 60, ITEM 1: while the item is away its staff names are not shown here at
                        all, and the two pickers go with them — the other office owns who is on it. */}
                    <div className="flex flex-wrap items-center gap-2">
                      {ship ? null : people.length === 0 ? <span className={SMALL}>Nobody yet</span> : null}
                      {(ship ? [] : people).map((person) => (
                        <span key={(person.email || person.name).toLowerCase()} className="tag gap-1">
                          {person.name}
                          <button
                            type="button"
                            className="text-[12px] leading-none underline"
                            aria-label={`Take ${person.name} off ${lineNameOf(row.line)}`}
                            onClick={() => dropPerson(row, person)}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>

                    {ship ? null : (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        className="admin-input h-[32px]"
                        value=""
                        aria-label={`Cobblers and Technicians working on ${lineNameOf(row.line)}`}
                        onChange={(event) => {
                          const email = event.target.value
                          if (!email) return
                          const person = roster.find((item) => item.email === email)
                          if (person) {
                            addPerson(row, { email: person.email, name: person.name || person.email }, false)
                          }
                        }}
                      >
                        <option value="">Cobblers and Technicians working on this item</option>
                        {roster
                          .filter(
                            (person) =>
                              !people.some(
                                (item) => (item.email || item.name).toLowerCase() === person.email.toLowerCase(),
                              ),
                          )
                          .map((person) => (
                            <option key={person.email} value={person.email}>
                              {person.name || person.email}
                            </option>
                          ))}
                      </select>

                      <input
                        type="text"
                        className="admin-input h-[32px]"
                        value={typedName}
                        maxLength={120}
                        placeholder="Type a name and press Enter"
                        aria-label={`Type a name to add to ${lineNameOf(row.line)}`}
                        onChange={(event) => {
                          const next = { ...typed, [key]: event.target.value }
                          setTyped(next)
                          writePlace('assigned', { typed: next })
                        }}
                        onKeyDown={(event) => {
                          if (event.key !== 'Enter') return
                          event.preventDefault()
                          const name = typedName.trim()
                          if (!name) return
                          addPerson(row, { name }, true)
                          const next = { ...typed, [key]: '' }
                          setTyped(next)
                          writePlace('assigned', { typed: next })
                        }}
                      />
                    </div>
                    )}
                  </li>
                )
              })}
            </ul>
            ) : null}

            {open ? (
              <div className="rounded-md bg-cream/60 p-2 space-y-1">
                <p className={SMALL}>Every line on {invoice.number}:</p>
                <ul className="space-y-1">
                  {invoice.lines.map((line: InvoiceLine) => (
                    <li key={line.id} className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px]">{lineNameOf(line)}</span>
                      <span className="tag">{line.notPaid ? 'Not paid' : 'Paid'}</span>
                      <span className={SMALL}>{pickupLabel(pickupStatusOf(line))}</span>
                      <span className={SMALL}>{assigneesLabel(line)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )
      })}

      {tab === 'shipped' ? (
        <ShippedInSection
          ships={ships}
          invoices={invoices}
          roster={roster}
          viewer={viewer}
          orgId={orgId}
          officeKey={officeKey}
          onChanged={onChanged}
          onRefresh={() => setShips(listShipments(orgId))}
        />
      ) : null}

      {tab === 'saved' ? (
        <div className="space-y-3">
          <ul className="flex flex-wrap gap-2">
            {staffList.map((name) => (
              <li key={name} className="flex items-center gap-1">
                <button
                  type="button"
                  className="btn-line admin-small"
                  aria-pressed={staffPick === name}
                  style={staffPick === name ? { background: '#000', color: '#fff', borderColor: '#000' } : undefined}
                  onClick={() => setStaffPick(staffPick === name ? '' : name)}
                >
                  {name}
                </button>
                {!assignedNames.some((item) => item.toLowerCase() === name.toLowerCase()) ? (
                  <button type="button" className="text-[12px] leading-none underline" onClick={() => forgetName(name)}>
                    Remove
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {staffPick ? <StaffWork orgId={orgId} name={staffPick} period={period} needle={needle} /> : null}
        </div>
      ) : null}
    </div>
  )
}

/* --------------------------------------------------------------------- shipped in (PHASE 34, 3) */

/**
 * THE DESTINATION'S SIDE. A read-only copy of what came in: the limited item only — its name, the
 * invoice number, the date of transaction, the work to be done, the service and category, and the
 * quantity. No client name, no phone, no price, no payment and no picture is here because none of
 * them is in the shipment document.
 */
/**
 * THIS TASK, ITEM 7 — whose item it is, on every shipping card in every state.
 *
 * The name is copied onto the shipped item when it leaves (STEP 0, ITEM 13), but a shipment saved
 * before that carries only the line, so the invoice it belongs to is asked for the client's name.
 * Only when neither knows does the card fall back to the word "Client".
 */
function clientNameOf(shipment: ShipmentRecord, invoices: Invoice[]): string {
  const typed = (shipment.item.customerName || '').trim()
  if (typed) return typed
  const invoice = invoices.find((row) => row.id === shipment.invoiceId)
  return (invoice?.clientName || '').trim() || 'Client'
}

function ShippedInSection({
  ships,
  invoices,
  roster,
  viewer,
  orgId,
  officeKey,
  onChanged,
  onRefresh,
}: {
  ships: ShipmentRecord[]
  invoices: Invoice[]
  roster: { email: string; name: string }[]
  viewer: Viewer
  orgId: string
  officeKey: string
  onChanged: () => void
  onRefresh: () => void
}) {
  const mine = officeKey || currentOfficeId() || officeOf(viewer.email) || ''
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string>('')
  const [history, setHistory] = useState(false)
  const [typedHere, setTypedHere] = useState<Record<string, string>>(() => readPlace('assigned').typed)

  // In "All offices" there is no one office, so every shipment of the business is listed.
  const everywhere = viewer.role === 'admin' && !currentOfficeId()
  const waited = ships.filter(
    (shipment) =>
      (everywhere || shipment.destinationOfficeId === mine) &&
      (shipment.status === 'shipped' || shipment.status === 'work-finished'),
  )
  const gone = ships.filter(
    (shipment) =>
      (everywhere || shipment.destinationOfficeId === mine) &&
      (shipment.status === 'shipped-back' || shipment.status === 'received'),
  )

  function say(said: string) {
    setNotice(said)
    setError(null)
  }

  async function press(shipment: ShipmentRecord, run: () => Promise<void>) {
    setBusy(shipment.id)
    setError(null)
    try {
      await run()
      onRefresh()
      onChanged()
    } catch (cause) {
      setError(shipmentReason(cause))
    } finally {
      setBusy('')
    }
  }

  async function assign(shipment: ShipmentRecord, people: { email?: string; name: string }[], said: string) {
    await press(shipment, async () => {
      await setShipmentAssignees(shipment.id, people)
      // PHASE 60, ITEM 5: every name now on the item is saved in THIS office's own list, so the
      // office can reuse it later. A name the list already has is skipped and a name that cannot be
      // written never throws, so neither can hold up the assignment itself.
      await Promise.all(
        people.map((person) => rememberStaffName(orgId, shipment.destinationOfficeId, person.name)),
      )
      await writeShippingRecord({
        shipment,
        event: `Staff assigned: ${people.length ? people.map((person) => person.name).join(', ') : 'nobody'}`,
        by: viewer.name || viewer.email,
        fromOffice: shipment.originOfficeName,
        toOffice: shipment.destinationOfficeName,
      })
      writeAudit({
        action: 'shipment.assignees',
        actorEmail: viewer.email,
        orgId,
        officeId: shipment.destinationOfficeId,
        target: `${shipment.invoiceNo} · ${shipment.item.itemName}`,
        detail: `${said} — on an item shipped in from ${shipment.originOfficeName}`,
      })
      say(said)
    })
  }

  async function pressFinished(shipment: ShipmentRecord, on: boolean) {
    await press(shipment, async () => {
      const saved = await setWorkFinished(shipment.id, on, {
        email: viewer.email,
        name: viewer.name,
        role: viewer.role,
      })
      await writeShippingRecord({
        shipment: saved,
        event: on ? 'Work approved' : 'Work approval taken off',
        by: viewer.name || viewer.email,
        fromOffice: saved.originOfficeName,
        toOffice: saved.destinationOfficeName,
      })
      writeAudit({
        action: on ? 'shipment.work-finished' : 'shipment.work-reopened',
        actorEmail: viewer.email,
        orgId,
        officeId: saved.destinationOfficeId,
        target: `${saved.invoiceNo} · ${saved.item.itemName}`,
        detail: on ? 'Work approved' : 'Work approval taken off again',
      })
      say(on ? `Work on ${saved.item.itemName} is approved.` : `Work on ${saved.item.itemName} is open again.`)
    })
  }

  async function pressBack(shipment: ShipmentRecord) {
    await press(shipment, async () => {
      const saved = await shipBack(shipment.id, { email: viewer.email, name: viewer.name, role: viewer.role })
      await writeShippingRecord({
        shipment: saved,
        event: `Shipped back to ${saved.originOfficeName}`,
        by: viewer.name || viewer.email,
        fromOffice: saved.destinationOfficeName,
        toOffice: saved.originOfficeName,
      })
      writeAudit({
        action: 'shipment.shipped-back',
        actorEmail: viewer.email,
        orgId,
        officeId: saved.destinationOfficeId,
        target: `${saved.invoiceNo} · ${saved.item.itemName}`,
        detail: `Shipped back to ${saved.originOfficeName}`,
      })
      say(`${saved.item.itemName} is on its way back to ${saved.originOfficeName}.`)
    })
  }

  if (waited.length === 0 && gone.length === 0) return <p className={SMALL}>Nothing has been sent here from other offices.</p>

  return (
    <div className={PANEL}>
      <div className="space-y-2">
      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="text-[13px] text-ink-soft">{notice}</p> : null}

      <ul className="space-y-2">
        {waited.map((shipment) => {
          const people = shipment.assignees ?? []
          const typedName = typedHere[shipment.id] ?? ''
          return (
            <li key={shipment.id} className="border-t border-line pt-2 space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {/* THIS TASK, ITEM 7: whose item it is comes first, on every card and in every state. */}
                <strong className="text-[13px]">{clientNameOf(shipment, invoices)}</strong>
                <span className="tag">{shipment.invoiceNo}</span>
                <span className="text-[13px]">{shipment.item.itemName}</span>
                <span className={SMALL}>{shipment.item.service || 'Service not named'}</span>
                <span className={SMALL}>{shipment.item.serviceCategory || 'Category not named'}</span>
                <span className={SMALL}>qty {shipment.item.quantity || 0}</span>
                <span className={SMALL}>
                  {shipment.item.dateOfTransaction ? `dated ${dayOf(shipment.item.dateOfTransaction)}` : 'no date'}
                </span>
                {/* PHASE 60, ITEMS 2 AND 3: the service level and the estimated pick-up date now
                    travel with the item, so this office can read them off the card too. */}
                <span className="tag">{serviceLevelWord(shipment.item)}</span>
                <span className={SMALL}>
                  {pickupDayWord(shipment.item)
                    ? `estimated pick-up ${dayOf(`${pickupDayWord(shipment.item)}T12:00:00`)}`
                    : 'estimated pick-up not set'}
                </span>
              </div>
              <p className={SMALL}>
                <strong className="text-[12px] font-semibold">Treatment Required:</strong>{' '}
                {shipment.item.workToBeDone || 'No work written down'}
              </p>
              <p className={SMALL}>
                {shipmentStatusLabel(shipment.status)} — {shipment.shippedBy || 'someone'}
                {shipment.shippedAt ? ` on ${dayOf(shipment.shippedAt)}` : ''}
                {everywhere ? ` · ${shipment.originOfficeName} to ${shipment.destinationOfficeName}` : ''}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                {people.length === 0 ? <span className={SMALL}>Nobody yet</span> : null}
                {people.map((person) => (
                  <span key={(person.email || person.name).toLowerCase()} className="tag gap-1">
                    {person.name}
                    <button
                      type="button"
                      className="text-[12px] leading-none underline"
                      aria-label={`Take ${person.name} off ${shipment.item.itemName}`}
                      onClick={() =>
                        void assign(
                          shipment,
                          people.filter(
                            (item) => (item.email || item.name).toLowerCase() !== (person.email || person.name).toLowerCase(),
                          ),
                          `${person.name} is no longer on ${shipment.item.itemName}.`,
                        )
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  className="admin-input h-[32px]"
                  value=""
                  aria-label={`Cobblers and Technicians working on ${shipment.item.itemName}`}
                  onChange={(event) => {
                    const email = event.target.value
                    if (!email) return
                    const person = roster.find((item) => item.email === email)
                    if (person) {
                      void assign(
                        shipment,
                        [...people, { email: person.email, name: person.name || person.email }],
                        `${person.name || person.email} is now on ${shipment.item.itemName}.`,
                      )
                    }
                  }}
                >
                  <option value="">Cobblers and Technicians working on this item</option>
                  {roster
                    .filter(
                      (person) =>
                        !people.some(
                          (item) => (item.email || item.name).toLowerCase() === person.email.toLowerCase(),
                        ),
                    )
                    .map((person) => (
                      <option key={person.email} value={person.email}>
                        {person.name || person.email}
                      </option>
                    ))}
                </select>
                <input
                  type="text"
                  className="admin-input h-[32px]"
                  value={typedName}
                  maxLength={120}
                  placeholder="Type a name and press Enter"
                  aria-label={`Type a name to add to ${shipment.item.itemName}`}
                  onChange={(event) => {
                    const next = { ...typedHere, [shipment.id]: event.target.value }
                    setTypedHere(next)
                    writePlace('assigned', { typed: next })
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return
                    event.preventDefault()
                    const name = typedName.trim()
                    if (!name) return
                    void assign(shipment, [...people, { name }], `${name} is now on ${shipment.item.itemName}.`)
                    const next = { ...typedHere, [shipment.id]: '' }
                    setTypedHere(next)
                    writePlace('assigned', { typed: next })
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="tag gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={shipment.status === 'work-finished'}
                    disabled={busy === shipment.id}
                    aria-label={`Work approved on ${shipment.item.itemName}`}
                    onChange={() => void pressFinished(shipment, shipment.status !== 'work-finished')}
                  />
                  <span>Work approved</span>
                </label>
                <span className={SMALL}>
                  {shipment.status === 'work-finished'
                    ? `on — ${shipment.workFinishedBy || 'staff'}${
                        shipment.workFinishedAt ? `, ${dayOf(shipment.workFinishedAt)}` : ''
                      }`
                    : 'off'}
                </span>
                {/* STEP 0, ITEM 10: the way back from a press made by mistake. It sits beside the
                    switch that made it, is only drawn where there is an approval to undo (and the
                    item has not gone home yet), and puts the item straight back to "off". */}
                {shipment.status === 'work-finished' ? (
                  <button
                    type="button"
                    className="btn-line admin-small"
                    disabled={busy === shipment.id}
                    onClick={() => void pressFinished(shipment, false)}
                  >
                    Undo approval
                  </button>
                ) : null}
                {shipment.status === 'work-finished' ? (
                  <button
                    type="button"
                    className="btn-line admin-small"
                    disabled={busy === shipment.id}
                    onClick={() => void pressBack(shipment)}
                  >
                    Shipped back to {shipment.originOfficeName}
                  </button>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>

      {gone.length > 0 ? (
        <div className="space-y-1">
          <button type="button" className="btn-line admin-small" aria-expanded={history} onClick={() => setHistory(!history)}>
            {history ? 'Hide' : 'Show'} shipped back ({gone.length})
          </button>
          {history ? (
            <ul className="space-y-1">
              {gone.map((shipment) => (
                <li key={shipment.id} className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px]">{clientNameOf(shipment, invoices)}</span>
                  <span className="text-[13px]">{shipment.item.itemName}</span>
                  <span className="tag">{shipment.invoiceNo}</span>
                  <span className={SMALL}>
                    sent back to {shipment.originOfficeName}
                    {shipment.shippedBackBy ? ` by ${shipment.shippedBackBy}` : ''}
                    {shipment.shippedBackAt ? ` on ${dayOf(shipment.shippedBackAt)}` : ''}
                  </span>
                  <span className={SMALL}>
                    {shipment.status === 'received'
                      ? `received${shipment.receivedBy ? ` by ${shipment.receivedBy}` : ''}`
                      : 'waiting to be received'}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------------------------- Pickup */

/**
 * PHASE 59, ITEM 4: ONE FORM, AND ONE DRAFT, PER COLLECTION BEING FILLED IN.
 *
 * Everything the New collection screen holds for one collection lives here, so several of them can
 * be open at once and whatever is typed into one is never touched by another. An entry that has
 * anything in it is that collection's draft.
 */
interface PickupForm {
  collector: string
  collectedFor: '' | 'customer' | 'onBehalf'
  feedback: string
  /** Other invoices of the same client whose approved items this one signature covers. */
  extras: Record<string, boolean>
  /**
   * PHASE 59, item 3: the day the items were handed over, as YYYY-MM-DD. It starts as today, and
   * any day may be put in it: nothing on this screen limits it, corrects it or refuses it.
   */
  collectedOn: string
  /** The handover box: what to remember about an unpaid balance. Empty means nothing was ticked. */
  balance: '' | 'received' | 'free' | 'unconfirmed'
  /** The drawing as it stands right now. The pad keeps the ink, so it is not part of the draft. */
  drawn: string
}

/** What one form looks like once written down: the words, and never the picture. */
type SavedPickupForm = Omit<PickupForm, 'drawn' | 'balance'> & { balance?: PickupForm['balance'] }

/**
 * The draft as it is stored on the device. `openId`, `collector`, `collectedFor`, `feedback` and
 * `extras` are the shape written before collections were kept one per card; they are still read, so
 * a draft someone had half typed before this change comes back rather than being thrown away.
 */
interface SavedPickupForms {
  forms?: Record<string, SavedPickupForm>
  openId?: string
  collector?: string
  collectedFor?: '' | 'customer' | 'onBehalf'
  feedback?: string
  extras?: Record<string, boolean>
}

/** Today as YYYY-MM-DD in this device's own day — the day the person is having. */
function todayDay(): string {
  const date = new Date()
  const two = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** One collection's drawing is kept under its own key, so no two collections ever share ink. */
function padKey(key: string): string {
  return `pickup:${key}`
}

/** A form as it starts: an empty collection, dated today. */
function blankForm(): PickupForm {
  return { collector: '', collectedFor: '', feedback: '', extras: {}, collectedOn: todayDay(), balance: '', drawn: '' }
}

/** The three ticks of the handover box, in their own short words. */
const BALANCE_WORDS: Record<Exclude<PickupForm['balance'], ''>, string> = {
  received: 'Paid, invoice not made yet',
  free: 'Discounted or free',
  unconfirmed: 'Paid, not confirmed yet',
}

function balanceOf(value: unknown): PickupForm['balance'] {
  return value === 'received' || value === 'free' || value === 'unconfirmed' ? value : ''
}

/** A choice this build understands, and no other: an unknown value is no choice at all. */
function choiceOf(value: unknown): '' | 'customer' | 'onBehalf' {
  return value === 'customer' || value === 'onBehalf' ? value : ''
}

/** Something typed into it: an untouched form leaves no draft behind when the person walks away. */
function touched(form: SavedPickupForm): boolean {
  return (
    form.collector.trim() !== '' ||
    form.feedback.trim() !== '' ||
    form.collectedFor !== '' ||
    balanceOf(form.balance) !== '' ||
    Object.values(form.extras ?? {}).some((on) => on === true)
  )
}

/** The forms as they are written down: the words only, because each pad keeps its own picture. */
function savedOf(list: Record<string, PickupForm>): Record<string, SavedPickupForm> {
  const out: Record<string, SavedPickupForm> = {}
  for (const [key, form] of Object.entries(list)) {
    out[key] = {
      collector: form.collector,
      collectedFor: form.collectedFor,
      feedback: form.feedback,
      extras: form.extras,
      collectedOn: form.collectedOn,
      balance: form.balance,
    }
  }
  return out
}

/** The draft, back into forms: every collection on its own key, with the drawing its pad kept. */
function bringBack(saved: SavedPickupForms): Record<string, PickupForm> {
  const out: Record<string, PickupForm> = {}
  for (const [key, form] of Object.entries(saved.forms ?? {})) {
    out[key] = {
      collector: form.collector ?? '',
      collectedFor: choiceOf(form.collectedFor),
      feedback: form.feedback ?? '',
      extras: form.extras ?? {},
      collectedOn: form.collectedOn || todayDay(),
      balance: balanceOf(form.balance),
      drawn: readSign(padKey(key)),
    }
  }
  /* A draft written before this change held one collection rather than a list of them: it comes
     back as that one collection, on the card it was started from, with the ink the old pad kept. */
  const oldOne = saved.openId || saved.collector || saved.feedback || ''
  if (!saved.forms && oldOne !== '') {
    const key = saved.openId || 'earlier'
    out[key] = {
      collector: saved.collector ?? '',
      collectedFor: choiceOf(saved.collectedFor),
      feedback: saved.feedback ?? '',
      extras: saved.extras ?? {},
      collectedOn: todayDay(),
      balance: '',
      drawn: readSign('pickup'),
    }
  }
  return out
}

function PickupSection({
  invoices,
  viewer,
  orgId,
  onChanged,
}: {
  invoices: Invoice[]
  viewer: Viewer
  orgId: string
  onChanged: () => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [waNote, setWaNote] = useState('')
  const [jobs, setJobs] = useState<SyncJob[]>(() => listJobs())

  /* -------------------------------------------------- PHASE 34, item 4: items on their way back
     The shipments whose ORIGIN is this office and whose destination has already sent them back.
     Each one waits here with "In transit back" until somebody presses Received. */
  const [returns, setReturns] = useState<ShipmentRecord[]>(() => listShipments(orgId))
  const [returnsProblem, setReturnsProblem] = useState<string | null>(null)
  const [returnBusy, setReturnBusy] = useState<string>('')

  /**
   * PHASE 59, ITEM 4: every unfinished collection has its own form and its own draft.
   *
   * One entry per collection, keyed "<invoice id>:<line id>", so several may be going at once and
   * typing in one never touches another. An entry that has anything in it is that collection's
   * draft: it is written to this person's own record by useDraft further down, and it is only ever
   * removed by Discard draft (after it has asked) or by saving the collection it belongs to.
   */
  const [forms, setForms] = useState<Record<string, PickupForm>>({})
  /** Which of those forms are on screen, keyed the same way. Nothing here is stored on the device. */
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  /** The collection being asked "Save without a signature?", by key; '' when nobody is being asked. */
  const [askSave, setAskSave] = useState('')
  /** What the last Save collection said, so the answer is always somewhere on the screen. */
  const [result, setResult] = useState<{ ok: boolean; text: string; key: string } | null>(null)
  /** The collection being saved right now, so only that card says "Saving…". */
  const [saving, setSaving] = useState('')
  /** PHASE 61, PART A, ITEM 3: which of the three figures has been opened, if any. */
  const [openFigure, setOpenFigure] = useState<PickupStatus | 'all' | ''>('')
  /** The Unpaid balance button, beside Ready: lists the items whose invoice still has a balance. */
  const [unpaidOpen, setUnpaidOpen] = useState(false)
  /** The rows of an opened figure whose details are showing. */
  const [rowOpen, setRowOpen] = useState<Record<string, boolean>>({})
  /** ITEM 8: what is typed in Pickup's search box. Kept in memory and never reset by a read. */
  const [pickupFind, setPickupFind] = useState('')
  /** The year and month being looked at in Pickup ('all' is every date). */
  const [pickupPeriod, setPickupPeriod] = useState('all')
  /** Cards opened just to look at, with no collection started. */
  const [peek, setPeek] = useState<Record<string, boolean>>({})
  /** Clear and Undo last stroke, one per open pad, so each card works on its own drawing. */
  const pads = useRef<Record<string, SignActions | null>>({})
  /** The person handing the item over is the one signed in, so the form does not ask again. */
  const releasedBy = viewer.name || viewer.email
  /** The sub account this person belongs to: the one an item comes back to. */
  const myOffice = currentOfficeId() || officeOf(viewer.email) || ''

  useEffect(() => {
    setReturns(listShipments(orgId))
    const off = subscribeShipments(() => {
      setReturns(listShipments(orgId))
      setReturnsProblem(shipmentsProblem() || null)
    })
    void watchShipments(orgId)
      .then(() => setReturnsProblem(shipmentsProblem() || null))
      .catch((problem) => setReturnsProblem(shipmentReason(problem)))
    void flushShippingRecords(orgId, viewer.email).catch(() => {})
    return off
  }, [orgId, viewer.email])

  const waitingBack = returns.filter(
    (shipment) => shipment.originOfficeId === myOffice && shipment.status === 'shipped-back',
  )

  /* PHASE 55, item 4: an item that is away at another sub account is not here. Its line cannot be
     collected until the destination sends it back and somebody presses Received.
     PHASE 60, ITEM 7: the test is now the shipment itself, not the office this screen thinks it is
     at — a line with a live shipment that has not been received is never one of the cards, at
     either end, so until Received the item appears only in "In transit back" above. */
  const away = new Set(
    returns.filter((shipment) => shipment.status !== 'received').map((shipment) => shipment.lineId),
  )
  const atHome = (line: InvoiceLine) => !away.has(line.id)

  /**
   * PHASE 61, PART A, ITEMS 1 AND 2 — WHERE A LINE STANDS, WORKED OUT FROM THE LINE ITSELF.
   *
   * Collected: a collection was saved for it. Ready: Work approved is on and it is not collected.
   * In office: Work approved is off and it is not collected. Nothing stored is read for this, so
   * switching Work approved on makes the line Ready everywhere at once, and switching it off puts
   * it back In office.
   */
  const placeOf = (line: InvoiceLine): PickupStatus =>
    pickupStatusOf(line) === 'collected' ? 'collected' : line.workApproved === true ? 'ready' : 'in-office'

  /* PHASE 61, PART A, ITEM 1: the three figures are counted from the same paid lines of the same
     qualifying invoices the two sections are built from, and a line that is away at another office
     or on its way back counts in none of them. They are worked out again from the lines on every
     render — the invoices and the shipments are already live on this screen (useInvoicesVersion and
     subscribeShipments), so a change anywhere shows up here by itself. No stored total is used. */
  const countedRows = invoices
    .filter(qualifies)
    .flatMap((invoice) => paidLines(invoice).map((line) => ({ invoice, line, place: placeOf(line) })))
    .filter((row) => row.place !== 'in-office')

  /* ITEM 8 — PICKUP'S OWN SEARCH. The same words as the rows themselves: the invoice number, the
     client, the serial and the item, whoever is on it, and the state it is in. It filters as the
     person types and never touches the three figure cards above, which count the whole section. */
  const pickupNeedle = pickupFind.trim().toLowerCase()
  /** Nothing is listed until a button is pressed or something is typed in the search box. */
  const pickupBlank = !openFigure && !unpaidOpen && !pickupNeedle && pickupPeriod === 'all'
  const matchesPickup = (row: { invoice: Invoice; line: InvoiceLine; place: PickupStatus }) => {
    if (!pickupNeedle) return true
    return [
      row.invoice.number,
      row.invoice.clientName,
      row.line.serial,
      lineNameOf(row.line),
      row.line.description,
      assigneesLabel(row.line),
      row.place === 'collected' ? 'collected' : row.place === 'ready' ? 'ready' : 'in office',
    ]
      .join(' ')
      .toLowerCase()
      .includes(pickupNeedle)
  }
  const awayRows = countedRows.filter((row) => away.has(row.line.id))
  /** The date an item is filed under: the day it was collected, or the day its work was approved. */
  const pickupDay = (invoice: Invoice, line: InvoiceLine, where: PickupStatus) =>
    (where === 'collected' ? invoice.pickupSignature?.at : line.workApprovedAt) || invoice.issuedAt
  /** Collected items older than two months stay out of sight until they are searched for or a month is picked. */
  const oldHidden = !pickupNeedle && pickupPeriod === 'all'
  const hereRows = countedRows.filter(
    (row) =>
      !away.has(row.line.id) &&
      inPeriod(pickupDay(row.invoice, row.line, row.place), pickupPeriod) &&
      !(oldHidden && row.place === 'collected' && !isRecent(pickupDay(row.invoice, row.line, row.place), 60)),
  )
  /** The rows one figure counts, in the order the cards are listed. */
  const figureOf = (where: PickupStatus | 'all') =>
    where === 'all' ? hereRows : hereRows.filter((row) => row.place === where)
  /** Items, in any place, whose invoice still has something owed. */
  const unpaidRows = hereRows.filter((row) => (row.invoice.balanceKobo || 0) > 0)
  /** What the list underneath shows once the search box has had its say. */
  const pickupShown = hereRows.filter(matchesPickup)

  function retryReturns() {
    setReturnsProblem(null)
    void import('../data/shipments')
      .then((module) => module.reloadShipments(orgId))
      .then((said) => setReturnsProblem(said || null))
      .catch((problem) => setReturnsProblem(shipmentReason(problem)))
  }

  /**
   * PRESS 6 — "Received". The item is back in its own office: the shipment says who and when, and
   * the line stops pointing at it.
   *
   * PHASE 60, ITEM 4: the press now does the whole job in one go. Until this phase the line came
   * back looking untouched — Work approved off, nobody on it, no pick-up — so an item that had been
   * worked on at another sub account fell back into Assigned with "off — this line cannot be
   * collected yet". bookShipmentWork writes what the destination actually did: Work approved on,
   * approved at that sub account, the shipment's own names on the line, the pick-up ready, and the
   * item at home. The line then appears here in Pickup, never in Assigned again.
   */
  async function pressReceived(shipment: ShipmentRecord) {
    setError(null)
    setNotice(null)
    setReturnBusy(shipment.id)
    try {
      const saved = await receiveShipment(shipment.id, {
        email: viewer.email,
        name: viewer.name,
        role: viewer.role,
      })
      // The line carries the destination's name, so the Pickup card can say where the work happened.
      // A device that cannot reach that invoice here still finishes the receipt below and says so,
      // rather than stopping half way with the item marked received and its line untouched.
      let booked = true
      try {
        await bookShipmentWork(saved.invoiceId, saved.lineId, {
          officeName: saved.destinationOfficeName || officeNameOf(saved.destinationOfficeId),
          approvedAt: saved.workFinishedAt || saved.shippedBackAt || '',
          approvedBy: saved.workFinishedBy || '',
          staff: saved.assignees ?? [],
        })
      } catch {
        booked = false
      }
      if (booked) await setLineShipment(saved.invoiceId, saved.lineId, '')
      // PHASE 60, ITEM 5: the names that worked on it are saved in THIS office's list too. A name
      // already there is skipped and a name that cannot be written never throws, so neither can
      // hold up the receipt.
      await Promise.all(
        (saved.assignees ?? []).map((person) => rememberStaffName(orgId, saved.originOfficeId, person.name)),
      )
      await writeShippingRecord({
        shipment: saved,
        event: 'Received',
        by: viewer.name || viewer.email,
        fromOffice: saved.destinationOfficeName,
        toOffice: saved.originOfficeName,
      })
      writeAudit({
        action: 'shipment.received',
        actorEmail: viewer.email,
        orgId,
        officeId: saved.originOfficeId,
        target: `${saved.invoiceNo} · ${saved.item.itemName}`,
        detail: `Received back at ${saved.originOfficeName}; ready to collect, worked on at ${saved.destinationOfficeName}`,
      })
      setNotice(
        booked
          ? `${saved.item.itemName} is back at ${saved.originOfficeName}. It is waiting in the list below to be collected.`
          : `${saved.item.itemName} is back at ${saved.originOfficeName}, but its invoice line could not be marked as worked on here. Open the invoice and switch Work approved on, and it appears below.`,
      )
      setReturns(listShipments(orgId))
      await flushShippingRecords(orgId, viewer.email).catch(() => {})
      onChanged()
    } catch (cause) {
      setError(shipmentReason(cause))
    } finally {
      setReturnBusy('')
    }
  }

  /**
   * PHASE 33, ITEM 2: the list is read off the invoice's own lines — every line whose Work
   * approved switch is on and which has not been collected yet — and from nothing else. The old
   * footer signature pad used to hand a client and an invoice over through the session; that link
   * is gone, so a card appears only because the line itself says the work is approved.
   */
  const cards = invoices
    .flatMap((invoice) => waitingLines(invoice).filter(atHome).map((line) => ({ invoice, line })))
    .filter((card) => placeOf(card.line) !== 'in-office')
    .sort((left, right) => {
      // ITEM 7: newest first, on the invoice's own day and then on when it was raised — the same
      // order as Assigned, Pickup and every other list. This used to sort by client name.
      const byDate = byRaisedNewestFirst(left.invoice, right.invoice)
      if (byDate !== 0) return byDate
      return lineNameOf(left.line).localeCompare(lineNameOf(right.line))
    })

  function cardKey(card: { invoice: Invoice; line: InvoiceLine }): string {
    return `${card.invoice.id}:${card.line.id}`
  }

  /**
   * ITEM 8 — what Pickup actually lists once the search box has had its say. The three figures keep
   * counting the whole section; only the list underneath narrows, which is what a search is for.
   */
  const pickupCards = pickupNeedle
    ? cards.filter((card) =>
        [
          card.invoice.number,
          card.invoice.clientName,
          card.line.serial,
          lineNameOf(card.line),
          card.line.description,
          assigneesLabel(card.line),
          pickupLabel(placeOf(card.line)),
        ]
          .join(' ')
          .toLowerCase()
          .includes(pickupNeedle),
      )
    : cards

  /** One collection's form, or the blank one it would start from. */
  function formOf(key: string): PickupForm {
    return forms[key] ?? blankForm()
  }

  /**
   * PHASE 59, ITEM 2: the only things Save collection asks for are who is collecting and whether it
   * is the customer or someone on their behalf. There is no signature minimum and no stroke count,
   * so nothing else can hold the button off.
   */
  function canSave(form: PickupForm): boolean {
    return form.collector.trim() !== '' && form.collectedFor !== ''
  }

  /** The same client's other waiting invoices, so one signature can cover them too. */
  function sameClientOf(invoice: Invoice): Invoice[] {
    return invoices.filter(
      (row) =>
        row.id !== invoice.id &&
        (row.clientName || 'Client') === (invoice.clientName || 'Client') &&
        waitingLines(row).filter(atHome).length > 0,
    )
  }

  /**
   * The unfinished collections that are not on screen at this moment, each waiting on its own card
   * with its own Edit draft button. One that is open is already its own card, so it is not listed
   * twice.
   */
  const draftRows = Object.keys(forms).filter(
    (key) =>
      cards.some((card) => cardKey(card) === key) &&
      opened[key] !== true &&
      (touched(forms[key]) || readSign(padKey(key)) !== ''),
  )

  /**
   * UNFINISHED WORK, KEPT ON THIS DEVICE (phase 28; phase 59 keeps one per collection): everything
   * typed into every open form is kept for this signed-in person alone, never against a sub
   * account, and nothing in this file throws a draft away except the Discard draft button.
   *
   * One draft document holds them all, keyed like the forms, so any number of unfinished
   * collections can wait here at once. The pictures are not in it: each pad keeps its own ink
   * under its own key, which is what brings a drawing back with the words.
   */
  const pickupDraft = useDraft<SavedPickupForms>({
    email: viewer.email,
    form: 'pickup:new',
    value: { forms: savedOf(forms) },
    keep: (saved) =>
      Object.entries(saved.forms ?? {}).some(([key, form]) => touched(form) || readSign(padKey(key)) !== ''),
    restore: (saved) => setForms(bringBack(saved)),
  })

  /* PHASE 27 — a saved collection that is due a delivery note. Only one collected on the
     customer's behalf has one, so a plain Customer collection never shows the button. */
  const collections = Object.values(
    invoices.reduce<
      Record<
        string,
        { id: string; ids: string[]; numbers: string[]; clientName: string; sentAt: string; fileName: string }
      >
    >((groups, invoice) => {
      const id = invoice.pickupSignature
        ? invoice.pickupSignature.deliveryNoteId || `one:${invoice.id}`
        : undefined
      if (!id) return groups
      if (invoice.pickupSignature?.onBehalfOfClient !== true) return groups
      const found = groups[id] ?? {
        id,
        ids: [],
        numbers: [],
        clientName: invoice.clientName,
        sentAt: invoice.deliveryNote?.sentAt ?? '',
        fileName: invoice.deliveryNote?.fileName ?? '',
      }
      found.ids.push(invoice.id)
      found.numbers.push(invoice.number)
      if (invoice.deliveryNote?.sentAt) found.sentAt = invoice.deliveryNote.sentAt
      if (invoice.deliveryNote?.fileName) found.fileName = invoice.deliveryNote.fileName
      groups[id] = found
      return groups
    }, {}),
  )

  useEffect(() => subscribeSync(() => setJobs(listJobs())), [])

  /**
   * An item collected on the client's behalf: the signed invoice goes to the client on WhatsApp as a
   * PDF. The person picks the client's chat inside WhatsApp. Only an invoice that is signed and has a
   * payment can go, the same rule as the invoice screen's own Send.
   */
  async function sendInvoicesOnWhatsApp(group: { ids: string[]; numbers: string[]; clientName: string }) {
    setWaNote('')
    const picked = group.ids
      .map((id) => invoices.find((invoice) => invoice.id === id))
      .filter((invoice): invoice is Invoice => Boolean(invoice))
    setBusy(true)
    try {
      const files: File[] = []
      // The delivery note (the pick-up note) goes first. Payment has nothing to do with it.
      const signed = picked.filter((invoice) => Boolean(invoice.pickupSignature?.image))
      if (signed.length > 0) {
        const signature = signed[0].pickupSignature!
        const settings = readSettings()
        const noteBlob = await buildDeliveryNotePdf({
          businessName: settings.businessName,
          address: settings.address,
          phone: settings.phone,
          email: settings.email,
          logo: settings.logoDataUrl,
          clientName: signed[0].clientName || 'Client',
          at: signature.at || new Date().toISOString(),
          invoices: signed.map((invoice) => ({
            number: invoice.number,
            issuedDate: invoice.issuedAt,
            items: collectedItems(invoice),
          })),
          collectedBy: signature.name,
          onBehalfOfClient: signature.onBehalfOfClient === true,
          releasedBy: signature.releasedBy || invoiceReleasedBy(signed[0]),
          signature: signature.image,
        })
        files.push(new File([noteBlob], `${signed[0].clientName || 'Client'} - Delivery note.pdf`, { type: 'application/pdf' }))
      }
      for (const invoice of picked) {
        const blob = await invoicePdfBlob(invoice, 'INVOICE')
        const client = (invoice.clientName || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
        files.push(new File([blob], `${client ? `${client} - ` : ''}${invoice.number}.pdf`, { type: 'application/pdf' }))
      }
      const by = picked[0]?.pickupSignature?.name || 'someone'
      const words = `Hello, here ${group.numbers.length === 1 ? 'is the delivery note and invoice' : 'are the delivery note and invoices'} for ${group.numbers.join(', ')}. Your items were collected on your behalf by ${by}. Thank you.`
      const onPhone = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
      if (onPhone && typeof navigator.share === 'function' && (typeof navigator.canShare !== 'function' || navigator.canShare({ files }))) {
        await navigator.share({ title: 'Signed invoice', text: words, files })
      } else {
        for (const file of files) {
          const url = URL.createObjectURL(file)
          const link = document.createElement('a')
          link.href = url
          link.download = file.name
          document.body.appendChild(link)
          link.click()
          link.remove()
          window.setTimeout(() => URL.revokeObjectURL(url), 2000)
        }
        window.open(`https://wa.me/?text=${encodeURIComponent(words)}`, '_blank', 'noopener,noreferrer')
      }
      for (const invoice of picked) {
        writeAudit({
          action: 'invoice.sent',
          actorEmail: viewer.email,
          orgId: invoice.orgId,
          target: invoice.number,
          detail: `Delivery note and invoice ${invoice.number} sent to the client by WhatsApp after collection on their behalf.`,
        })
        // Only a signed invoice with a payment can be marked sent; the rest simply go as they are.
        if (!invoice.sentAt && sendBlockers(invoice).length === 0) await markSent(invoice.id).catch(() => undefined)
      }
      setWaNote('WhatsApp opened. Choose the client there and send.')
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'AbortError') return
      setWaNote(cause instanceof Error ? cause.message : 'WhatsApp did not open.')
    } finally {
      setBusy(false)
    }
  }

  /**
   * PHASE 59, ITEM 4: a collection's own drawing is rubbed out only when that collection is saved
   * or its draft is discarded. Nothing here touches another collection's pad.
   */
  function forgetPad(key: string) {
    writeSign(padKey(key), '')
    clearSignStrokes(padKey(key))
    delete pads.current[key]
  }

  /** The only thing that removes a draft, and only from Discard draft, which asks first. */
  function dropForm(key: string) {
    forgetPad(key)
    setForms((previous) => {
      const next = { ...previous }
      delete next[key]
      return next
    })
    setOpened((previous) => {
      const next = { ...previous }
      delete next[key]
      return next
    })
    setAskSave((previous) => (previous === key ? '' : previous))
  }

  /**
   * PHASE 59, ITEM 4: opening a collection's form asks nothing and clears nothing. Whatever other
   * collections have typed or drawn stays exactly as it is, on its own card, in its own draft.
   */
  function openForm(card: { invoice: Invoice; line: InvoiceLine }) {
    const key = cardKey(card)
    const ink = readSign(padKey(key))
    setError(null)
    setNotice(null)
    setForms((previous) => (previous[key] ? previous : { ...previous, [key]: { ...blankForm(), drawn: ink } }))
    setOpened((previous) => ({ ...previous, [key]: true }))
  }

  /** One collection's form, changed, with every other collection left untouched. */
  function patchForm(key: string, patch: Partial<PickupForm>) {
    setForms((previous) => ({ ...previous, [key]: { ...(previous[key] ?? blankForm()), ...patch } }))
  }

  /** The real reason a save did not happen, in the words the person will recognise. */
  function saveReason(cause: unknown): string {
    const said = cause instanceof Error ? cause.message : String(cause ?? '')
    const lower = said.toLowerCase()
    if (lower.includes('permission') || lower.includes('insufficient')) return 'Not saved: permission denied.'
    if (lower.includes('offline') || lower.includes('network') || lower.includes('unavailable')) {
      return 'Not saved: no connection to the server.'
    }
    return `Not saved: ${said || 'the app did not say why.'}`
  }

  /**
   * PHASE 59, ITEM 1: a pad with nothing on it is a question, not a block. Save collection is
   * pressed, and the screen asks "Save without a signature?" — nothing is refused for having no ink.
   */
  function pressSave(key: string) {
    if (!formOf(key).drawn) {
      setAskSave(key)
      return
    }
    void saveNow(key)
  }

  /**
   * PHASE 59, ITEM 2: Save collection always answers. It either saves and says so, or says the real
   * reason it did not — and everything typed stays exactly where it was.
   */
  async function saveNow(key: string) {
    const card = cards.find((row) => cardKey(row) === key)
    const form = forms[key]
    if (!card || !form) return
    const onBehalf = form.collectedFor === 'onBehalf'
    const targets = [card.invoice, ...sameClientOf(card.invoice).filter((invoice) => form.extras[invoice.id] === true)]
    // The handover box only counts while something is still owed on a ticked invoice.
    const owed = targets.reduce((sum, invoice) => sum + Math.max(0, invoice.balanceKobo || 0), 0)
    const balanceNote = owed > 0 && form.balance !== '' ? BALANCE_WORDS[form.balance] : ''
    setAskSave('')
    setError(null)
    setNotice(null)
    setResult(null)
    setBusy(true)
    setSaving(key)
    try {
      const answer = await savePickupCollection({
        invoices: targets.map((invoice) => ({
          id: invoice.id,
          lineIds: waitingLines(invoice)
            .filter(atHome)
            .map((line) => line.id),
        })),
        image: form.drawn,
        name: form.collector.trim(),
        onBehalfOfClient: onBehalf,
        releasedBy,
        feedback: form.feedback.trim(),
        collectedOn: form.collectedOn,
        balanceNote,
        actor: { email: viewer.email, role: viewer.role, permissions: viewer.permissions },
      })
      if (form.balance === 'free' && owed > 0) {
        for (const invoice of targets) {
          if ((invoice.balanceKobo || 0) > 0) void createFreeCheck(invoice, viewer.email)
        }
      }
      writeAudit({
        action: 'invoice.collected',
        actorEmail: viewer.email,
        orgId,
        target: targets.map((invoice) => invoice.number).join(', '),
        detail: `Collected by ${form.collector.trim()} (${onBehalf ? 'on behalf of customer' : 'customer'}) — delivery note ${answer.deliveryNoteId}${
          owed > 0 ? ` — unpaid ${formatNaira(owed)}: ${balanceNote || 'nothing ticked'}` : ''
        }`,
      })
      // Item 2: one Pickup record per collected invoice, into the Clients folder, through the
      // sync that was already there. A failure here never undoes the collection itself.
      let recordNote = ''
      try {
        const records = await queuePickupRecords(answer.invoiceIds, orgId, viewer.email)
        recordNote = records.queued.length
          ? ` ${records.queued.length} Pickup record${records.queued.length === 1 ? '' : 's'} queued for the Clients folder.`
          : ''
      } catch {
        recordNote = ' The Pickup record could not be queued; the collection itself is saved.'
      }
      // This collection is saved, so its own words and its own drawing go, and its card stays open
      // with the answer on it. No other collection's draft is touched.
      forgetPad(key)
      setForms((previous) => ({ ...previous, [key]: blankForm() }))
      setResult({
        ok: true,
        key,
        text: `Collection saved. ${answer.invoiceIds.length} invoice${answer.invoiceIds.length === 1 ? '' : 's'} marked collected with one signature.${recordNote}${
          onBehalf ? ' Send the delivery note to Drive from the Delivery notes list.' : ''
        }`,
      })
      onChanged()
    } catch (cause) {
      // Nothing typed is touched: the form stays as it was, and the reason is shown beside it.
      setResult({ ok: false, key, text: saveReason(cause) })
    } finally {
      setBusy(false)
      setSaving('')
    }
  }

  async function send(ids: string[]) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const list = invoices.filter((invoice) => ids.includes(invoice.id))
      const result = await sendDeliveryNote({ invoices: list, actorEmail: viewer.email })
      writeAudit({
        action: 'delivery-note.sent',
        actorEmail: viewer.email,
        orgId,
        target: result.fileName,
        detail: `Delivery note queued for ${list.map((invoice) => invoice.number).join(', ')}`,
      })
      setNotice(`${result.fileName} is on its way to the Delivery Notes folder.`)
      setJobs(listJobs())
      onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The delivery note could not be sent.')
    } finally {
      setBusy(false)
    }
  }

  function sendFor(group: { numbers: string[] }) {
    const ids = invoices.filter((invoice) => group.numbers.includes(invoice.number)).map((invoice) => invoice.id)
    void send(ids)
  }

  function statusOf(fileName: string): string {
    const job = jobs.find((item) => item.fileName === fileName)
    if (!job) return ''
    return statusWord(job.status)
  }

  return (
    <div className="space-y-4">
      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="text-[13px] text-ink-soft">{notice}</p> : null}

      {/* ------------------------------------------------ PHASE 34, item 4: back from the other office */}
      {returnsProblem ? (
        <p className="form-error">
          {returnsProblem}{' '}
          <button type="button" className="underline" onClick={retryReturns}>
            Retry
          </button>
        </p>
      ) : null}

      {waitingBack.length > 0 ? (
        <div className={PANEL}>
          <h3 className="text-[14px] font-semibold">Shipped back, waiting to be received</h3>
          <p className={SMALL}>Press Received once the item is in your hands.</p>
          <ul className="space-y-2">
            {waitingBack.map((shipment) => (
              <li key={shipment.id} className="border-t border-line pt-2 space-y-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {/* THIS TASK, ITEM 7: this card named the item, the invoice, the line and the
                      service, but never the client. The name now comes first, as on every other
                      shipping card. */}
                  <strong className="text-[13px]">{clientNameOf(shipment, invoices)}</strong>
                  <strong className="text-[13px]">{shipment.item.itemName}</strong>
                  <span className="tag">{shipment.invoiceNo}</span>
                  <span className={SMALL}>line {shipment.lineNo || '—'}</span>
                  <span className={SMALL}>{shipment.item.service || 'Service not named'}</span>
                  <span className={SMALL}>from {shipment.destinationOfficeName}</span>
                  <span className="tag">In transit back</span>
                </div>
                <p className={SMALL}>
                  {shipment.item.workToBeDone || 'No work written down'}
                </p>
                <p className={SMALL}>
                  sent back{shipment.shippedBackBy ? ` by ${shipment.shippedBackBy}` : ''}
                  {shipment.shippedBackAt ? ` on ${dayOf(shipment.shippedBackAt)}` : ''}
                </p>
                <button
                  type="button"
                  className="btn-line admin-small"
                  disabled={returnBusy === shipment.id}
                  aria-label={`Mark ${shipment.item.itemName} of ${shipment.invoiceNo} as received`}
                  onClick={() => void pressReceived(shipment)}
                >
                  {returnBusy === shipment.id ? 'Receiving…' : 'Received'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* PHASE 59, ITEM 4: one draft card per unfinished collection, and every one of them keeps
          its Edit draft button. Nothing here says anything is lost by leaving, because nothing is:
          a draft only goes when Discard draft has asked and been answered. */}
      {draftRows.map((key) => (
        <DraftCard
          key={key}
          thing="collection"
          compact
          savedAt={pickupDraft.savedAt}
          photosElsewhere={pickupDraft.mediaElsewhere}
          note="It is kept exactly as it is: leaving this screen, switching section, refreshing or signing out never changes it or removes it. Only Discard draft removes it."
          onDelete={async () => dropForm(key)}
          onContinue={() => {
            setOpened((previous) => ({ ...previous, [key]: true }))
            setResult(null)
          }}
        />
      ))}

      {/* ITEM 8 — Pickup's search box: top of the content, above the three figures and the list. */}
      <SearchBox
        value={pickupFind}
        onChange={setPickupFind}
        placeholder="Search pickup"
        count={pickupNeedle ? pickupShown.length : undefined}
      />

      {/* PHASE 61, PART A: the three figures are counted from the very rows the two sections are
          built from — the paid lines of the invoices that qualify, exactly as Assigned defines both
          — and a line that is away at another sub account, or on its way back, counts in none of
          them. Nothing stored is trusted: they are worked out again from the lines each render. */}
      <div className="grid grid-cols-4 gap-2">
        {(
          [
            ['all', 'All'],
            ['ready', 'Ready'],
            ['unpaid', 'Treated Unpaid'],
            ['collected', 'Collected'],
          ] as const
        ).map(([id, label]) => {
          const open = id === 'unpaid' ? unpaidOpen : openFigure === id
          return (
            <button
              key={id}
              type="button"
              className="rounded-md border border-line bg-white px-2 py-3 text-center"
              style={open ? BLACK : undefined}
              aria-pressed={open}
              aria-label={`${label}. Press to list these items.`}
              onClick={() => {
                if (id === 'unpaid') {
                  setUnpaidOpen(!unpaidOpen)
                  setOpenFigure('')
                } else {
                  setOpenFigure(open ? '' : id)
                  setUnpaidOpen(false)
                }
              }}
            >
              <span className="text-[12px] font-semibold text-muted" style={open ? WHITE : undefined}>
                {label}
              </span>
            </button>
          )
        })}
      </div>
      <PeriodPicker value={pickupPeriod} onChange={setPickupPeriod} days={countedRows.map((row) => pickupDay(row.invoice, row.line, row.place))} />

      {unpaidOpen && unpaidRows.length > 0 ? (
        <div className={PANEL}>
          {(
            <ul className="space-y-1">
              {unpaidRows.map((row) => (
                <li key={`${row.invoice.id}:${row.line.id}`} className="border-t border-line pt-1 text-[13px]">
                  <strong>{row.invoice.clientName || 'Client'}</strong>{' '}
                  <span className="tag">{row.invoice.number || 'No number yet'}</span> {lineNameOf(row.line)}
                  <span className="block text-[12px] text-muted">
                    {formatNaira(row.invoice.balanceKobo)} owing · {pickupLabel(row.place)}
                    {row.invoice.pickupSignature?.balanceNote ? ` · ${row.invoice.pickupSignature.balanceNote}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {/* The figure that was pressed: the items that have a card are the cards listed below, so the
          same person is never shown twice; only an item with no card yet is listed here. */}
      {openFigure && figureOf(openFigure).some((row) => !cards.some((card) => cardKey(card) === `${row.invoice.id}:${row.line.id}`)) ? (
        <div className={PANEL}>
          {(
            <ul className="space-y-1">
              {figureOf(openFigure)
                .filter((row) => !cards.some((card) => cardKey(card) === `${row.invoice.id}:${row.line.id}`))
                .map((row) => {
                  const rowKey = `${row.invoice.id}:${row.line.id}`
                  const shownOpen = rowOpen[rowKey] === true
                  return (
                    <li key={rowKey} className="border-t border-line pt-1">
                      <button
                        type="button"
                        className="flex w-full flex-wrap items-baseline gap-x-2 text-left"
                        aria-expanded={shownOpen}
                        onClick={() => setRowOpen((previous) => ({ ...previous, [rowKey]: !shownOpen }))}
                      >
                        <span className="tag">{row.invoice.number || 'No number yet'}</span>
                        <strong className="text-[13px]">{row.invoice.clientName || 'Client'}</strong>
                        <span className="text-[13px]">{lineNameOf(row.line)}</span>
                        <span className="tag">{pickupLabel(row.place)}</span>
                        <span className="ml-auto text-[12px] text-muted">{shownOpen ? 'Close' : 'Open'}</span>
                      </button>
                      {shownOpen ? (
                        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
                          <dt className="text-muted">Client</dt>
                          <dd>{row.invoice.clientName || 'Client'}</dd>
                          {row.invoice.clientPhone ? (
                            <>
                              <dt className="text-muted">Phone</dt>
                              <dd>{row.invoice.clientPhone}</dd>
                            </>
                          ) : null}
                          <dt className="text-muted">Invoice</dt>
                          <dd>{row.invoice.number || 'No number yet'}</dd>
                          <dt className="text-muted">Date</dt>
                          <dd>{dayOf(row.invoice.issuedAt)}</dd>
                          <dt className="text-muted">Item</dt>
                          <dd>
                            {lineNameOf(row.line)}
                            {row.line.quantity > 1 ? ` × ${row.line.quantity}` : ''}
                          </dd>
                          {row.line.description ? (
                            <>
                              <dt className="text-muted">Work</dt>
                              <dd>{row.line.description}</dd>
                            </>
                          ) : null}
                          <dt className="text-muted">Service</dt>
                          <dd>
                            {[row.line.category, row.line.service].filter(Boolean).join(' · ')}
                            {' · '}
                            {speedLabel(row.line.speed ?? row.invoice.speed)}
                          </dd>
                          <dt className="text-muted">Worked on by</dt>
                          <dd>{assigneesLabel(row.line)}</dd>
                          <dt className="text-muted">Work approved</dt>
                          <dd>{row.line.workApproved === true ? 'Yes' : 'Not yet'}</dd>
                          {row.invoice.pickupDate ? (
                            <>
                              <dt className="text-muted">Pick-up date</dt>
                              <dd>{row.invoice.pickupDate}</dd>
                            </>
                          ) : null}
                        </dl>
                      ) : null}
                    </li>
                  )
                })}
            </ul>
          )}
        </div>
      ) : null}

      {awayRows.length > 0 ? (
        <p className={SMALL}>{awayRows.length} items are away at other offices.</p>
      ) : null}

      {collections.length > 0 ? (
        <div className={PANEL}>
          <h3 className="text-[14px] font-semibold">Delivery notes</h3>
          {collections.map((group) => (
            <div key={group.id} className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[13px]">
                <strong>{group.clientName}</strong>{' '}
                <span className="text-[12px] text-muted">
                  · {group.numbers.join(', ')}
                  {group.sentAt ? ` · Sent to Drive on ${dayOf(group.sentAt)}` : ''}
                  {group.fileName && statusOf(group.fileName) ? ` · ${statusOf(group.fileName)}` : ''}
                </span>
              </p>
              <span className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-line admin-small"
                  disabled={busy}
                  onClick={() => void sendInvoicesOnWhatsApp(group)}
                >
                  Send note and invoice on WhatsApp
                </button>
                <button type="button" className="btn-line admin-small" disabled={busy} onClick={() => sendFor(group)}>
                  {group.sentAt ? 'Send again' : 'Send delivery note to Drive'}
                </button>
              </span>
            </div>
          ))}
          {waNote ? <p className="text-[12px] text-muted">{waNote}</p> : null}
        </div>
      ) : (
        null
      )}

      <ul className="space-y-2">
        {(pickupBlank ? [] : pickupCards)
          .filter((card) => (!openFigure || openFigure === 'all' || placeOf(card.line) === openFigure) && (!unpaidOpen || (card.invoice.balanceKobo || 0) > 0) && inPeriod(pickupDay(card.invoice, card.line, placeOf(card.line)), pickupPeriod))
          .map((card) => {
          const key = cardKey(card)
          const open = opened[key] === true
          const form = formOf(key)
          const ready = canSave(form)
          const asking = askSave === key
          const expanded = open || peek[key] === true
          return (
            <li key={key} className={PANEL}>
              <button
                type="button"
                className="flex w-full items-start justify-between gap-2 text-left"
                aria-expanded={expanded}
                onClick={() => {
                  if (expanded) {
                    setOpened((previous) => ({ ...previous, [key]: false }))
                    setPeek((previous) => ({ ...previous, [key]: false }))
                  } else {
                    setPeek((previous) => ({ ...previous, [key]: true }))
                  }
                }}
              >
                <span className="min-w-0">
                  <strong className="block truncate text-[14px]">{card.invoice.clientName || 'Client'}</strong>
                  <span className={SMALL}>
                    {card.invoice.number}
                    {treatTag(card.invoice) ? ` · ${treatTag(card.invoice)}` : ''}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-[13px]">{lineNameOf(card.line)}</span>
                  <span className="text-[12px] text-muted">
                    {pickupLabel(placeOf(card.line))} · {expanded ? 'Close' : 'Open'}
                  </span>
                </span>
              </button>
              {expanded ? (
              <div className="mt-2 space-y-2">
              <p className={SMALL}>{card.line.description || 'No work written down'}</p>
              {/* PHASE 60, ITEM 4: the line remembers the other sub account that worked on it, so
                  the card says where and by whom — the staff it came back with. */}
              {card.line.workedOnOffice ? (
                <p className={SMALL}>
                  Worked on at {card.line.workedOnOffice} by {assigneesLabel(card.line)}.
                </p>
              ) : null}

              {open ? (
                <div className="space-y-3 border-t border-line pt-3">
                  <label className="field">
                    <span className="sr-only">Collected by</span>
                    <input
                      type="text"
                      value={form.collector}
                      maxLength={120}
                      placeholder="Collected by (required)"
                      aria-label="Collected by"
                      onChange={(event) => patchForm(key, { collector: event.target.value })}
                    />
                  </label>

                  <fieldset className="admin-fieldset">
                    <legend className="admin-legend">Collected by the customer, or for them? (required)</legend>
                    <label className="admin-check">
                      <input
                        type="radio"
                        checked={form.collectedFor === 'customer'}
                        onChange={() => patchForm(key, { collectedFor: 'customer' })}
                        name={`collected-for-${key}`}
                      />
                      <span>Customer</span>
                    </label>
                    <label className="admin-check">
                      <input
                        type="radio"
                        checked={form.collectedFor === 'onBehalf'}
                        onChange={() => patchForm(key, { collectedFor: 'onBehalf' })}
                        name={`collected-for-${key}`}
                      />
                      <span>On behalf of customer</span>
                    </label>
                  </fieldset>

                  {/* PHASE 59, ITEM 3: the day the items were handed over, right after the choice
                      and before the pad. It starts as today, and any day may be put in it: no
                      minimum, no maximum, no wording anywhere on this screen limits it. */}
                  <label className="field">
                    <span className="admin-legend">Date collected</span>
                    <input
                      type="date"
                      value={form.collectedOn}
                      aria-label="Date collected"
                      onChange={(event) => patchForm(key, { collectedOn: event.target.value })}
                    />
                  </label>

                  {(() => {
                    const owing = [card.invoice, ...sameClientOf(card.invoice).filter((row) => form.extras[row.id] === true)]
                    const owedKobo = owing.reduce((sum, row) => sum + Math.max(0, row.balanceKobo || 0), 0)
                    if (owedKobo <= 0) return null
                    return (
                      <Fold
                        title={`Treated Unpaid · ${formatNaira(owedKobo)}`}
                        hint={form.balance ? BALANCE_WORDS[form.balance] : 'Tick what applies (optional)'}
                        forceOpen={form.balance !== ''}
                      >
                        <fieldset className="admin-fieldset">
                          <legend className="admin-legend">Before handover</legend>
                          {(Object.keys(BALANCE_WORDS) as Exclude<PickupForm['balance'], ''>[]).map((choice) => (
                            <label key={choice} className="admin-check">
                              <input
                                type="radio"
                                name={`balance-${key}`}
                                checked={form.balance === choice}
                                onChange={() => patchForm(key, { balance: choice })}
                              />
                              <span>{BALANCE_WORDS[choice]}</span>
                            </label>
                          ))}
                          {form.balance !== '' ? (
                            <button
                              type="button"
                              className="btn-line admin-small"
                              onClick={() => patchForm(key, { balance: '' })}
                            >
                              Remove tick
                            </button>
                          ) : null}
                          {form.collectedFor === 'onBehalf' ? (
                            <p className={SMALL}>
                              The invoice with this balance goes to the client with the delivery note, from the Send note and invoice on WhatsApp button after saving.
                            </p>
                          ) : null}
                        </fieldset>
                      </Fold>
                    )
                  })()}

                  <label className="field">
                    <span className="sr-only">Feedback</span>
                    <textarea
                      className="admin-input w-full"
                      rows={2}
                      value={form.feedback}
                      maxLength={500}
                      placeholder="Feedback (optional)"
                      aria-label="Feedback"
                      onChange={(event) => patchForm(key, { feedback: event.target.value })}
                    />
                  </label>

                  <SignPad
                    value={form.drawn}
                    onChange={(image) => patchForm(key, { drawn: image })}
                    memoryKey={padKey(key)}
                    label="Draw the collector's signature here"
                    showButtons={false}
                    onActions={(actions) => {
                      pads.current[key] = actions
                    }}
                  />

                  {/* Under the pad, on the left: the two things that change the drawing, then the
                      button that saves. There is no stroke count and no minimum anywhere. */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn-line admin-small"
                      disabled={saving === key}
                      onClick={() => pads.current[key]?.clear()}
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      className="btn-line admin-small"
                      disabled={saving === key}
                      onClick={() => pads.current[key]?.undo()}
                    >
                      Undo last stroke
                    </button>
                    <button
                      type="button"
                      className="btn-dark"
                      disabled={!ready || saving === key}
                      onClick={() => pressSave(key)}
                    >
                      {saving === key ? 'Saving…' : 'Save collection'}
                    </button>
                  </div>

                  {!ready ? (
                    <p className={SMALL}>
                      {!form.collector.trim()
                        ? 'Type who is collecting.'
                        : 'Choose Customer or On behalf of customer.'}
                    </p>
                  ) : null}

                  {/* Item 1: an empty pad is a question with two answers, never a block. */}
                  {asking ? (
                    <div className="rounded-md border border-line bg-white p-2">
                      <p className="text-[13px] font-semibold">Save without a signature?</p>
                      <p className={SMALL}>Nobody has signed the pad. The collection is saved as it stands.</p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button type="button" className="btn-dark" onClick={() => void saveNow(key)}>
                          Yes, save
                        </button>
                        <button type="button" className="btn-line admin-small" onClick={() => setAskSave('')}>
                          Go back
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* Item 2: the answer to Save collection, in the card it was pressed on. */}
                  {result && result.key === key ? (
                    <p className={result.ok ? 'text-[13px] text-ink-soft' : 'form-error'}>{result.text}</p>
                  ) : null}

                  {sameClientOf(card.invoice).length > 0 ? (
                    <div className="space-y-1 border-t border-line pt-3">
                      <p className="text-[13px] font-semibold">Add other approved items of this client</p>
                      <p className={SMALL}>
                        One signature covers every invoice ticked here as well as the item on this card.
                      </p>
                      <ul className="space-y-1">
                        {sameClientOf(card.invoice).map((invoice) => {
                          const count = waitingLines(invoice).length
                          return (
                            <li key={invoice.id}>
                              <label className="admin-check">
                                <input
                                  type="checkbox"
                                  checked={form.extras[invoice.id] === true}
                                  onChange={(event) =>
                                    patchForm(key, {
                                      extras: { ...form.extras, [invoice.id]: event.target.checked },
                                    })
                                  }
                                />
                                <span>
                                  {invoice.number} · {count} approved item{count === 1 ? '' : 's'} waiting
                                </span>
                              </label>
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : (
                <button type="button" className="btn-line admin-small" onClick={() => openForm(card)}>
                  Collect this item
                </button>
              )}
              </div>
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/* ------------------------------------------------------------------------------------ the panel */

export function WorkshopPanel({ viewer, orgId, start }: Props) {
  /* PHASE 33, ITEM 1: one section at a time, and no tab strip at all. The shell says which of the
     two this is, so Assigned Invoices opens straight onto the assigned list and Pickup straight
     onto the pickup one; neither offers the other. */
  const section = start ?? 'assigned'
  const [tick, setTick] = useState(0)
  const [invoices, setInvoices] = useState<Invoice[]>([])
  /**
   * PHASE 32, ITEM 1: true from the first render of a new sub account until its invoices are here,
   * so the account that was on screen a moment ago never stays there. The version ties this panel
   * to the live listener: when its answer lands, this panel reads the list again.
   */
  const [reading, setReading] = useState(true)
  /**
   * ITEM 6 — WHY THE LISTS USED TO JUMP, AND WHAT FIXES IT FOR ALL THREE.
   *
   * `reload()` set `reading` back to true on EVERY call, and the render below shows "Loading…" and
   * nothing else while `reading` is true. So every live answer, every tick and every change raised
   * anywhere on the screen tore the whole list out of the page and built a new one: the box being
   * typed into was a different box afterwards, which is why the cursor and the half-typed name went,
   * and why the page scrolled back to the top. Nothing was wrong with the field itself.
   *
   * The fix is that "Loading…" is only for the first read of a section. After that a refresh updates
   * the rows in place: same components, same keys, same box, so the caret, the text and the scroll
   * all stay where the person put them. Assigned, Pickup and Demurrage share this panel, so they are
   * all fixed by the one change.
   */
  const loadedOnce = useRef(false)
  const live = useInvoicesVersion()
  const [roster, setRoster] = useState<{ email: string; name: string }[]>([])
  const [office, setOffice] = useState('')
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setError(null)
    // ITEM 6: only the first read shows "Loading…". A later refresh keeps the rows on screen.
    if (!loadedOnce.current) setReading(true)
    try {
      const org = orgId || 'local'
      /* PHASE 55: the sub account in view — the one an owner or admin opened, or a staff
         login's own. The owner belongs to no office of their own, so officeOf(email) alone
         left every shipment list empty for them. */
      const office = currentOfficeId() || officeOf(viewer.email)
      setInvoices(listInvoices(org))
      // Item 4: that office's active staff, and the business's admins with them. The invites list
      // says who is staff and where they work; the users list says who is an admin.
      const rosterByEmail = new Map<string, { email: string; name: string }>()
      listInvites()
        .filter((invite) => invite.orgId === org && invite.status !== 'revoked' && !invite.disabled)
        .filter((invite) => !office || officeOf(invite.email) === office)
        .forEach((invite) => {
          const email = invite.email.toLowerCase()
          rosterByEmail.set(email, { email, name: invite.name || invite.email })
        })
      try {
        const people = await listPeople(org)
        people
          .filter((person) => person.role === 'admin' && !person.disabled)
          .forEach((person) => {
            const email = person.email.toLowerCase()
            if (!email || rosterByEmail.has(email)) return
            rosterByEmail.set(email, { email, name: person.name || person.email })
          })
      } catch {
        // The admins could not be read; the office's own staff are still offered.
      }
      setRoster([...rosterByEmail.values()].sort((left, right) => left.name.localeCompare(right.name)))
      setOffice(office)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'This list could not be read.')
    } finally {
      loadedOnce.current = true
      setReading(false)
    }
  }, [orgId, viewer.email])

  useEffect(() => {
    void reload()
  }, [reload, tick, live])

  /* Give back the scroll position the person left behind. */
  useEffect(() => {
    const saved = readPlace(section).scroll
    if (saved > 0) window.setTimeout(() => window.scrollTo(0, saved), 0)
    const remember = () => writePlace(section, { scroll: window.scrollY })
    window.addEventListener('scroll', remember, { passive: true })
    return () => {
      remember()
      window.removeEventListener('scroll', remember)
    }
  }, [section])

  function changed() {
    setTick((value) => value + 1)
  }

  return (
    <section className="space-y-4">
      {/* PHASE 33, ITEM 1: the section's own title, and nothing that switches to the other one.
          PHASE 38, ITEMS 3 AND 4: the sentence under the title is gone from both sections. */}
      <div className="space-y-1">
        <h2 className="text-[16px] font-semibold">{section === 'assigned' ? 'Assigned Invoices' : 'Pickup'}</h2>
      </div>

      {error ? (
        <div className="space-y-2">
          <p className="form-error">{error}</p>
          <button type="button" className="btn-line admin-small" onClick={() => setTick((value) => value + 1)}>
            Retry
          </button>
        </div>
      ) : null}

      {reading ? (
        <div className="app-card">
          <p className="text-[13px] leading-5 text-body">Loading…</p>
        </div>
      ) : null}

      {!reading && section === 'assigned' ? (
        <SectionBoundary name="Assigned Invoices">
          <AssignedSection
            invoices={invoices}
            roster={roster}
            viewer={viewer}
            orgId={orgId || 'local'}
            officeKey={office}
            onChanged={changed}
          />
        </SectionBoundary>
      ) : null}

      {!reading && section === 'pickup' ? (
        <SectionBoundary name="Pickup">
          <PickupSection invoices={invoices} viewer={viewer} orgId={orgId || 'local'} onChanged={changed} />
        </SectionBoundary>
      ) : null}
    </section>
  )
}