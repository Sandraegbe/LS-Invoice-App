import { useState } from 'react'
import { useInvoicesVersion } from '../data/invoices'
import {
  DELIVERY_COLUMNS,
  RHYTHMS,
  UNPAID_NOTE,
  customPeriod,
  deliveryCells,
  deliveryHtml,
  deliveryRows,
  deliveryText,
  itemsPerClient,
  periodBefore,
  type Rhythm,
} from '../data/deliveryList'
import { readSettings } from '../data/settings'
import { buildTablePdf, printHtml, shareOrSavePdf } from '../lib/tablePdf'

const KEY = 'ls-invoice.delivery-rhythm'

type Choice = Rhythm | 'custom'

function savedRhythm(): Choice {
  try {
    const value = localStorage.getItem(KEY)
    if (RHYTHMS.some((item) => item.id === value)) return value as Choice
  } catch {
    // The device may refuse storage; the list still works.
  }
  return 'weekly'
}

const isoDay = (value: Date) =>
  `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`

/** Settings: the paid-invoice list for delivery, by week, fortnight, month, quarter, year or a choice of your own. */
export function DeliveryLists({ orgId }: { orgId: string }) {
  useInvoicesVersion()
  const [choice, setChoice] = useState<Choice>(savedRhythm)
  const [back, setBack] = useState(0)
  const [fromDay, setFromDay] = useState(() => isoDay(new Date(Date.now() - 30 * 86400000)))
  const [toDay, setToDay] = useState(() => isoDay(new Date()))
  /** The invoices ticked on the Custom list, by invoice number. */
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const custom = choice === 'custom'
  const period = custom ? customPeriod(fromDay, toDay) : periodBefore(choice, back)
  const rows = deliveryRows(orgId, period)
  const used = custom ? rows.filter((row) => chosen[row.invoiceNumber]) : rows
  const title = custom ? 'Treatment Items List' : `${RHYTHMS.find((item) => item.id === choice)?.label} Treatment Items List`
  const numbers = Array.from(new Set(rows.map((row) => row.invoiceNumber)))
  const table = deliveryCells(rows)
  const counts = itemsPerClient(rows)

  function pick(next: Choice) {
    setChoice(next)
    setBack(0)
    if (next === 'custom') return
    try {
      localStorage.setItem(KEY, next)
    } catch {
      // Nothing to keep it in; it simply opens on Weekly next time.
    }
  }

  async function makePdf() {
    const cells = deliveryCells(used)
    return buildTablePdf({
      businessName: readSettings().businessName,
      title,
      subtitle: period.label,
      columns: DELIVERY_COLUMNS,
      rows: cells.cells,
      notes: cells.notes,
    })
  }

  function print() {
    const settings = readSettings()
    const head = settings.businessName ? `<h2 style="margin:0 0 6px">${settings.businessName.replace(/</g, '&lt;')}</h2>` : ''
    printHtml(deliveryHtml(title, period, used, head))
  }

  async function sharePdf(whatsapp: boolean) {
    setBusy(true)
    setProblem('')
    try {
      const result = await shareOrSavePdf(await makePdf(), 'treatment-items-list.pdf', title)
      if (whatsapp && result === 'saved') {
        window.open(`https://wa.me/?text=${encodeURIComponent(deliveryText(title, period, used))}`, '_blank', 'noopener')
      }
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : 'The file could not be made.')
    } finally {
      setBusy(false)
    }
  }

  const text = deliveryText(title, period, used)
  const none = used.length === 0
  let last = ''
  const seen = new Set<string>()

  return (
    <div className="space-y-3">
      <div className="inline-flex flex-wrap" role="tablist">
        {[...RHYTHMS.map((item) => ({ id: item.id as Choice, label: item.label })), { id: 'custom' as Choice, label: 'Custom' }].map(
          (item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={choice === item.id}
              className={`border border-line px-3 py-2 text-[13px] font-semibold ${choice === item.id ? 'bg-black text-white' : 'bg-white text-ink'}`}
              style={{ borderRadius: 0 }}
              onClick={() => pick(item.id)}
            >
              {item.label}
            </button>
          ),
        )}
      </div>

      {custom ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px]">
            From
            <input type="date" className="admin-input mt-1 block" value={fromDay} onChange={(event) => setFromDay(event.target.value)} />
          </label>
          <label className="text-[12px]">
            To
            <input type="date" className="admin-input mt-1 block" value={toDay} onChange={(event) => setToDay(event.target.value)} />
          </label>
          <button type="button" className="btn-line admin-small" onClick={() => setChosen(Object.fromEntries(numbers.map((number) => [number, true])))}>
            Select all
          </button>
          <button type="button" className="btn-line admin-small" onClick={() => setChosen({})}>
            Clear
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-center gap-2">
          <button type="button" className="inv-filter" aria-label="Earlier" onClick={() => setBack(back + 1)}>
            ‹
          </button>
          <span className="text-[13px] font-semibold">{period.label}</span>
          <button type="button" className="inv-filter" aria-label="Later" disabled={back === 0} onClick={() => setBack(back - 1)}>
            ›
          </button>
        </div>
      )}

      <div className="flex flex-wrap justify-center gap-2">
        <button type="button" className="btn-line admin-small" disabled={none || busy} onClick={print}>
          Print
        </button>
        <button type="button" className="btn-line admin-small" disabled={none || busy} onClick={() => void sharePdf(false)}>
          PDF
        </button>
        <button type="button" className="btn-line admin-small" disabled={none || busy} onClick={() => void sharePdf(true)}>
          WhatsApp
        </button>
        <a
          className="btn-line admin-small"
          aria-disabled={none}
          href={`mailto:?subject=${encodeURIComponent(title + ' · ' + period.label)}&body=${encodeURIComponent(text.replace(/```|\*/g, ''))}`}
        >
          Email
        </a>
      </div>
      {problem ? <p className="form-error">{problem}</p> : null}

      {rows.length === 0 ? null : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className="bg-cream text-left">
                {custom ? <th className="border border-line px-2 py-1" /> : null}
                {DELIVERY_COLUMNS.map((column) => (
                  <th key={column.head} className="border border-line px-2 py-1">
                    {column.head}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const firstOfInvoice = !seen.has(row.invoiceNumber)
                seen.add(row.invoiceNumber)
                const first = row.client !== last
                last = row.client
                const cells = table.cells[index]
                return (
                  <tr key={row.key} className="align-top">
                    {custom ? (
                      <td className="border border-line px-2 py-1 text-center">
                        {firstOfInvoice ? (
                          <input
                            type="checkbox"
                            aria-label={`Include ${row.invoiceNumber}`}
                            checked={chosen[row.invoiceNumber] === true}
                            onChange={(event) => setChosen({ ...chosen, [row.invoiceNumber]: event.target.checked })}
                          />
                        ) : null}
                      </td>
                    ) : null}
                    <td className="border border-line px-2 py-1 font-semibold">{cells[0]}</td>
                    <td className="border border-line px-2 py-1 text-center">{first ? counts[row.client] : ''}</td>
                    <td className="border border-line px-2 py-1">{cells[2]}</td>
                    <td className="border border-line px-2 py-1">
                      {cells[3]}
                      {row.unpaidApproved ? <div className="text-[11px] text-muted">{UNPAID_NOTE}</div> : null}
                    </td>
                    <td className="border border-line px-2 py-1">{cells[4]}</td>
                    <td className="border border-line px-2 py-1">{cells[5]}</td>
                    <td className="border border-line px-2 py-1">{cells[6]}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}