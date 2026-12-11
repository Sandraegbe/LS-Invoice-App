/**
 * ITEM 10 AND 11 — GOOGLE DRIVE IN SETTINGS, ONE ROW PER SUB ACCOUNT.
 *
 * What the person asked for, in their words: in Settings (the All offices view) the shared card goes
 * and a "Google Drive" section lists every sub account — Lagos, PH, and any created later — as its
 * own row, with the office name, its chip (Connected / Not connected, on ONE line), the Google
 * email, its own Connect, Disconnect and Sync now, and its own waiting / syncing / failed count.
 *
 * Each row is the same DrivePanel an office's own users see, given exactly one office's id. That is
 * deliberate: one component, one wording, one layout, and a row that physically cannot describe,
 * connect, disconnect or sync any office but its own.
 *
 * THE ADMIN'S OWN PANEL IS NOT CONNECTED TO ANY DRIVE (item 11). This section lists offices; the
 * admin is not an office. There is no row for "All offices", nothing says Connected for the
 * business, nothing calls the Worker without an officeId, nothing creates "LS Invoice Files" and
 * nothing uploads. An invoice file goes to its own office's Drive, whoever signs, stamps, pays or
 * sends it.
 */
import { useState } from 'react'
import { listOffices } from '../data/offices'
import type { SignedInUser } from '../data/auth'
import { DrivePanel } from './DrivePanel'

interface Props {
  user: SignedInUser
  /** Connect and Sync now: the owner and an admin. */
  canManage: boolean
  /** Disconnect: the owner and an admin alone. */
  canDisconnect: boolean
  /** Draw the waiting / syncing / failed summary inside each row. */
  showSync: boolean
}

export function OfficeDriveList({ user, canManage, canDisconnect, showSync }: Props) {
  const offices = listOffices(user.orgId).filter((office) => office.active)
  const [openId, setOpenId] = useState('')
  const [listOpen, setListOpen] = useState(false)

  return (
    <section className="app-card">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 text-left"
        aria-expanded={listOpen}
        onClick={() => setListOpen(!listOpen)}
      >
        <span className="text-[15px] font-semibold text-ink">Google Drive</span>
        <span className="text-[12px] text-muted">{listOpen ? 'Close' : 'Open'}</span>
      </button>

      {!listOpen ? null : offices.length === 0 ? (
        <p className="mt-3 text-[13px] leading-5 text-muted">
          No sub accounts yet. Add one under Sub accounts and its own Drive row appears here.
        </p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {offices.map((office) => (
            <li key={office.id}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 rounded-[8px] border border-line bg-white px-3 py-2 text-left"
                aria-expanded={openId === office.id}
                onClick={() => setOpenId(openId === office.id ? '' : office.id)}
              >
                <span className="text-[14px] font-semibold text-ink">{office.name}</span>
                <span className="text-[12px] text-muted">{openId === office.id ? 'Close' : 'Open'}</span>
              </button>
              {openId === office.id ? (
                <div className="mt-2">
                  <DrivePanel
                    orgId={user.orgId}
                    title={office.name}
                    officeId={office.id}
                    inside
                    canManage={canManage}
                    canSync={canManage}
                    canDisconnect={canDisconnect}
                    showSync={showSync}
                    showDrive
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}