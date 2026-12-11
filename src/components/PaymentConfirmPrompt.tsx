import { useEffect, useState } from 'react'
import { formatNaira } from '../lib/format'
import { writeAudit } from '../data/audit'
import { afterSignatureChange } from '../data/handoff'
import { answerTreatUnpaid, findInvoice, setPaidStamp } from '../data/invoices'
import {
  answerPaymentCheck,
  decisionOf,
  watchOpenPaymentChecks,
  type PaymentCheck,
} from '../data/paymentChecks'
import type { SignedInUser } from '../data/auth'

/**
 * The pop-up the owner and the admins see when an office has recorded a payment. They answer by
 * typing "Payment confirmed", "Payment not confirmed" or "Wait". Only a confirmation switches the
 * Paid stamp on, which is what lets the client's copy go to the Drive.
 */
export function PaymentConfirmPrompt({ user }: { user: SignedInUser }) {
  const [rows, setRows] = useState<PaymentCheck[]>([])
  const [clock, setClock] = useState(() => Date.now())
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (user.role !== 'admin') return
    let stop: (() => void) | null = null
    let live = true
    void watchOpenPaymentChecks(user.orgId, setRows).then((off) => {
      if (live) stop = off
      else off()
    })
    const tick = window.setInterval(() => setClock(Date.now()), 30_000)
    return () => {
      live = false
      if (stop) stop()
      window.clearInterval(tick)
    }
  }, [user.role, user.orgId])

  if (user.role !== 'admin') return null
  const due = rows.find((row) => !row.snoozeUntil || row.snoozeUntil <= new Date(clock).toISOString())
  if (!due) return null
  const waiting = rows.length

  async function answer() {
    const decision = decisionOf(typed)
    if (!decision || decision === 'pending') {
      setError('Type exactly: Payment confirmed, Payment not confirmed or Wait.')
      return
    }
    if (!due) return
    setBusy(true)
    setError('')
    try {
      if (decision === 'confirmed') {
        const before = findInvoice(due.invoiceId)
        if (!before) throw new Error('That invoice is not on this device yet. Try again in a moment.')
        const result = await setPaidStamp(before.id, true, 'Payment confirmed', {
          email: user.email,
          role: user.role,
          permissions: user.permissions as unknown as Record<string, boolean>,
        })
        await afterSignatureChange(before, result.invoice, { email: user.email, name: user.name })
      }
      await answerPaymentCheck(due.id, decision, user.email)
      writeAudit({
        action: 'invoice.payment-recorded',
        actorEmail: user.email,
        orgId: user.orgId,
        target: due.invoiceNo,
        detail: `Payment ${due.paymentNo} of ${formatNaira(due.amountKobo)} on ${due.invoiceNo}: ${
          decision === 'confirmed' ? 'payment confirmed' : decision === 'wait' ? 'told to wait' : 'payment not confirmed'
        }.`,
      })
      setTyped('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That answer could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  /** Treat Unpaid: the owner permits or declines with a button; the items are already in Assigned. */
  async function answerTreat(choice: 'permitted' | 'declined' | 'wait') {
    if (!due) return
    setBusy(true)
    setError('')
    try {
      if (choice !== 'wait') {
        await answerTreatUnpaid(due.invoiceId, choice, { email: user.email, role: user.role })
        writeAudit({
          action: 'invoice.assignees',
          actorEmail: user.email,
          orgId: user.orgId,
          target: due.invoiceNo,
          detail: `Treat Unpaid ${choice} on ${due.invoiceNo}.`,
        })
      }
      await answerPaymentCheck(due.id, choice === 'permitted' ? 'confirmed' : choice === 'declined' ? 'not-confirmed' : 'wait', user.email)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That answer could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  /** Discounted or free: only a heads-up, so the answer is "Noted" or "Later". */
  async function answerFree(choice: 'noted' | 'wait') {
    if (!due) return
    setBusy(true)
    setError('')
    try {
      await answerPaymentCheck(due.id, choice === 'noted' ? 'confirmed' : 'wait', user.email)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That answer could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  if (due.kind === 'free-handover') {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-3" role="dialog" aria-modal="true" aria-label="Discounted or free">
        <div className="w-full max-w-[420px] rounded-[12px] bg-white p-4 shadow-lg">
          <h2 className="text-[16px] font-semibold text-ink">Discounted or free</h2>
          <p className="mt-1 text-[13px] text-muted">
            {due.officeName || 'An office'} handed over items on {due.invoiceNo} for {due.clientName || 'the client'} and ticked
            Discounted or free. {formatNaira(due.amountKobo)} was still owed on the invoice.
          </p>
          {error ? <p className="form-error mt-2">{error}</p> : null}
          {waiting > 1 ? <p className="mt-2 text-[12px] text-muted">{waiting} alerts are waiting.</p> : null}
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-line admin-small" style={{ borderRadius: 0 }} disabled={busy} onClick={() => void answerFree('wait')}>
              Later
            </button>
            <button type="button" className="btn-dark admin-small" style={{ borderRadius: 0 }} disabled={busy} onClick={() => void answerFree('noted')}>
              Noted
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (due.kind === 'treat-unpaid') {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-3" role="dialog" aria-modal="true" aria-label="Treat Unpaid">
        <div className="w-full max-w-[420px] rounded-[12px] bg-white p-4 shadow-lg">
          <h2 className="text-[16px] font-semibold text-ink">Treat Unpaid</h2>
          <p className="mt-1 text-[13px] text-muted">
            {due.officeName || 'An office'} is treating the items on {due.invoiceNo} for {due.clientName || 'the client'} before
            payment. {formatNaira(due.amountKobo)} is still owed. The items are already in Assigned.
          </p>
          {error ? <p className="form-error mt-2">{error}</p> : null}
          <p className="mt-2 text-[12px] text-muted">
            Decline puts the invoice back to unpaid.{waiting > 1 ? ` ${waiting} requests are waiting.` : ''}
          </p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-line admin-small" style={{ borderRadius: 0 }} disabled={busy} onClick={() => void answerTreat('wait')}>
              Later
            </button>
            <button type="button" className="btn-line admin-small" style={{ borderRadius: 0 }} disabled={busy} onClick={() => void answerTreat('declined')}>
              Decline
            </button>
            <button type="button" className="btn-dark admin-small" style={{ borderRadius: 0 }} disabled={busy} onClick={() => void answerTreat('permitted')}>
              Permit
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-3"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm a payment"
    >
      <div className="w-full max-w-[420px] rounded-[12px] bg-white p-4 shadow-lg">
        <h2 className="text-[16px] font-semibold text-ink">Confirm this payment</h2>
        <p className="mt-1 text-[13px] text-muted">
          {due.officeName || 'An office'} recorded {formatNaira(due.amountKobo)}
          {due.method ? ` (${due.method})` : ''} on {due.invoiceNo} for {due.clientName || 'the client'}.
        </p>
        <label className="admin-label mt-3 block" htmlFor="payment-answer">
          Type: Payment confirmed, Payment not confirmed or Wait
        </label>
        <input
          id="payment-answer"
          className="admin-input"
          value={typed}
          autoComplete="off"
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void answer()
          }}
        />
        {error ? <p className="form-error mt-2">{error}</p> : null}
        <p className="mt-2 text-[12px] text-muted">
          Payment confirmed puts the Paid stamp on and lets the client&rsquo;s copy go to the Drive. Wait asks again in
          half an hour.
          {waiting > 1 ? ` ${waiting} payments are waiting.` : ''}
        </p>
        <div className="mt-3 flex justify-end">
          <button type="button" className="btn-dark" disabled={busy || typed.trim() === ''} onClick={() => void answer()}>
            {busy ? 'Saving…' : 'Submit'}
          </button>
        </div>
      </div>
    </div>
  )
}