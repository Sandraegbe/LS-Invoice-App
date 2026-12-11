import { useRef, useState } from 'react'
import { Icon } from './Icon'
import { DraftCard } from './DraftCard'
import { DrivePanel } from './DrivePanel'
import { OfficeDriveList } from './OfficeDriveList'
import { OwnerProfileCard } from './OwnerProfileCard'
import { Fold } from './Fold'
import { DeliveryLists } from './DeliveryLists'
import { SealCard } from './SealCard'
import { CsvTools } from './CsvTools'
import { formatNaira } from '../lib/format'
import { can } from '../data/users'
import { useDraft, useScrollMemory } from '../lib/drafts'
import { rebuildClients } from '../data/clients'
import { readSettings, writeSettings, type BusinessSettings } from '../data/settings'
import { shrinkPicture, MAX_SIDE } from '../lib/image'
import { PHONE_MESSAGE, phoneProblem } from '../lib/format'
import { currentOfficeId, insideSubAccount, sectionVisible } from '../data/offices'
import type { SignedInUser } from '../data/auth'

interface SettingsPanelProps {
  user: SignedInUser
  onServices: () => void
  onOffices: () => void
  /** Settings → Admins and Ownership, for the owner alone (item 3 of phase 5B). */
  onOwnership: () => void
}

function toKobo(value: string): number {
  const number = Number(value.replace(/[^\d.]/g, ''))
  return Number.isFinite(number) ? Math.round(number * 100) : 0
}

/**
 * Settings: the business's own letterhead, and the way into Services.
 *
 * Everything typed here is copied onto each invoice at the moment it is saved, so
 * changing the bank account today never rewrites an invoice already handed to a
 * client.
 */
/** Two profiles are the same when every filled-in field matches, whatever order or blanks they come in. */
function sameProfile(left: BusinessSettings, right: BusinessSettings): boolean {
  const plain = (value: BusinessSettings) =>
    Object.entries(value as unknown as Record<string, unknown>)
      .filter(([key, item]) => key !== 'updatedAt' && item !== undefined && item !== null && String(item).trim() !== '')
      .map(([key, item]) => `${key}=${String(item).trim()}`)
      .sort()
      .join('|')
  return plain(left) === plain(right)
}

export function SettingsPanel({ user, onServices, onOffices, onOwnership }: SettingsPanelProps) {
  const [form, setForm] = useState<BusinessSettings>(() => readSettings())
  const [notice, setNotice] = useState<string | null>(null)
  const [pictureNote, setPictureNote] = useState<string | null>(null)
  const [pictureError, setPictureError] = useState<string | null>(null)
  const [rebuilding, setRebuilding] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [rebuildNote, setRebuildNote] = useState('')
  const filePicker = useRef<HTMLInputElement | null>(null)
  const mayEdit = can(user, 'manageServices')

  /**
   * UNFINISHED WORK, KEPT ON THIS DEVICE (this task). The organization profile being typed is kept
   * as it is typed and handed back after a refresh, a closed window or a trip to another section,
   * until Save profile puts it in. A profile that matches what is already saved leaves no draft.
   */
  const profileDraft = useDraft<BusinessSettings>({
    email: user.email,
    form: 'profile:form',
    value: form,
    keep: (saved) => sameProfile(saved, readSettings()) === false,
    restore: (saved) => setForm({ ...readSettings(), ...saved }),
  })
  useScrollMemory(user.email, 'settings', profileDraft.loaded)

  /** Put back any client record that is missing. It only adds: nothing is overwritten. */
  async function rebuildClientsNow() {
    setRebuilding(true)
    setRebuildNote('')
    try {
      const result = await rebuildClients({ email: user.email, orgId: user.orgId })
      setRebuildNote(
        result.added === 0
          ? `Nothing was missing: every client the invoices and the Drive name is already on the list. ${result.note}`.trim()
          : `${result.added} client${result.added === 1 ? '' : 's'} added — ${result.fromInvoices} from the saved invoices and ${result.fromDrive} from the Drive. ${result.note}`.trim(),
      )
    } catch (cause) {
      setRebuildNote(cause instanceof Error ? cause.message : 'The rebuild could not finish.')
    } finally {
      setRebuilding(false)
    }
  }

  function set<K extends keyof BusinessSettings>(key: K, value: BusinessSettings[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  /** The chosen file is shrunk in the browser; nothing is uploaded to a storage bucket. */
  async function chooseLogo(file: File | undefined) {
    if (!file) return
    const result = await shrinkPicture(file)
    if (result.error) {
      setPictureError(result.error)
      setPictureNote(null)
      return
    }
    setPictureError(null)
    setPictureNote(`Kept at ${result.width}×${result.height}px. Press Save profile to use it.`)
    set('logoDataUrl', result.dataUrl)
  }

  function save() {
    if (phoneProblem(form.phone)) {
      setNotice(PHONE_MESSAGE)
      return
    }
    const saved = writeSettings(form)
    setForm(saved)
    setNotice('Saved. Every invoice raised from now on carries these details.')
  }

  /*
   * PHASE 45, ITEM 2 — INSIDE ONE OFFICE, SETTINGS IS TWO THINGS.
   *
   * Inside a selected office (PH or Lagos) the screen carries "Services and rates" and the one
   * Google Drive card, for the owner, an admin and a sub user alike, and nothing else: no
   * Organization profile, no Sub accounts, no Admins and ownership, no Clients, Invoice numbers,
   * Firebase or Install. Every one of those keeps its own answer outside, in "All offices".
   */
  const inside = insideSubAccount()
  /** The office the screen is inside, or '' in "All offices". The Drive card counts its records. */
  const viewedOffice = inside ? currentOfficeId() : ''
  const canSeeServices = sectionVisible('services')
  const canSeeSync = sectionVisible('sync')
  const canSeeDrive = sectionVisible('drive')
  /*
   * The rest are real switches outside an office, and they start off for one: Organization profile,
   * Sub accounts, Rebuild clients, Invoice numbers and Firebase. Outside an office
   * every one of them reads as on, so the owner's own Settings screen is exactly what it was.
   */
  const canSeeOrganization = sectionVisible('organization')
  const canSeeSubaccounts = sectionVisible('subaccounts')
  /* Admins and ownership is the owner's own page and is never shown inside an office. */
  const canSeeOwnership = !inside && user.role === 'admin'
  const canSeeRebuild = sectionVisible('rebuild')

  return (
    <div className="flex flex-col gap-3">
      {!inside && canSeeOrganization ? (
        <>
      {profileDraft.waiting ? (
        <DraftCard
          thing="organization profile"
          savedAt={profileDraft.savedAt}
          onContinue={() => {
            void profileDraft.restoreNow()
            setProfileOpen(true)
          }}
          onDelete={async () => {
            await profileDraft.discard()
            setForm(readSettings())
          }}
          onStartNew={async () => {
            await profileDraft.discard()
            setForm(readSettings())
          }}
        />
      ) : null}

      <div className="app-card">
        <button
          type="button"
          className="flex w-full items-center justify-between gap-2 text-left"
          aria-expanded={profileOpen}
          onClick={() => setProfileOpen(!profileOpen)}
        >
          <span className="min-w-0">
            <span className="block text-[15px] font-semibold text-ink">Organization profile</span>
            <span className="block truncate text-[12px] text-muted">
              {form.businessName}
              {form.phone ? ` · ${form.phone}` : ''}
            </span>
          </span>
          <span className="shrink-0 text-[12px] text-muted">{profileOpen ? 'Close' : 'Open'}</span>
        </button>
        {profileOpen ? (
        <>

        <div className="mt-3 flex items-start gap-3">
          <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-line bg-paper">
            {form.logoDataUrl ? (
              <img src={form.logoDataUrl} alt="The organization's logo" className="h-full w-full object-contain p-1" />
            ) : (
              <span className="px-1 text-center text-[10px] leading-3 text-muted">No logo yet</span>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <span className="admin-label">Logo</span>
            <p className="mt-1 text-[11px] leading-4 text-muted">
              A PNG, JPG or WebP picture. It is shrunk to {MAX_SIDE}px on its longer edge and saved with the letterhead,
              so it needs no file hosting.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-line disabled:opacity-50"
                disabled={!mayEdit}
                onClick={() => filePicker.current?.click()}
              >
                <Icon name="picture" size={15} />
                {form.logoDataUrl ? 'Change picture' : 'Choose picture'}
              </button>
              {form.logoDataUrl && mayEdit ? (
                <button
                  type="button"
                  className="btn-line"
                  onClick={() => {
                    set('logoDataUrl', '')
                    setPictureNote(null)
                  }}
                >
                  Remove
                </button>
              ) : null}
            </div>
            <input
              ref={filePicker}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(event) => {
                void chooseLogo(event.target.files?.[0])
                event.target.value = ''
              }}
            />
            {pictureError ? <p className="mt-2 text-[11px] leading-4 text-gold-deep">{pictureError}</p> : null}
            {pictureNote ? <p className="mt-2 text-[11px] leading-4 text-muted">{pictureNote}</p> : null}
          </div>
        </div>

        <div className="admin-grid mt-3">
          <label className="block">
            <span className="admin-label">Business name</span>
            <input
              className="admin-input"
              value={form.businessName}
              disabled={!mayEdit}
              onChange={(event) => set('businessName', event.target.value)}
            />
          </label>
          <label className="block">
            <span className="admin-label">Phone</span>
            <input
              className="admin-input"
              inputMode="tel"
              value={form.phone}
              disabled={!mayEdit}
              onChange={(event) => set('phone', event.target.value)}
            />
            <span className="mt-1 block text-[12px] leading-4 text-muted">
              Include the country code so WhatsApp can reach the client.
            </span>
          </label>
          <label className="block">
            <span className="admin-label">Address</span>
            <input
              className="admin-input"
              value={form.address}
              disabled={!mayEdit}
              onChange={(event) => set('address', event.target.value)}
              placeholder="12 Adeola Odeku Street"
            />
          </label>
          <label className="block">
            <span className="admin-label">Location</span>
            <input
              className="admin-input"
              value={form.location}
              disabled={!mayEdit}
              onChange={(event) => set('location', event.target.value)}
              placeholder="Victoria Island, Lagos"
            />
          </label>
          <label className="block">
            <span className="admin-label">Email</span>
            <input
              className="admin-input"
              inputMode="email"
              value={form.email}
              disabled={!mayEdit}
              onChange={(event) => set('email', event.target.value)}
            />
          </label>
          <label className="block">
            <span className="admin-label">Bank</span>
            <input
              className="admin-input"
              value={form.bankName}
              disabled={!mayEdit}
              onChange={(event) => set('bankName', event.target.value)}
              placeholder="GTBank"
            />
          </label>
          <label className="block">
            <span className="admin-label">Account name</span>
            <input
              className="admin-input"
              value={form.bankAccountName}
              disabled={!mayEdit}
              onChange={(event) => set('bankAccountName', event.target.value)}
            />
          </label>
          <label className="block">
            <span className="admin-label">Account number</span>
            <input
              className="admin-input"
              inputMode="numeric"
              value={form.bankAccountNumber}
              disabled={!mayEdit}
              onChange={(event) => set('bankAccountNumber', event.target.value.replace(/[^\d]/g, '').slice(0, 10))}
              placeholder="0123456789"
            />
          </label>
          <label className="block">
            <span className="admin-label">Number prefix</span>
            <input
              className="admin-input"
              value={form.invoicePrefix}
              disabled={!mayEdit}
              onChange={(event) => set('invoicePrefix', event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
              placeholder="LSI"
            />
          </label>
        </div>

        <label className="mt-2 block">
          <span className="admin-label">About the organization</span>
          <textarea
            className="admin-input h-24 py-2"
            value={form.aboutText}
            disabled={!mayEdit}
            onChange={(event) => set('aboutText', event.target.value)}
            placeholder="What the business does, in a sentence or two. This is printed under the letterhead on the invoice."
          />
          <span className="mt-1 block text-[11px] text-muted">
            {form.aboutText.length} of 600 characters. Anyone in the business reads it; only an admin changes it.
          </span>
        </label>

        <label className="mt-2 block">
          <span className="admin-label">Please note</span>
          <textarea
            className="admin-input h-24 py-2"
            value={form.pleaseNote}
            disabled={!mayEdit}
            onChange={(event) => set('pleaseNote', event.target.value)}
          />
        </label>

        <div className="admin-grid mt-2">
          <label className="block">
            <span className="admin-label">Grace days</span>
            <input
              className="admin-input"
              inputMode="numeric"
              value={String(form.demurrageGraceDays)}
              disabled={!mayEdit}
              onChange={(event) => set('demurrageGraceDays', Number(event.target.value.replace(/[^\d]/g, '')) || 0)}
            />
          </label>
          <label className="block">
            <span className="admin-label">Demurrage per day (₦)</span>
            <input
              className="admin-input"
              inputMode="decimal"
              value={(form.demurrageFeeKobo / 100).toFixed(2)}
              disabled={!mayEdit}
              onChange={(event) => set('demurrageFeeKobo', toKobo(event.target.value))}
            />
            <span className="mt-1 block text-[11px] text-muted">{formatNaira(form.demurrageFeeKobo)} a day</span>
          </label>
        </div>

        {user.role === 'admin' ? <OwnerProfileCard user={user} /> : null}

        {mayEdit ? (
          <button type="button" className="btn-dark mt-3 w-full justify-center" onClick={save}>
            <Icon name="check" size={16} />
            Save profile
          </button>
        ) : (
          <p className="mt-3 text-[12px] text-muted">
            Only an admin, or someone holding "Manage services", changes the letterhead.
          </p>
        )}
        </>
        ) : null}
        {notice ? <p className="mt-2 text-[12px] text-gold-deep">{notice}</p> : null}
      </div>
        </>
      ) : null}

      {canSeeServices ? (
      <button type="button" className="app-card flex items-center justify-between text-left" onClick={onServices}>
        <span>
          <span className="block text-[15px] font-semibold text-ink">Services and rates</span>
          <span className="block text-[12px] text-muted">What the business sells, and what each one costs</span>
        </span>
        <Icon name="next" size={16} className="text-muted" />
      </button>
      ) : null}

      {/* Item 1 of phase 5D: the business's offices. Admins only; everyone's own office sits in there.
          Phase 19: each one is now a separate sub account with its own records and numbering.
          Phase 45: "All offices" alone — inside one office this list is not offered at all. */}
      {!inside && canSeeSubaccounts ? (
      <button type="button" className="app-card flex items-center justify-between text-left" onClick={onOffices}>
        <span>
          <span className="block text-[15px] font-semibold text-ink">Sub accounts</span>
          <span className="block text-[12px] text-muted">
            The sub accounts, and which one each record and invoice belongs to
          </span>
        </span>
        <Icon name="next" size={16} className="text-muted" />
      </button>
      ) : null}

      {/* Item 3: the Owner's own page, where a staff member becomes an admin and the workspace can
          be handed to someone else. Every change is written into the audit log.
          Phase 45, item 4: never inside an office — "All offices" alone. */}
      {canSeeOwnership ? (
        <button type="button" className="app-card flex items-center justify-between text-left" onClick={onOwnership}>
          <span>
            <span className="block text-[15px] font-semibold text-ink">Admins and ownership</span>
            <span className="block text-[12px] text-muted">Make an admin, remove one, or hand the workspace over</span>
          </span>
          <Icon name="next" size={16} className="text-muted" />
        </button>
      ) : null}

      {/* Phase 6, item 1: the honest state of every file the app still owes the Drive. Admin only;
          staff read the status. Phase 45: one card — the chip, Connect and Disconnect, and the sync
          summary for whatever this screen is looking at. PHASE 54: inside one office that card is
          the one shared Google account — its email, this office's folders, Connect and Sync now,
          and Disconnect for an owner or an admin only — and it is drawn only for a person whose
          Google Drive section is on, so a sub user with it switched off never sees it. In "All
          offices" it is the whole business, exactly as before. */}
      {(inside ? canSeeDrive : canSeeSync || canSeeDrive) ? (
        inside ? (
          <Fold title="Google Drive" keepMounted>
            <DrivePanel
              orgId={user.orgId}
              canManage={user.role === 'admin'}
              canSync={canSeeDrive}
              canDisconnect={user.role === 'admin'}
              showSync={canSeeSync}
              showDrive={canSeeDrive}
              officeId={viewedOffice}
              inside
            />
          </Fold>
        ) : (
          /* ITEM 10 — in "All offices" there is no single shared card any more: there is one row for
             each sub account, each with its own status, address and buttons. ITEM 11 — the admin's own
             panel is not connected to any Drive, so nothing here can reach one on its own behalf. */
          <OfficeDriveList
            user={user}
            canManage={user.role === 'admin'}
            canDisconnect={user.role === 'admin'}
            showSync={canSeeSync}
          />
        )
      ) : null}

      <Fold title="Treatment Items List">
        <DeliveryLists orgId={user.orgId} />
      </Fold>

      <Fold title="Round stamp">
        <SealCard />
      </Fold>

      {user.role === 'admin' ? (
        <Fold title="Import and export">
          <CsvTools user={user} />
        </Fold>
      ) : null}

      {/* Clients are kept in the clients collection, whatever happens to the Drive. This puts
          back any record that is missing — from the saved invoices first, then from the Drive's
          Clients folder — and only adds: an existing client is never overwritten or deleted. */}
      {/* Rebuild clients is a switch like the rest: it starts off for a sub account and an owner or
          an admin may turn it on for one. */}
      {!inside && canSeeRebuild ? (
        <section className="app-card">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold text-ink">Clients</span>
              <span className="block text-[12px] text-muted">Puts back any missing client. It only adds.</span>
            </span>
            <button type="button" className="btn-line admin-small shrink-0" disabled={rebuilding} onClick={rebuildClientsNow}>
              {rebuilding ? 'Rebuilding…' : 'Rebuild clients'}
            </button>
          </div>
          {rebuildNote ? <p className="mt-2 text-[12px] leading-4 text-ink">{rebuildNote}</p> : null}
        </section>
      ) : null}

    </div>
  )
}