import { useState } from 'react'
import { setLineDuties, useInvoicesVersion } from '../data/invoices'
import {
  DELIVERY_COLUMNS,
  UNPAID_NOTE,
  deliveryCells,
  deliveryHtml,
  deliveryText,
  personKey,
  staffRows,
  customPeriod,
  type StaffRow,
} from '../data/deliveryList'
import { readSettings } from '../data/settings'
import { readSeal, sealDay, sealSvg } from '../data/seal'
import { inPeriod, isRecent } from './PeriodPicker'
import { buildTablePdf, printHtml, shareOrSavePdf } from '../lib/tablePdf'

/** The widest date among the rows, so the stamp can carry the day the work was given out. */
function latestAssigned(rows: StaffRow[]): string {
  return rows.map((row) => row.assignedOn).filter(Boolean).sort().pop() ?? ''
}

interface DutyDraft {
  parts: string[]
  extra: string
}

/** Assigned, under Cobblers & Technicians: the items one person works on, with the organisation's round stamp. */
export function StaffWork({ orgId, name, period: chosenPeriod, needle }: { orgId: string; name: string; period: string; needle: string }) {
  useInvoicesVersion()
  const [editing, setEditing] = useState('')
  const [draft, setDraft] = useState<Record<string, DutyDraft>>({})
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const everything = staffRows(orgId, name)
  // Finished work older than two months stays out of sight until it is searched for or a month is picked.
  const plain = chosenPeriod === 'all' && !needle
  const rows = everything.filter((row) => {
    const day = row.assignedOn || row.madeOn
    if (!inPeriod(day, chosenPeriod)) return false
    if (plain && row.approved && !isRecent(day, 60)) return false
    if (!needle) return true
    return [row.client, row.invoiceNumber, row.description, row.treatment, row.level].join(' ').toLowerCase().includes(needle)
  })
  const cells = deliveryCells(rows)
  const title = `${name} Assigned items`
  const period = customPeriod('', '')
  const shownPeriod = { ...period, label: `${rows.length} ${rows.length === 1 ? 'item' : 'items'}` }

  function seal(size: number) {
    const config = readSeal()
    return sealSvg(config, sealDay(config, latestAssigned(rows)), size)
  }

  function print() {
    const settings = readSettings()
    const head = settings.businessName ? `<h2 style="margin:0 0 6px">${settings.businessName.replace(/</g, '&lt;')}</h2>` : ''
    printHtml(deliveryHtml(title, shownPeriod, rows, head, `<div style="margin-top:16px;text-align:right">${seal(150)}</div>`))
  }

  async function share(whatsapp: boolean) {
    setBusy(true)
    setProblem('')
    try {
      const blob = await buildTablePdf({
        businessName: readSettings().businessName,
        title,
        subtitle: shownPeriod.label,
        columns: DELIVERY_COLUMNS,
        rows: cells.cells,
        notes: cells.notes,
        seal: seal(300),
      })
      const result = await shareOrSavePdf(blob, `${name.replace(/\s+/g, '-').toLowerCase()}-assigned-items.pdf`, title)
      if (whatsapp && result === 'saved') {
        window.open(`https://wa.me/?text=${encodeURIComponent(deliveryText(title, shownPeriod, rows))}`, '_blank', 'noopener')
      }
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : 'The file could not be made.')
    } finally {
      setBusy(false)
    }
  }

  function startEdit(row: StaffRow) {
    const next: Record<string, DutyDraft> = {}
    for (const member of row.people) {
      next[personKey(member)] = { parts: [], extra: '' }
    }
    setDraft(next)
    setEditing(row.key)
  }

  async function saveDuties(row: StaffRow) {
    setBusy(true)
    setProblem('')
    try {
      const duties: Record<string, string[]> = {}
      for (const [key, value] of Object.entries(draft)) {
        duties[key] = [...value.parts, ...value.extra.split(',').map((word) => word.trim()).filter(Boolean)]
      }
      await setLineDuties(row.invoiceId, row.lineId, duties)
      setEditing('')
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : 'The duties could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  let last = ''

  return (
    <div className="space-y-3">
      {(
        <>
          <div className="flex flex-wrap justify-center gap-2">
            <button type="button" className="btn-line admin-small" disabled={rows.length === 0 || busy} onClick={print}>
              Print
            </button>
            <button type="button" className="btn-line admin-small" disabled={rows.length === 0 || busy} onClick={() => void share(false)}>
              PDF
            </button>
            <button type="button" className="btn-line admin-small" disabled={rows.length === 0 || busy} onClick={() => void share(true)}>
              WhatsApp
            </button>
          </div>
          {problem ? <p className="form-error">{problem}</p> : null}

          {rows.length === 0 ? null : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr className="bg-cream text-left">
                    {DELIVERY_COLUMNS.map((column) => (
                      <th key={column.head} className="border border-line px-2 py-1">
                        {column.head}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => {
                    const first = row.client !== last
                    last = row.client
                    const line = cells.cells[index]
                    const shared = row.people.length > 1
                    return (
                      <tr key={row.key} className="align-top">
                        <td className="border border-line px-2 py-1 font-semibold">{line[0]}</td>
                        <td className="border border-line px-2 py-1 text-center">{first ? line[1] : ''}</td>
                        <td className="border border-line px-2 py-1">{line[2]}</td>
                        <td className="border border-line px-2 py-1">
                          {line[3]}
                          {row.unpaidApproved ? <div className="text-[11px] text-muted">{UNPAID_NOTE}</div> : null}
                        </td>
                        <td className="border border-line px-2 py-1">
                          {line[4]}
                          {shared ? (
                            <button type="button" className="mt-1 block text-[11px] underline" onClick={() => (editing === row.key ? setEditing('') : startEdit(row))}>
                              {editing === row.key ? 'Close' : 'Set duties'}
                            </button>
                          ) : null}
                          {editing === row.key ? (
                            <div className="mt-2 space-y-2">
                              {row.people.map((member) => {
                                const key = personKey(member)
                                const value = draft[key] ?? { parts: [], extra: '' }
                                return (
                                  <div key={key} className="border-t border-line pt-1">
                                    <strong>{member.name}</strong>
                                    {row.parts.map((part) => (
                                      <label key={part} className="flex items-center gap-1">
                                        <input
                                          type="checkbox"
                                          checked={value.parts.includes(part)}
                                          onChange={(event) =>
                                            setDraft({
                                              ...draft,
                                              [key]: {
                                                ...value,
                                                parts: event.target.checked ? [...value.parts, part] : value.parts.filter((item) => item !== part),
                                              },
                                            })
                                          }
                                        />
                                        {part}
                                      </label>
                                    ))}
                                    <input
                                      className="admin-input mt-1 w-full"
                                      placeholder="Other work"
                                      value={value.extra}
                                      onChange={(event) => setDraft({ ...draft, [key]: { ...value, extra: event.target.value } })}
                                    />
                                  </div>
                                )
                              })}
                              <button type="button" className="btn-line admin-small" disabled={busy} onClick={() => void saveDuties(row)}>
                                Save
                              </button>
                            </div>
                          ) : null}
                        </td>
                        <td className="border border-line px-2 py-1">{line[5]}</td>
                        <td className="border border-line px-2 py-1">{line[6]}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  )
}
