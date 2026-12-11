import { useState } from 'react'
import { invoicePdfBlob } from './InvoiceFiles'
import { formatNaira } from '../lib/format'
import { writeAudit } from '../data/audit'
import { findOffice } from '../data/offices'
import { markSent, sendBlockers, type Invoice } from '../data/invoices'

/**
 * The message offered with a signed invoice. It is only a draft: the person reads it, changes it
 * and sends it. It names what was paid, and mentions a balance only when one is really owed.
 */
export function draftWords(invoice: Invoice): string {
  const office = findOffice(invoice.officeId)
  const name = office && office.name ? office.name : 'our office'
  const who = (invoice.clientName || '').trim()
  const owed = invoice.balanceKobo > 0 ? ` The balance on it is ${formatNaira(invoice.balanceKobo)}.` : ''
  return `Hello${who ? ` ${who}` : ''}, please find your invoice ${invoice.number || ''} attached. We received ${formatNaira(invoice.paidKobo)}.${owed} Thank you for choosing ${name}.`
}

/** WhatsApp wants the country code: a number starting with 0 is taken as Nigerian. */
function whatsappDigits(typed: string): string {
  const digits = typed.replace(/[^0-9]/g, '')
  if (!digits) return ''
  return digits.startsWith('0') ? `234${digits.slice(1)}` : digits
}

function fileNameOf(invoice: Invoice): string {
  const client = (invoice.clientName || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
  return `${client ? `${client} - ` : ''}${invoice.number || invoice.id}.pdf`
}

/**
 * SEND A SIGNED INVOICE ON WHATSAPP. The person types the number (or leaves it empty and picks the
 * chat inside WhatsApp) and edits the words. Pressing the button saves the invoice PDF and opens
 * WhatsApp at once. A link cannot attach a file by itself, so the PDF is saved to the device first
 * and is the file to attach in the chat; on a phone, "Share the PDF itself" hands the file over
 * directly.
 */
export function SendInvoiceDialog({
  invoice,
  actorEmail,
  onClose,
  onSent,
}: {
  invoice: Invoice
  actorEmail: string
  onClose: () => void
  onSent: () => void
}) {
  const [number, setNumber] = useState('')
  const [words, setWords] = useState(() => draftWords(invoice))
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const missing = sendBlockers(invoice)

  async function record(how: string) {
    const label = invoice.number || invoice.id
    writeAudit({
      action: 'invoice.sent',
      actorEmail,
      orgId: invoice.orgId,
      target: label,
      detail: `Invoice ${label} sent to the client by ${how}.`,
    })
    if (!invoice.sentAt) await markSent(invoice.id)
    onSent()
  }

  async function openWhatsApp() {
    setProblem('')
    setBusy(true)
    try {
      const blob = await invoicePdfBlob(invoice, 'INVOICE')
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileNameOf(invoice)
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 4000)
      const digits = whatsappDigits(number)
      const text = encodeURIComponent(words)
      window.open(digits ? `https://wa.me/${digits}?text=${text}` : `https://wa.me/?text=${text}`, '_blank', 'noopener,noreferrer')
      await record('WhatsApp')
      onClose()
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : 'WhatsApp did not open.')
    } finally {
      setBusy(false)
    }
  }

  async function sharePdf() {
    setProblem('')
    setBusy(true)
    try {
      const blob = await invoicePdfBlob(invoice, 'INVOICE')
      const file = new File([blob], fileNameOf(invoice), { type: 'application/pdf' })
      if (typeof navigator.share !== 'function' || (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] }))) {
        setProblem('This device cannot share a file. Use Open WhatsApp instead.')
        return
      }
      await navigator.share({ title: `Invoice ${invoice.number}`, text: words, files: [file] })
      await record('Share')
      onClose()
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'AbortError') return
      setProblem('The share sheet did not open.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-3 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label={`Send invoice ${invoice.number}`}
      onClick={onClose}
    >
      <div className="w-full max-w-[420px] rounded-[12px] bg-white p-4" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-[17px] font-semibold text-ink">Send on WhatsApp</h3>
            <p className="text-[12px] text-muted">
              {invoice.clientName} · {invoice.number}
            </p>
          </div>
          <button type="button" className="inv-filter" onClick={onClose}>
            Close
          </button>
        </div>

        {missing.length > 0 ? (
          <p className="mt-3 text-[13px] text-ink">
            Not ready to send yet: {missing.join(' and ')} {missing.length === 1 ? 'is' : 'are'} still missing.
          </p>
        ) : (
          <>
            <label className="mt-3 block text-[13px] font-semibold text-ink" htmlFor="wa-number">
              WhatsApp number
            </label>
            <input
              id="wa-number"
              className="admin-input mt-1 w-full"
              inputMode="tel"
              autoComplete="off"
              value={number}
              onChange={(event) => setNumber(event.target.value)}
              placeholder="Type the number, e.g. 0803 000 0000"
            />
            <p className="mt-1 text-[11px] text-muted">Leave it empty to choose the chat inside WhatsApp.</p>

            <label className="mt-3 block text-[13px] font-semibold text-ink" htmlFor="wa-words">
              Message
            </label>
            <textarea
              id="wa-words"
              className="admin-input mt-1 w-full"
              rows={5}
              value={words}
              onChange={(event) => setWords(event.target.value)}
            />
            <p className="mt-1 text-[11px] text-muted">
              The signed invoice PDF is saved to this device when WhatsApp opens. Attach it in the chat.
            </p>

            <div className="mt-3 grid gap-2">
              <button type="button" className="btn-dark justify-center" disabled={busy} onClick={() => void openWhatsApp()}>
                {busy ? 'Preparing…' : 'Open WhatsApp'}
              </button>
              <button type="button" className="btn-line justify-center" disabled={busy} onClick={() => void sharePdf()}>
                Share the PDF itself
              </button>
            </div>
          </>
        )}
        {problem ? <p className="mt-2 text-[12px] text-stamp">{problem}</p> : null}
      </div>
    </div>
  )
}
