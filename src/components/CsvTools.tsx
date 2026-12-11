import { useRef, useState } from 'react'
import type { SignedInUser } from '../data/auth'
import { listClients, saveClient } from '../data/clients'
import { listInvoices } from '../data/invoices'
import { pickupLabel, pickupStatusOf } from '../data/pickup'
import { assigneesLabel } from '../data/worklist'
import { downloadCsv, parseCsv, toCsv } from '../lib/csv'

const naira = (kobo: number) => (kobo / 100).toFixed(2)
const today = () => new Date().toISOString().slice(0, 10)

interface Found {
  name: string
  phone: string
  address: string
}

/** Finds the column for a heading, whatever the capitals or the wording around it. */
function column(head: string[], words: string[]): number {
  return head.findIndex((title) => words.some((word) => title.trim().toLowerCase().includes(word)))
}

/** Admin Settings: CSV export of invoices and clients, and CSV import of clients. */
export function CsvTools({ user }: { user: SignedInUser }) {
  const picker = useRef<HTMLInputElement | null>(null)
  const [found, setFound] = useState<Found[]>([])
  const [skipped, setSkipped] = useState(0)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const [problem, setProblem] = useState('')

  function exportInvoices() {
    const rows = listInvoices(user.orgId).flatMap((invoice) =>
      invoice.lines.map((line) => [
        invoice.number,
        invoice.issuedAt.slice(0, 10),
        invoice.clientName,
        invoice.clientPhone,
        line.serial,
        line.item,
        line.service,
        line.category,
        line.description,
        line.quantity,
        naira(line.rateKobo),
        naira(line.amountKobo),
        (line.speed ?? invoice.speed) === 'express' ? 'Express' : 'Standard',
        line.notPaid ? 'Not paid' : 'Paid',
        assigneesLabel(line),
        line.workApproved ? 'Yes' : 'No',
        pickupLabel(pickupStatusOf(line)),
        naira(invoice.totalKobo),
        naira(invoice.paidKobo),
        naira(invoice.balanceKobo),
      ]),
    )
    downloadCsv(
      `invoices-${today()}.csv`,
      toCsv(
        ['Invoice', 'Date', 'Client', 'Phone', 'No.', 'Item', 'Service', 'Category', 'Description', 'Quantity', 'Rate', 'Amount', 'Service level', 'Payment', 'Assigned to', 'Work approved', 'Pickup', 'Invoice total', 'Paid', 'Balance'],
        rows,
      ),
    )
  }

  function exportClients() {
    const rows = listClients(user.orgId).map((client) => [client.name, client.phone, client.address])
    downloadCsv(`clients-${today()}.csv`, toCsv(['Name', 'Phone', 'Address'], rows))
  }

  function template() {
    downloadCsv('clients-template.csv', toCsv(['Name', 'Phone', 'Address'], [['Example Client', '08000000000', 'Example address']]))
  }

  async function read(file: File | undefined) {
    setDone('')
    setProblem('')
    setFound([])
    setSkipped(0)
    if (!file) return
    try {
      const rows = parseCsv(await file.text())
      const head = rows[0] ?? []
      const nameAt = column(head, ['name'])
      const phoneAt = column(head, ['phone', 'mobile', 'tel'])
      const addressAt = column(head, ['address'])
      if (nameAt < 0) {
        setProblem('The first row must have a Name heading.')
        return
      }
      const have = new Set(listClients(user.orgId).map((client) => `${client.name.trim().toLowerCase()}|${(client.phone ?? '').trim()}`))
      const fresh: Found[] = []
      let same = 0
      for (const row of rows.slice(1)) {
        const name = (row[nameAt] ?? '').trim()
        if (!name) continue
        const phone = phoneAt >= 0 ? (row[phoneAt] ?? '').trim() : ''
        const key = `${name.toLowerCase()}|${phone}`
        if (have.has(key)) {
          same += 1
          continue
        }
        have.add(key)
        fresh.push({ name, phone, address: addressAt >= 0 ? (row[addressAt] ?? '').trim() : '' })
      }
      setFound(fresh)
      setSkipped(same)
    } catch {
      setProblem('That file could not be read.')
    }
  }

  async function importAll() {
    setBusy(true)
    setProblem('')
    let added = 0
    let failed = 0
    for (const client of found) {
      try {
        await saveClient(client, { email: user.email, orgId: user.orgId })
        added += 1
      } catch {
        failed += 1
      }
    }
    setBusy(false)
    setFound([])
    setDone(`${added} added${failed ? `, ${failed} not saved` : ''}`)
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-line admin-small" onClick={exportInvoices}>
          Export invoices
        </button>
        <button type="button" className="btn-line admin-small" onClick={exportClients}>
          Export clients
        </button>
        <button type="button" className="btn-line admin-small" onClick={template}>
          Client template
        </button>
        <button type="button" className="btn-dark admin-small" onClick={() => picker.current?.click()} disabled={busy}>
          Import clients
        </button>
        <input
          ref={picker}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(event) => {
            void read(event.target.files?.[0])
            event.target.value = ''
          }}
        />
      </div>
      {found.length > 0 ? (
        <div className="space-y-2">
          <p className="text-[13px]">
            {found.length} new {found.length === 1 ? 'client' : 'clients'}
            {skipped ? `, ${skipped} already saved` : ''}
          </p>
          <button type="button" className="btn-dark admin-small" onClick={() => void importAll()} disabled={busy}>
            {busy ? 'Adding…' : 'Add them'}
          </button>
        </div>
      ) : null}
      {done ? <p className="text-[13px]">{done}</p> : null}
      {problem ? <p className="form-error">{problem}</p> : null}
    </div>
  )
}
