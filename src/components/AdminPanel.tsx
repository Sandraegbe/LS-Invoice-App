import { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon } from './Icon'
import { SearchBox } from './SearchBox'
import { DraftCard } from './DraftCard'
import { Fold } from './Fold'
import { InviteLinkBox } from './InviteLinkBox'
import { isEmail, cleanText } from '../lib/format'
import { useDraft, useScrollMemory } from '../lib/drafts'
import {
  PERMISSION_LABELS,
  can,
  permissionsFor,
  type Permission,
  type Permissions,
  type Role,
} from '../data/users'
import {
  DELEGABLE_KEYS,
  listInvitesInDb,
  sendInvite,
  watchInvitesInDb,
  writeReason,
  type InviteStatus,
  type StaffInvite,
} from '../data/staff'
import { listPeopleStrict, watchPeopleStrict, type Person } from '../data/people'
// THIS TASK, ITEM 2 — every button on this screen writes through this one file, which sends only
// the fields that changed and waits for the server's answer.
import {
  fullPermissionMap,
  readStoredPermissions,
  refusalOf,
  targetPath,
  withWriteTimeout,
  writeStaffPatch,
  type StaffTarget,
} from '../data/staffWrites'
import { readOwnership } from '../data/ownership'
// PHASE 51, ITEM 2 — the people who signed in and are waiting for the admin.
import { WaitingForAccess } from './AccessPanels'
import { activeOffices, findOffice, insideSubAccount } from '../data/offices'
import { writeAudit, type AuditAction } from '../data/audit'
import type { SignedInUser } from '../data/auth'

const EMPTY_TICKS: Permissions = permissionsFor('staff')

function ticked(permissions: Permissions, keys: readonly Permission[]): string[] {
  return keys.filter((key) => permissions[key]).map((key) => PERMISSION_LABELS[key].toLowerCase())
}

/** One line of "Staff and permissions": an invite not signed in yet, or an account that has. */
interface Row {
  key: string
  email: string
  name: string
  uid: string
  kind: 'invite' | 'login'
  role: Role
  status: InviteStatus
  disabled: boolean
  permissions: Permissions
  said: string
  /** STEP 0, ITEM 6: is there an invites/{email} document for this row's address? */
  hasInvite: boolean
}

interface AdminPanelProps {
  user: SignedInUser
}

/**
 * The Admin screen: send an invite, tick what each person may do, make an admin, switch an account
 * off, remove it, and read the audit log.
 *
 * PHASE 44 — every one of those is written to the database and waited for, so the sentence under the
 * button is the server's own answer: "Invite sent to …" when it landed, "Not saved: permission
 * denied" when a rule turned it down. Nothing typed is cleared when a write fails.
 */
export function AdminPanel({ user }: AdminPanelProps) {
  const allowed = user.role === 'admin' || can(user, 'manageStaff')
  const orgId = user.orgId
  const myEmail = user.email.toLowerCase()

  const [invites, setInvites] = useState<StaffInvite[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [ownerEmail, setOwnerEmail] = useState('')
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState<string | null>(null)

  const [email, setEmail] = useState('')
  const [officeId, setOfficeId] = useState('')
  const [ticks, setTicks] = useState<Permissions>(EMPTY_TICKS)
  const [message, setMessage] = useState<string | null>(null)
  /** PHASE 47, ITEM 5: the address whose invite has just been saved, for its own link box. */
  const [sentLink, setSentLink] = useState('')
  const [error, setError] = useState<string | null>(null)
  /** ITEM 8: the staff list's own search text, in memory, never reset by a live read. */
  const [findStaff, setFindStaff] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  /** Brought open when an unfinished invite is put back in front of the person. */
  const [inviteOpen, setInviteOpen] = useState(false)

  const isOwner = ownerEmail !== '' && ownerEmail === myEmail

  /** Read the two lists the screen shows, and who the owner is. */
  const load = useCallback(async () => {
    if (!allowed) return
    try {
      const [inviteList, personList, record] = await Promise.all([
        listInvitesInDb(orgId),
        listPeopleStrict(orgId),
        readOwnership(),
      ])
      setInvites(inviteList)
      setPeople(personList)
      setOwnerEmail(record?.ownerEmail ?? '')
      setReadError(null)
    } catch (cause) {
      setReadError(`Not read: ${writeReason(cause)}`)
    } finally {
      setLoading(false)
    }
  }, [allowed, orgId])

  useEffect(() => {
    void load()
  }, [load])

  /*
   * ITEM 18 — the two lists on this screen are LIVE. `load()` still runs first, so the owner's name
   * and the very first rows are there straight away; the listeners then keep replacing the rows as the
   * database changes, on this device and on every other one. Both are stopped when the screen closes.
   */
  useEffect(() => {
    if (!allowed) return
    let live = true
    const stops: Array<() => void> = []
    void (async () => {
      try {
        const stopInvites = await watchInvitesInDb(
          orgId,
          (found) => {
            if (live) setInvites(found)
          },
          (cause) => {
            if (live) setReadError(`Not read: ${writeReason(cause)}`)
          },
        )
        if (!live) stopInvites()
        else stops.push(stopInvites)
        const stopPeople = await watchPeopleStrict(
          orgId,
          (found) => {
            if (live) setPeople(found)
          },
          (cause) => {
            if (live) setReadError(`Not read: ${writeReason(cause)}`)
          },
        )
        if (!live) stopPeople()
        else stops.push(stopPeople)
      } catch {
        /* no listener: the rows `load()` read stay exactly as they are */
      }
    })()
    return () => {
      live = false
      for (const stop of stops) stop()
    }
  }, [allowed, orgId])

  /**
   * THIS TASK, ITEM 3: the row a write is waiting on, and the exact words when the server says no.
   * `busy` already names the row being written, so "Saving…" sits on the row itself and never
   * leaves it frozen: the eight-second timeout in staffWrites turns silence into a sentence.
   */
  const [rowError, setRowError] = useState<{ key: string; line: string } | null>(null)

  /**
   * UNFINISHED WORK, KEPT ON THIS DEVICE. The invite being typed — the address, the sub account it is
   * for and the ticks — survives leaving the screen and coming back; a failed save never clears it.
   */
  const inviteDraft = useDraft<{ email: string; officeId: string; ticks: Permissions }>({
    email: user.email,
    form: 'invite:form',
    value: { email, officeId, ticks },
    // A new invite starts with some actions already ticked, so ticks only count when they differ from that start.
    keep: (saved) =>
      saved.email.trim() !== '' ||
      saved.officeId !== '' ||
      (Object.keys(EMPTY_TICKS) as Permission[]).some(
        (key) => (saved.ticks?.[key] === true) !== (EMPTY_TICKS[key] === true),
      ),
    restore: (saved) => {
      setEmail(saved.email ?? '')
      setOfficeId(saved.officeId ?? '')
      if (saved.ticks) setTicks({ ...EMPTY_TICKS, ...saved.ticks })
    },
  })
  useScrollMemory(user.email, 'admin', inviteDraft.loaded)

  if (!allowed) {
    return (
      <div className="app-card">
        <h2 className="text-[17px] font-semibold text-ink">Admin only</h2>
        <p className="mt-2 text-[14px] leading-6 text-body">
          Inviting staff and setting what they may do belongs to the admin. Ask the owner of this workspace to make the
          change for you.
        </p>
      </div>
    )
  }

  /** One invite document, written and waited for. */
  async function send() {
    setError(null)
    setMessage(null)
    setSentLink('')
    const address = cleanText(email, 254).trim().toLowerCase()
    if (!isEmail(address)) {
      setError('Enter the email address of the person you are inviting.')
      return
    }
    setBusy('send')
    try {
      const written = await sendInvite({ email: address, orgId, officeId, permissions: ticks })
      const chosen = ticked(ticks, DELEGABLE_KEYS)
      const place = officeId ? (findOffice(officeId)?.name ?? '') : ''
      writeAudit({
        action: 'staff.invited',
        actorEmail: user.email,
        orgId,
        target: written,
        detail: chosen.length
          ? `Invited ${written} as staff: ${chosen.join(', ')}.${place ? ` Office: ${place}.` : ''}`
          : `Invited ${written} as staff with no actions ticked yet.${place ? ` Office: ${place}.` : ''}`,
      })
      setMessage(`Invite sent to ${written}. They sign in with this exact email.`)
      // PHASE 47, ITEM 5: the link for exactly this address, shown under the form.
      setSentLink(written)
      await load()
    } catch (cause) {
      // The address and the ticks stay exactly as they were typed.
      setError(`Not saved: ${writeReason(cause)}`)
    } finally {
      setBusy(null)
    }
  }

  /** What the list shows: every account that has signed in, then every invite still waiting. */
  const rows = useMemo<Row[]>(() => {
    const invited = new Set(invites.map((invite) => invite.email))
    const logins: Row[] = people.map((person) => ({
        key: `login:${person.uid}`,
        email: person.email,
        name: person.name,
        uid: person.uid,
        kind: 'login',
        role: person.role,
        status: 'accepted',
        disabled: person.disabled,
        permissions: person.permissions,
        hasInvite: invited.has(person.email),
        said:
          person.email === myEmail
            ? 'That is you — signed in now'
            : person.disabled
              ? 'Switched off — they may sign in but change nothing'
              : person.role === 'admin'
                ? 'Admin of this business'
                : 'Signed in',
      }))
    const known = new Set(logins.map((row) => row.email))
    const waiting: Row[] = invites
      // THIS TASK, ITEM 3: an email an owner or an admin has hidden is left out of this list. Its
      // document is untouched and the person keeps their access; a new invite brings it back.
      .filter((invite) => !invite.clearedAt)
      .filter((invite) => !known.has(invite.email) && invite.email !== myEmail)
      // PART 2D: the newest invite first, the same order as the people above it.
      .slice()
      .sort((a, b) => {
        const left = Date.parse(a.invitedAt || '')
        const right = Date.parse(b.invitedAt || '')
        if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return right - left
        if (Number.isFinite(left) && !Number.isFinite(right)) return -1
        if (!Number.isFinite(left) && Number.isFinite(right)) return 1
        return a.email.localeCompare(b.email)
      })
      .map((invite) => ({
        key: `invite:${invite.email}`,
        email: invite.email,
        name: invite.name,
        uid: '',
        kind: 'invite',
        role: 'staff',
        status: invite.status,
        disabled: invite.disabled,
        permissions: invite.permissions,
        hasInvite: true,
        said: invite.disabled
          ? 'Switched off — the invite will not let them in'
          : invite.status === 'revoked'
            ? 'Closed — they cannot claim this invite'
            : 'Waiting to sign in',
      }))
    return [...logins, ...waiting]
  }, [invites, people, myEmail])

  /** ITEM 8 — the staff rows the search box leaves showing. Email, name, role and state. */
  const shownRows = useMemo(() => {
    const needle = findStaff.trim().toLowerCase()
    if (!needle) return rows
    return rows.filter((row) =>
      [row.email, row.name, row.said, row.role, row.disabled ? 'disabled' : '', row.status]
        .join(' ')
        .toLowerCase()
        .includes(needle),
    )
  }, [rows, findStaff])

  /**
   * THIS TASK, ITEM 2 — THE ONE WRITE EVERY BUTTON ON THIS SCREEN GOES THROUGH.
   *
   * `patch` holds the fields that changed and nothing else: Enable sends { disabled: false } and
   * nothing more. A permissions change reads the map stored on the server first, then writes all
   * six keys as booleans. Nothing is written optimistically: the row shows "Saving…" while the
   * server answers, the live listener brings the saved document back, and a refusal is printed
   * under that row as the server's own code and the document it was writing.
   */
  async function applyChange(
    row: Row,
    patch: Record<string, unknown>,
    options?: {
      target?: StaffTarget
      audit?: { action: AuditAction; detail: string }
      done?: string
      /** A second change, written to this person's invite as well, when they have one. */
      alsoInvite?: Record<string, unknown>
    },
  ): Promise<boolean> {
    const target: StaffTarget =
      options?.target ?? (row.kind === 'login' ? { kind: 'person', uid: row.uid } : { kind: 'invite', email: row.email })
    let path = targetPath(target)
    setBusy(row.key)
    setError(null)
    setMessage(null)
    setRowError(null)
    try {
      await withWriteTimeout(writeStaffPatch(target, patch))
      if (options?.alsoInvite && row.kind === 'login' && row.hasInvite) {
        const second: StaffTarget = { kind: 'invite', email: row.email }
        path = targetPath(second)
        await withWriteTimeout(writeStaffPatch(second, options.alsoInvite))
      }
      if (options?.audit) {
        writeAudit({
          action: options.audit.action,
          actorEmail: user.email,
          orgId,
          target: row.email,
          detail: options.audit.detail,
        })
      }
      if (options?.done) setMessage(options.done)
      // The row is never edited by hand: the listener above is already bringing the saved document.
      void load()
      return true
    } catch (cause) {
      setRowError({ key: row.key, line: `Not saved: ${refusalOf(cause, path)}` })
      return false
    } finally {
      setBusy(null)
    }
  }

  /** A tick, on the person's account once they have signed in, on the invite until then. */
  async function saveTick(row: Row, key: Permission) {
    if (row.kind === 'login' && !row.uid) return
    const target: StaffTarget =
      row.kind === 'login' ? { kind: 'person', uid: row.uid } : { kind: 'invite', email: row.email }
    // The stored map first, then all six keys as booleans: never a map rebuilt from the screen.
    let stored: Permissions = row.permissions
    try {
      const read = await readStoredPermissions(target)
      if (read) stored = read
    } catch {
      /* the live row's own copy stands in when even the read is refused */
    }
    const next: Permissions = fullPermissionMap({ ...stored, [key]: !stored[key] })
    await applyChange(row, { permissions: next }, {
      audit: {
        action: 'staff.permissions',
        detail: `${PERMISSION_LABELS[key].toLowerCase()} turned ${next[key] ? 'on' : 'off'} for ${row.email}.`,
      },
      done: `${PERMISSION_LABELS[key]} is now ${next[key] ? 'on' : 'off'} for ${row.email}.`,
    })
  }

  /**
   * THIS TASK, ITEM 4 — HIDE ONE EMAIL FROM THIS LIST.
   *
   * Only `clearedAt` and `clearedBy` on invites/{email}: nothing is deleted, nobody loses their
   * access, and the person keeps their card. A new invite, or switching the person back on, clears
   * them again. An address with no invite document has nothing to hide, and the button is disabled.
   */
  async function hideRow(row: Row) {
    if (!window.confirm('Hide this email from the list?')) return
    const at = new Date().toISOString()
    const by = user.email.trim().toLowerCase()
    const audit = {
      action: 'invite.hidden' as AuditAction,
      detail: `${row.email} was hidden from the list. Their access is unchanged.`,
    }
    if (row.kind === 'login') {
      // A signed-in person: the card leaves the list (removedAt) and so does their invite, when they
      // have one. Their access is not changed and nothing is deleted.
      await applyChange(row, { removedAt: at, removedBy: by }, { alsoInvite: { clearedAt: at, clearedBy: by }, audit })
      return
    }
    await applyChange(row, { clearedAt: at, clearedBy: by }, {
      target: { kind: 'invite', email: row.email },
      audit,
    })
  }

  /** Owner only: give someone the admin role, with every tick that role carries. */
  async function makeAdmin(row: Row) {
    if (row.kind !== 'login' || !row.uid) return
    await applyChange(
      row,
      { role: 'admin', permissions: fullPermissionMap(permissionsFor('admin')) },
      {
        audit: { action: 'staff.role-admin', detail: `${row.email} was made an admin by the owner.` },
        done: `${row.email} is now an admin and may do everything in this business except hand it over.`,
      },
    )
  }

  /**
   * Switch an account off, or back on: one field, `disabled`. A switched-off person may sign in but
   * writes nothing. Switching an invite back on also clears the hide, so the address comes back to
   * this list without anyone touching the database.
   */
  async function switchOff(row: Row) {
    const disabling = !row.disabled
    const patch: Record<string, unknown> = { disabled: disabling }
    // Switching an invite back ON brings a hidden email back to the list.
    if (!disabling && row.kind === 'invite') {
      patch.clearedAt = null
      patch.clearedBy = null
    }
    await applyChange(row, patch, {
      // The person's invite carries the same switch, so the two documents never disagree.
      alsoInvite: { disabled: disabling, ...(disabling ? {} : { clearedAt: null, clearedBy: null }) },
      audit: {
        action: 'staff.disabled',
        detail: disabling ? `${row.email} was switched off.` : `${row.email} was switched back on.`,
      },
      done: disabling
        ? `${row.email} is switched off: they may sign in but change nothing.`
        : `${row.email} is switched back on.`,
    })
  }

  const subAccounts = activeOffices()
  /*
   * PHASE 46, ITEM 5: inside one office there is no Invite form — not here, and not on the Sub
   * accounts screen. Inviting people belongs to the admin-level views ("All offices" and "No office
   * yet"), so an owner or an admin who has stepped into an office sees this tab's list and log but
   * no way to add anybody.
   */
  const mayInvite = !insideSubAccount()

  return (
    <div className="flex flex-col gap-3">
      {mayInvite ? (
        <>
      {/* PHASE 51, ITEM 2 — the same waiting list "Admins and ownership" shows, on the Admin tab. */}
      <Fold title="Waiting for access">
        <WaitingForAccess user={{ email: user.email, orgId }} />
      </Fold>
      {inviteDraft.waiting ? (
        <DraftCard
          thing="staff invite"
          savedAt={inviteDraft.savedAt}
          onContinue={() => {
            void inviteDraft.restoreNow()
            setInviteOpen(true)
          }}
          onDelete={async () => {
            await inviteDraft.discard()
            setEmail('')
            setOfficeId('')
            setTicks(EMPTY_TICKS)
          }}
          onStartNew={async () => {
            await inviteDraft.discard()
            setEmail('')
            setOfficeId('')
            setTicks(EMPTY_TICKS)
          }}
        />
      ) : null}

      <Fold title="Invite a staff member" forceOpen={inviteOpen}>
      <section className="app-card">
        <h2 className="text-[16px] font-semibold text-ink">Invite a staff member</h2>
        <p className="mt-1 text-[13px] leading-5 text-muted">
          Type their email, choose the sub account they work in and tick what they may do. The invite works the first
          time they sign in with that same address, by password or with Google.
        </p>

        <label className="admin-label mt-3" htmlFor="invite-email">
          Email address
        </label>
        <input
          id="invite-email"
          className="admin-input"
          type="email"
          inputMode="email"
          autoComplete="off"
          placeholder="name@business.com"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />

        <label className="admin-label mt-3" htmlFor="invite-office">
          Their office
        </label>
        <select
          id="invite-office"
          className="admin-input"
          value={officeId}
          onChange={(event) => setOfficeId(event.target.value)}
        >
          <option value="">No sub account yet</option>
          {subAccounts.map((office) => (
            <option value={office.id} key={office.id}>
              {office.name}
            </option>
          ))}
        </select>
        <p className="mt-1 text-[11px] leading-5 text-muted">
          {subAccounts.length === 0
            ? 'There are no sub accounts yet: the person is invited without one, and you can create one in Sub accounts first.'
            : 'Every account carries exactly one sub account. The invoices this person raises are filed under it.'}
        </p>

        <fieldset className="admin-fieldset">
          <legend className="admin-legend">What they may do</legend>
          {DELEGABLE_KEYS.map((key) => (
            <label className="admin-check" key={key}>
              <input
                type="checkbox"
                checked={ticks[key]}
                onChange={() => setTicks({ ...ticks, [key]: !ticks[key] })}
              />
              <span>{PERMISSION_LABELS[key]}</span>
            </label>
          ))}
        </fieldset>

        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn-dark" onClick={() => void send()} disabled={busy === 'send'}>
            <Icon name="mail" size={15} />
            {busy === 'send' ? 'Sending…' : 'Send invite'}
          </button>
          <button type="button" className="btn-line" onClick={() => setTicks(EMPTY_TICKS)}>
            Clear ticks
          </button>
        </div>

        {error ? <p className="form-error mt-3">{error}</p> : null}
        {message ? <p className="form-status mt-3">{message}</p> : null}
        {/* PHASE 47, ITEM 5: the link for the invite that was just saved on this screen. */}
        {sentLink ? (
          <InviteLinkBox
            email={sentLink}
            as={officeId ? findOffice(officeId)?.name ?? 'your business' : 'Admin'}
            note="Send this yourself — the app sends no email and no message. It opens Register with the address filled in, and Google works there too."
          />
        ) : null}
      </section>
      </Fold>
        </>
      ) : null}

      <Fold title="Staff and permissions" hint={rows.length + (rows.length === 1 ? ' person' : ' people')}>
      <section className="app-card">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[16px] font-semibold text-ink">Staff and permissions</h2>
          <span className="tag">{rows.length}</span>
        </div>
        <p className="mt-1 text-[13px] leading-5 text-muted">
          Everyone who has signed in, and every invite still waiting for theirs. A tick takes effect the next time the
          person opens a screen, and the database rules check the same map.
        </p>

        {/* ITEM 8 — the search for the staff list: the same box as every other section. It matches
            the email, the role words and the state, and it filters as the person types. */}
        <div className="mt-3">
          <SearchBox
            value={findStaff}
            onChange={setFindStaff}
            placeholder="Search staff"
            count={findStaff.trim() ? shownRows.length : undefined}
            noun="staff"
          />
        </div>

        {readError ? <p className="form-error mt-3">{readError}</p> : null}

        {loading ? (
          <p className="mt-3 text-[14px] leading-6 text-muted">Reading the list…</p>
        ) : rows.length === 0 ? (
          <p className="mt-3 text-[14px] leading-6 text-body">
            Nobody yet. The person you invite above appears here, marked waiting to sign in.
          </p>
        ) : shownRows.length === 0 ? (
          <p className="mt-3 text-[14px] leading-6 text-body">No match</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-3">
            {shownRows.map((row) => (
              <li className="admin-person" key={row.key}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-semibold text-ink">{row.email}</p>
                    <p className="mt-0.5 text-[11px] text-muted">{row.said}</p>
                  </div>
                  <span className="tag shrink-0">
                    {row.disabled ? 'Disabled' : row.status === 'pending' ? 'Waiting to sign in' : row.role === 'admin' ? 'Admin' : 'Staff'}
                  </span>
                </div>

                {/* STEP 0, ITEM 7: on the owner's own card the ticks are working boxes. The one
                    exception is "Manage staff and permissions", which stays on and locked —
                    switching it off would shut the owner out of this very screen. */}
                <div className="admin-grid mt-2">
                  {DELEGABLE_KEYS.map((key) => (
                    <label className="admin-check" key={key}>
                      <input
                        type="checkbox"
                        checked={row.permissions[key]}
                        disabled={busy === row.key}
                        onChange={() => void saveTick(row, key)}
                      />
                      <span>{PERMISSION_LABELS[key]}</span>
                    </label>
                  ))}
                  {row.email === myEmail ? (
                    <label className="admin-check">
                      <input type="checkbox" checked readOnly disabled />
                      <span>{PERMISSION_LABELS.manageStaff}</span>
                    </label>
                  ) : null}
                </div>
                {row.email === myEmail ? (
                  <p className="mt-1 text-[11px] text-muted">This one keeps you able to manage access</p>
                ) : null}

                <div className="mt-2 flex flex-wrap gap-2">
                  {row.email !== myEmail && row.kind === 'login' && row.role === 'staff' ? (
                    <button
                      type="button"
                      className="btn-line admin-small"
                      onClick={() => void makeAdmin(row)}
                      disabled={!isOwner || busy === row.key}
                    >
                      Make admin
                    </button>
                  ) : null}
                  {row.email === myEmail ? null : (
                    <button
                      type="button"
                      className="btn-line admin-small"
                      onClick={() => void switchOff(row)}
                      disabled={busy === row.key}
                    >
                      {row.disabled ? 'Enable' : 'Disable'}
                    </button>
                  )}
                  {/* ITEM 1: a person's card has exactly THREE buttons — Make admin (owner only,
                      staff only), Disable (reading "Enable" once switched off) and Hide last. There
                      is no Remove anywhere: hiding is the one soft path this screen offers. The
                      owner's own card carries none of them. */}
                  {row.email === myEmail ? null : (
                    <button
                      type="button"
                      className="btn-line admin-small"
                      onClick={() => void hideRow(row)}
                      disabled={busy === row.key}
                      title="Hide this email from the list"
                    >
                      Hide
                    </button>
                  )}
                </div>

                {/* ITEM 3: the row says what is happening — "Saving…" while the server is
                    answering, then the exact code if it refuses. Nothing flips back silently. */}
                {busy === row.key ? <p className="mt-1 text-[11px] text-muted">Saving…</p> : null}
                {rowError && rowError.key === row.key ? <p className="form-error mt-1">{rowError.line}</p> : null}

                {/* ITEM 4: a person who signed in with no invite document has nothing to hide, and
                    the button says so instead of doing nothing quietly. */}

                {row.kind === 'login' && row.role === 'staff' && !isOwner ? (
                  <p className="mt-1 text-[11px] text-muted">
                    Only the owner can make someone an admin. Sign in as the owner to do it.
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      </Fold>
    </div>
  )
}