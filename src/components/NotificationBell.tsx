import { useEffect, useState } from 'react'
import { formatNaira } from '../lib/format'
import { watchOpenPaymentChecks, type PaymentCheck } from '../data/paymentChecks'
import { enablePhoneAlerts, pushPermission, pushSupported, renewPhoneAlerts } from '../data/push'
import type { SignedInUser } from '../data/auth'

/**
 * The small bell in the top bar, for the owner and the admins only (goes in src\components).
 * A red count shows how many things are waiting on them: payments to confirm and Treat Unpaid
 * requests. Pressing it lists them; each one opens its invoice. Nothing is written here.
 */
export function NotificationBell({
  user,
  onOpenInvoice,
}: {
  user: SignedInUser
  onOpenInvoice: (invoiceId: string) => void
}) {
  const [rows, setRows] = useState<PaymentCheck[]>([])
  const [open, setOpen] = useState(false)
  const [alertNote, setAlertNote] = useState('')
  const [alertState, setAlertState] = useState(() => pushPermission())

  useEffect(() => {
    if (user.role !== 'admin') return
    let stop: (() => void) | null = null
    let live = true
    void watchOpenPaymentChecks(user.orgId, setRows).then((off) => {
      if (live) stop = off
      else off()
    })
    return () => {
      live = false
      if (stop) stop()
    }
  }, [user.role, user.orgId])

  useEffect(() => {
    if (user.role === 'admin') void renewPhoneAlerts()
  }, [user.role])

  if (user.role !== 'admin') return null

  async function turnOn() {
    setAlertNote('')
    const problem = await enablePhoneAlerts()
    setAlertState(pushPermission())
    setAlertNote(problem || 'Phone alerts are on for this device.')
  }

  return (
    <div className="relative">
      <button
        type="button"
        className="relative inline-flex h-9 w-9 items-center justify-center rounded-full border border-line bg-white"
        aria-label={rows.length > 0 ? `${rows.length} waiting for you` : 'Nothing waiting for you'}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9a6 6 0 1 1 12 0c0 6 2 7 2 7H4s2-1 2-7" />
          <path d="M10 20a2 2 0 0 0 4 0" />
        </svg>
        {rows.length > 0 ? (
          <span className="absolute -right-1 -top-1 min-w-[16px] rounded-full bg-red-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">
            {rows.length}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="absolute right-0 top-11 z-50 w-[300px] rounded-[10px] border border-line bg-white p-2 shadow-lg">
          {rows.length === 0 ? <p className="p-2 text-[13px] text-muted">Nothing is waiting for you.</p> : null}
          <ul className="flex flex-col gap-1">
            {rows.map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  className="w-full rounded-[8px] px-2 py-2 text-left hover:bg-[#faf6ea]"
                  onClick={() => {
                    setOpen(false)
                    onOpenInvoice(row.invoiceId)
                  }}
                >
                  <span className="block text-[13px] font-semibold text-ink">
                    {row.kind === 'treat-unpaid' ? 'Treat Unpaid' : row.kind === 'free-handover' ? 'Discounted or free' : 'Confirm a payment'} · {row.invoiceNo}
                  </span>
                  <span className="block text-[12px] text-muted">
                    {row.officeName || 'An office'} · {row.clientName || 'Client'} · {formatNaira(row.amountKobo)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {pushSupported() ? (
            <div className="mt-2 border-t border-line pt-2">
              {alertState === 'granted' ? (
                <p className="px-2 text-[12px] text-muted">{alertNote || 'Phone alerts are on for this device.'}</p>
              ) : (
                <>
                  <button type="button" className="btn-dark admin-small w-full" onClick={() => void turnOn()}>
                    Turn on phone alerts
                  </button>
                  {alertNote ? <p className="mt-1 px-2 text-[12px] text-muted">{alertNote}</p> : null}
                </>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}