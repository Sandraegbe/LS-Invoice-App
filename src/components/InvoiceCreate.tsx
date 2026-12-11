import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from './Icon'
import { InvoiceCard } from './InvoiceCard'
import { Attachments, emptyMedia, type MediaState, type PickedMedia } from './Attachments'
import { PhotosBox } from './PhotosBox'
import {
  PaymentCard,
  emptyPaymentEntry,
  nairaToKobo,
  paymentMismatch,
  paymentProblem,
  EXTRA_FEE,
  extraKoboOf,
  extraProblem,
  type PaymentEntry,
} from './PaymentCard'
import { formatDateDDMMYYYY, formatNaira, PHONE_MESSAGE, phoneProblem } from '../lib/format'
import { readDraftSync, useDraft, useScrollMemory } from '../lib/drafts'
import { activeServices, categoryIsExpress, knownCategories, listCategories } from '../data/services'
import { findClientByPhone, GENDERS, HEARD_ABOUT, loadClients, saveClient, type Client } from '../data/clients'
import { readSettings } from '../data/settings'
import { activeOffices, currentOfficeId, findOffice, officeOf, selectedOffice, subscribeOfficeSwitch, UNASSIGNED, writingOffice } from '../data/offices'
import { readDrive } from '../data/drive'
import { PAYMENT_STATUSES, queueInvoiceCreated, queueInvoiceMedia, queuePickupDateChanged, type AttachmentPlan } from '../data/records'
import { recordPaymentOnInvoice } from '../data/handoff'
import { writeAudit } from '../data/audit'
import {
  changePickupDate,
  clientOutstanding,
  createInvoice,
  emptyLine,
  expressDaysOf,
  expressKoboOf,
  findInvoice, lineAmount,
  mayCreateInvoices,
  maySignForOwner,
  mayManagePayments,
  saveOwnerSignature,
  setPaidStamp,
  totalsFor,
  updateInvoice,
  type Invoice,
  type InvoiceDraft,
  type InvoiceLine,
  type InvoiceSpeed,
} from '../data/invoices'
import type { SignedInUser } from '../data/auth'
import { OwnerSignatureCard, type OwnerSignatureHandle } from './OwnerSignatureCard'

/** One expandable card: a tappable header with a short summary, and the body when it is open. */
/** The note for an invoice that is paid in full: thanks only. */
const PAID_NOTE = 'Thank you for patronising us, we appreciate you.'
/** The note while something is still owed: the thanks, then the demurrage reminder. */
const OWING_NOTE =
  'Thank you for patronising us, we appreciate you. Please note that items kept in the office for three days without payment now attract a demurrage fee. Kindly collect your items before demurrage starts.'
/** The wording the app shipped with; a note the owner wrote themselves is always kept as written. */
const OLD_BUILT_IN_NOTE =
  'Items left more than the grace period attract demurrage. Please quote the invoice number on every transfer.'
/** The owner's own note from Settings, or '' when there is none (or only the old built-in wording). */
function ownersNote(fromSettings: string | undefined): string {
  const text = (fromSettings ?? '').trim()
  return text === OLD_BUILT_IN_NOTE ? '' : text
}

/** A one-line message handed from a quick save to the blank form that opens straight after it. */
let pendingReminder = ''

function Panel({
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  title: string
  summary?: string
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <section className="app-card">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-3 text-left"
        onClick={onToggle}
        aria-expanded={open}
      >
        <span className="min-w-0">
          <span className="block text-[15px] font-semibold text-ink">{title}</span>
          {summary ? <span className="block truncate text-[12px] text-muted">{summary}</span> : null}
        </span>
        <span className="shrink-0 text-[18px] leading-none text-muted" aria-hidden="true">
          {open ? '−' : '+'}
        </span>
      </button>
      {open ? <div className="mt-3 border-t border-line pt-3">{children}</div> : null}
    </section>
  )
}

/** One row of the form, in the reference's style: the name on the left, the value and a chevron on the right. */
function Row({
  title,
  value,
  required,
  open,
  onToggle,
  children,
}: {
  title: string
  value?: string
  required?: boolean
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <div className="border-b border-line last:border-b-0">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-3 px-4 py-4 text-left"
        onClick={onToggle}
        aria-expanded={open}
      >
        <span className="text-[15px] text-ink">
          {title}
          {required ? <span className="text-danger"> *</span> : null}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-[13px] text-muted">
          <span className="truncate">{value}</span>
          <span aria-hidden="true">{open ? '▴' : '▾'}</span>
        </span>
      </button>
      {open ? <div className="px-4 pb-4">{children}</div> : null}
    </div>
  )
}

interface InvoiceCreateProps {
  user: SignedInUser
  onSaved: (id: string) => void
  onCancel: () => void
  /** The saved invoice being changed. Absent, the screen raises a new one. */
  editing?: string
  /** Put this screen back as it was found: the draft is gone, so only the saved invoice is left. */
  onRestart?: () => void
  /** Leave this screen for a blank new invoice. */
  onStartNew?: () => void
}

/**
 * What a half-finished invoice holds while the person works on it.
 *
 * It is everything on the screen and nothing that is worked out from it: the client's details,
 * the lines, the Payment card, the discount, the notes, the service level, the office, and the
 * photos, videos and links as the chosen files themselves, so a draft can carry them into the
 * next visit after a refresh or a closed app.
 */
interface InvoiceWork {
  clientId: string
  clientName: string
  clientPhone: string
  clientAddress: string
  clientEmail: string
  gender: string
  heardAbout: string
  socialPlatform: string
  socialHandle: string
  bio: string
  showMore: boolean
  issuedAt: string
  speed: InvoiceSpeed
  /** PHASE 50: the two Express boxes as typed, so a draft keeps them and an empty one stays empty. */
  expressDays?: string
  expressAmount?: string
  lines: InvoiceLine[]
  discount: string
  discountReason: string
  pleaseNote: string
  notPaidReason: string
  notPaidAgreed: boolean
  payment: PaymentEntry
  officeId: string
  media: Record<string, MediaState>
  groupMedia: MediaState
}

/** A draft's photos come back as fresh thumbnail links: the old ones died with the last visit. */
function mediaFromDraft(state: MediaState | undefined): MediaState {
  if (!state) return emptyMedia()
  const again = (item: PickedMedia): PickedMedia => ({
    ...item,
    url: item.file instanceof Blob ? URL.createObjectURL(item.file) : item.url,
  })
  return {
    images: Array.isArray(state.images) ? state.images.map(again) : [],
    videos: Array.isArray(state.videos) ? state.videos.map(again) : [],
    links: Array.isArray(state.links) ? [...state.links] : [],
  }
}

/** The same for every line's own photos, keyed by the line they belong to. */
function mediaMapFromDraft(saved: Record<string, MediaState> | undefined): Record<string, MediaState> {
  const out: Record<string, MediaState> = {}
  if (!saved) return out
  for (const [id, state] of Object.entries(saved)) out[id] = mediaFromDraft(state)
  return out
}

/**
 * Is there anything worth keeping? A form nobody has touched keeps no draft, so an untouched
 * screen never leaves one behind. An invoice being changed already holds the saved invoice's own
 * words, so it always has one, apart from a new invoice's.
 */
function workHasSomething(work: InvoiceWork, changingSavedInvoice: boolean): boolean {
  if (changingSavedInvoice) return true
  const attached = (state: MediaState | undefined) =>
    Boolean(state && state.images.length + state.videos.length + state.links.length > 0)
  const lines = Array.isArray(work.lines) ? work.lines : []
  return (
    work.clientName.trim() !== '' ||
    work.clientPhone.trim() !== '' ||
    work.clientAddress.trim() !== '' ||
    work.clientEmail.trim() !== '' ||
    work.gender !== '' ||
    work.heardAbout !== '' ||
    work.socialPlatform.trim() !== '' ||
    work.socialHandle.trim() !== '' ||
    work.bio.trim() !== '' ||
    work.discount.trim() !== '' ||
    work.discountReason.trim() !== '' ||
    work.notPaidReason.trim() !== '' ||
    work.notPaidAgreed ||
    work.speed !== 'standard' ||
    lines.length > 1 ||
    lines.some(
      (line) =>
        line.serial.trim() !== '' ||
        line.category.trim() !== '' ||
        line.service.trim() !== '' ||
        line.item.trim() !== '' ||
        line.description.trim() !== '' ||
        line.quantity !== 1 ||
        line.rateKobo > 0 ||
        line.notPaid,
    ) ||
    work.payment.paid ||
    work.payment.amount.trim() !== '' ||
    Object.values(work.media ?? {}).some(attached) ||
    attached(work.groupMedia)
  )
}

/** "1200" or "1 200" becomes 120000 kobo. Nothing else is guessed. */
function toKobo(text: string): number {
  const cleaned = text.replace(/[^0-9.]/g, '')
  if (!cleaned) return 0
  const value = Number(cleaned)
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.round(value * 100))
}

/** 250000 kobo reads as "2500", the way a person types a price. */
function toNaira(kobo: number): string {
  if (!kobo) return ''
  return String(kobo / 100)
}

function todayInput(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/**
 * Every line carries its own service level. A line saved before this change has none, so it takes
 * the level the whole invoice had: an Express invoice's lines stay Express.
 */
function withLevels(
  lines: InvoiceLine[],
  fallback: InvoiceSpeed | undefined,
  days?: number,
  feeKobo?: number,
): InvoiceLine[] {
  // An older invoice had ONE Express fee for the whole invoice. It goes onto its first Express
  // line, and the days onto every Express line, so the total stays exactly what it was.
  let placed = lines.some((line) => (line.expressAmountKobo ?? 0) > 0)
  return lines.map((line) => {
    const level: InvoiceSpeed = line.speed ?? (fallback === 'express' ? 'express' : 'standard')
    const next: InvoiceLine = { ...line, speed: level }
    if (level !== 'express') return next
    if (next.expressDays === undefined && days) next.expressDays = days
    if (!placed && feeKobo && feeKobo > 0) {
      next.expressAmountKobo = feeKobo
      placed = true
    }
    return next
  })
}

/** What each Express line charges, added up: the one Express amount the invoice carries. */
function expressTotalOf(lines: InvoiceLine[]): number {
  return lines.reduce(
    (sum, line) => sum + (line.speed === 'express' ? Math.max(0, Math.round(line.expressAmountKobo ?? 0)) : 0),
    0,
  )
}

/** The days, when every Express line that names days names the same number; otherwise none. */
function commonExpressDays(lines: InvoiceLine[]): number | undefined {
  const seen = new Set<number>()
  for (const line of lines) {
    if (line.speed !== 'express') continue
    const days = expressDaysOf(line.expressDays)
    if (days !== undefined) seen.add(days)
  }
  return seen.size === 1 ? [...seen][0] : undefined
}

/** A Standard line carries no Express days or amount. */
function cleanedLines(lines: InvoiceLine[]): InvoiceLine[] {
  return lines.map((line) =>
    line.speed === 'express'
      ? { ...line, expressDays: expressDaysOf(line.expressDays), expressAmountKobo: expressKoboOf(line.expressAmountKobo) }
      : { ...line, speed: 'standard', expressDays: undefined, expressAmountKobo: undefined },
  )
}

/** Put an amount on the first Express line that has none (the "Express fee" answer on payment). */
function placeFee(lines: InvoiceLine[], kobo: number): InvoiceLine[] {
  let done = false
  return lines.map((line) => {
    if (done || line.speed !== 'express' || (line.expressAmountKobo ?? 0) > 0) return line
    done = true
    return { ...line, expressAmountKobo: kobo }
  })
}

const ITEM_PLACEHOLDER = 'Black CHANEL heel shoe'
const DESCRIPTION_PLACEHOLDER = 'Replace heel cap and re-dye left side'

/**
 * The Create Invoice screen, phase 4B.
 *
 * One column of cards, in the order the person asked for: a live preview of the
 * invoice's own head, who it is for, the lines (each one its own small card),
 * the photos, the totals, then the service level and the note that prints.
 * Save sits in a bar pinned to the bottom, so it is reachable however long the
 * invoice gets.
 *
 * The preview is the real invoice top, not a decoration: the office block on the
 * left, INVOICE, "Bill to", the number ("on save") and today's date on the right.
 */
export function InvoiceCreate({ user, onSaved, onCancel, editing, onRestart, onStartNew }: InvoiceCreateProps) {
  const settings = useMemo(() => readSettings(), [])
  /**
   * The invoice being changed, when the screen was opened from a saved one. Everything starts
   * filled from it, and Save changes that invoice: same number, same issued date, never a second
   * invoice. Once a payment is confirmed its lines are locked; the client's details, the photos,
   * the videos and the links stay open.
   */
  const existing: Invoice | null = useMemo(() => (editing ? findInvoice(editing) : null), [editing])
  /**
   * THE DRAFT THIS SCREEN IS (this task's points 2 and 3): the person and the form, and nothing
   * else — never the sub account, the view or the role. The name comes from the address this
   * screen was opened at, so it is the same one whether or not the saved invoice has loaded yet,
   * and "Edit draft" always lands on the very draft it offered.
   */
  const draftForm = editing ? `invoice:${editing}` : 'invoice:new'
  /**
   * EVERY WORD OF THAT DRAFT, READ WITH NO WAITING AT ALL. Each box below starts from it, so
   * opening a draft — by "Edit draft", by the Invoices tab or by Create invoice — shows what the
   * person had typed straight away: the client's details, the lines and their not-paid ticks, the
   * Payment card with its date paid, the discount and its reason, both notes, the service level,
   * the pick-up date and the office. Photos and signatures are not text: they are put back a
   * moment later out of the draft itself, which is the copy of record.
   */
  const boot = useMemo(() => readDraftSync<InvoiceWork>(user.email, draftForm), [user.email, draftForm])
  /**
   * THIS TASK, ITEM 1: the owner may open a paid or an already-sent invoice to sign it, and the lines
   * and totals there stay read-only — only the Signature section works. Money recorded already fixed
   * the lines; a sent invoice is fixed by the database's own rules, so the form says so instead of
   * letting a change be typed and then refused.
   */
  const moneyOn = Boolean(existing && (existing.paidKobo > 0 || existing.payments.length > 0))
  const linesLocked = Boolean(existing && (moneyOn || existing.sentAt))
  const services = useMemo(() => activeServices(user.orgId), [user.orgId])
  const categoryNames = useMemo(() => {
    const names = [...listCategories(user.orgId).map((item) => item.name), ...knownCategories(user.orgId)]
    return [...new Set(names)].sort((a, b) => a.localeCompare(b))
  }, [user.orgId])
  /**
   * The saved clients, read from the clients collection — never from the Drive. A read that
   * fails is shown with a Retry button: an empty list would say the business has no clients,
   * which this app is not allowed to guess.
   */
  const [clients, setClients] = useState<Client[]>([])
  const [clientsError, setClientsError] = useState<string | null>(null)
  /** Set when the client was saved on this device but the clients collection did not answer. */
  const [clientNote, setClientNote] = useState<string | null>(null)
  /** The line left by a Save draft, shown on the blank form that followed it. */
  const [reminder, setReminder] = useState(() => pendingReminder)
  useEffect(() => {
    pendingReminder = ''
  }, [])
  const [clientsTry, setClientsTry] = useState(0)
  useEffect(() => {
    let live = true
    void loadClients(user.orgId).then((answer) => {
      if (!live) return
      if (answer.ok) {
        setClients(answer.clients)
        setClientsError(null)
      } else {
        setClientsError(answer.error)
      }
    })
    return () => {
      live = false
    }
  }, [user.orgId, clientsTry])

  /* ------------------------------------------------------------------ client */
  const [clientId, setClientId] = useState(() => boot?.clientId ?? existing?.clientId ?? '')
  const [clientName, setClientName] = useState(() => boot?.clientName ?? existing?.clientName ?? '')
  const [clientPhone, setClientPhone] = useState(() => boot?.clientPhone ?? existing?.clientPhone ?? '')
  const [clientAddress, setClientAddress] = useState(() => boot?.clientAddress ?? existing?.clientAddress ?? '')
  const [clientEmail, setClientEmail] = useState(() => boot?.clientEmail ?? '')
  /** A saved client who already has this cleaned number, so the invoice can point at them. */
  const phoneClash = clientPhone.trim() ? findClientByPhone(clientPhone) : null
  const [gender, setGender] = useState(() => boot?.gender ?? existing?.clientGender ?? '')
  const [heardAbout, setHeardAbout] = useState(() => boot?.heardAbout ?? '')
  const [socialPlatform, setSocialPlatform] = useState(() => boot?.socialPlatform ?? '')
  const [socialHandle, setSocialHandle] = useState(() => boot?.socialHandle ?? '')
  const [bio, setBio] = useState(() => boot?.bio ?? '')
  /** The search box above the client's name: typing shows matching saved clients. */
  const [query, setQuery] = useState('')
  const [showMatches, setShowMatches] = useState(false)
  const [showMore, setShowMore] = useState(() => boot?.showMore ?? false)

  /* ------------------------------------------------------------------- money */
  const [issuedAt, setIssuedAt] = useState(() =>
    boot?.issuedAt || (existing ? existing.issuedAt.slice(0, 10) : todayInput()),
  )
  const [dueAt] = useState(() => (existing ? existing.dueAt.slice(0, 10) : todayInput()))
  const [lines, setLines] = useState<InvoiceLine[]>(() => {
    if (boot && Array.isArray(boot.lines) && boot.lines.length > 0) return withLevels(boot.lines, boot.speed, expressDaysOf(boot.expressDays), toKobo(boot.expressAmount ?? ''))
    return existing && existing.lines.length > 0 ? withLevels(existing.lines, existing.speed, existing.expressDays, existing.expressAmountKobo) : [emptyLine()]
  })
  /** The invoice as a whole is Express when any line is. Each line carries its own level. */
  const speed: InvoiceSpeed = lines.some((line) => line.speed === 'express') ? 'express' : 'standard'
  /** Which cards are open. Kept in memory only; nothing is stored. */
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const isOpen = (key: string) => open[key] === true
  const toggle = (key: string) => setOpen((current) => ({ ...current, [key]: !current[key] }))
  const openCard = (key: string) => setOpen((current) => ({ ...current, [key]: true }))
  const [discount, setDiscount] = useState(() => boot?.discount ?? toNaira(existing?.discountKobo ?? 0))
  const [discountReason, setDiscountReason] = useState(() => boot?.discountReason ?? existing?.discountReason ?? '')
  const [pleaseNote, setPleaseNote] = useState(
    () => boot?.pleaseNote || existing?.pleaseNote || ownersNote(settings.pleaseNote) || OWING_NOTE,
  )
  /** Once the note is typed in or was already saved, it is left exactly as written. */
  const [noteTouched, setNoteTouched] = useState(
    () => Boolean(boot?.pleaseNote || existing?.pleaseNote || ownersNote(settings.pleaseNote)),
  )
  const [notPaidReason, setNotPaidReason] = useState(() => boot?.notPaidReason ?? existing?.notPaidReason ?? '')
  const [notPaidAgreed, setNotPaidAgreed] = useState(() => boot?.notPaidAgreed ?? existing?.notPaidAgreed ?? false)

  /* ---------------------------------------------------------------- payment */
  /**
   * THE PAYMENT CARD, inside Create Invoice (this task's points 1–3): off by default, shown only
   * to admins and staff given "Manage payments", and saved with the invoice in ONE Save, under the
   * one invoice number. PHASE 31, ITEM 1: its Date paid is a free date the person sets, with
   * nothing said about it underneath.
   */
  const [payment, setPayment] = useState<PaymentEntry>(() => ({
    ...emptyPaymentEntry(todayInput()),
    ...(boot?.payment ?? {}),
  }))
  const [mismatch, setMismatch] = useState<string | null>(null)
  /** Moving a pick-up date that is already on a saved invoice: the new date and why. */
  const [pickupNew, setPickupNew] = useState('')
  const [pickupReason, setPickupReason] = useState('')
  const mayPay = mayManagePayments(user)
  const mayMovePickup = mayCreateInvoices({
    role: user.role,
    permissions: user.permissions as unknown as Record<string, boolean>,
  })
  /**
   * THIS TASK, ITEM 2: the signature section of a saved invoice, so Save can ask it to save an
   * unsaved drawing first. It is null on a new invoice, where there is no signature to keep.
   */
  const signatureRef = useRef<OwnerSignatureHandle | null>(null)

  /**
   * The office this invoice is raised at: the sub account in view, the raiser's own, or an admin's pick.
   *
   * PHASE 43, ITEM 1: this is only where the form STARTS, read once as it opens. What Save uses is
   * officeForSave() below, which reads the selector as it is at that moment — so a form opened
   * while the selector said "All offices" and switched to a sub account afterwards still saves
   * into that sub account, with its prefix and its own invoice number series.
   */
  const [officeId, setOfficeId] = useState(
    () => boot?.officeId || existing?.office.officeId || writingOffice() || officeOf(user.email),
  )
  /**
   * Whether the person chose the sub account on this screen themselves. A value that came from the
   * selector as the form opened is not a choice, so it must give way to the selector's current sub
   * account — otherwise the value remembered at opening would win over the one in front of them.
   */
  const [officePicked, setOfficePicked] = useState(() => Boolean(boot?.officeId))
  /**
   * The sub accounts this invoice may be raised in. An admin may pick any of them; a staff
   * login is given its own and nothing else, so it is never offered a choice of sub account.
   */
  const offices = useMemo(
    () =>
      user.role === 'admin'
        ? activeOffices()
        : activeOffices().filter((office) => office.id === officeOf(user.email)),
    [user.role, user.email],
  )
  const chosenOffice = findOffice(officeId)
  const officeName = chosenOffice ? chosenOffice.name : settings.businessName

  /**
   * PHASE 43, ITEM 1: while this form is open, changing the sub account selector at the top of the
   * app brings the invoice with it, exactly as it brings the rest of the screen. Nothing typed is
   * touched — only which sub account the invoice will be saved under, and only when a real sub
   * account was chosen (going back to "All offices" leaves the form's own pick as it is).
   */
  useEffect(
    () =>
      subscribeOfficeSwitch(() => {
        const view = selectedOffice()
        if (!view || view === UNASSIGNED || !findOffice(view)) return
        setOfficeId((now) => (now === view ? now : view))
      }),
    [],
  )

  /**
   * PHASE 43, ITEM 1: the sub account this invoice belongs to, read when Save is pressed — never a
   * value remembered when the form opened. An invoice being edited keeps its own sub account,
   * because its number and its Drive folder already belong to it, unless an admin picks another.
   */
  function officeForSave(): string {
    // currentOfficeId() is the selector as it is now: a real sub account, or '' for "All offices"
    // (and its staff member's own sub account whatever the selector says).
    const inView = currentOfficeId()
    const picked = findOffice(officeId)?.id ?? ''
    if (existing) return picked || inView || existing.office.officeId || ''
    if (officePicked && picked) return picked
    return inView || picked || writingOffice() || ''
  }

  /**
   * PHASE 43, ITEM 2: asked only when the selector really is on "All offices" at Save. The list is
   * the sub accounts this login may write in, taken from the sub accounts themselves; nothing is
   * cleared, and nothing is saved until one of them is chosen.
   */
  function askWhichOffice(): string {
    if (offices.length === 0) return ''
    if (offices.length === 1) return offices[0].id
    const list = offices
      .map((office, index) => `${index + 1}. ${office.name}${office.prefix ? ` (${office.prefix})` : ''}`)
      .join('\n')
    const answer = window.prompt(
      `Which sub account does this invoice belong to?\n\n${list}\n\nType the number, or the sub account's name. Everything you have typed is kept.`,
      '1',
    )
    if (answer === null) return ''
    const typed = answer.trim()
    if (!typed) return ''
    const asNumber = Number(typed)
    if (Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= offices.length) {
      return offices[asNumber - 1].id
    }
    const named = offices.find(
      (office) => office.name.toLowerCase() === typed.toLowerCase() || office.id === typed,
    )
    return named ? named.id : ''
  }

  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** What is attached to each line, and the photos showing several items together. */
  const [media, setMedia] = useState<Record<string, MediaState>>({})
  const [groupMedia, setGroupMedia] = useState<MediaState>(emptyMedia)
  const mayUpload = user.permissions.uploadMedia

  /* ---------------------------------------------------------------- the draft */
  /**
   * UNFINISHED WORK, KEPT ON THIS DEVICE (this task).
   *
   * Everything on this screen goes into a draft a moment after each change, kept under the
   * signed-in person's own address: switching section, refreshing or closing the app puts the
   * person back where they were with all of it. Nothing is sent to Firestore or Drive — only the
   * normal Save does that. The invoice being changed has its own draft, apart from a new one's,
   * and the draft goes only when the invoice is saved or the person discards it.
   */
  const work: InvoiceWork = {
    clientId,
    clientName,
    clientPhone,
    clientAddress,
    clientEmail,
    gender,
    heardAbout,
    socialPlatform,
    socialHandle,
    bio,
    showMore,
    issuedAt,
    speed,
    lines,
    discount,
    discountReason,
    pleaseNote,
    notPaidReason,
    notPaidAgreed,
    payment,
    officeId,
    media,
    groupMedia,
  }
  const hasWork = workHasSomething(work, Boolean(existing))
  const workDraft = useDraft<InvoiceWork>({
    email: user.email,
    form: draftForm,
    value: work,
    // Keys, not looks: a draft is kept while anything is typed into it, and also while a draft is
    // already waiting here — so opening a draft and touching nothing can never delete it.
    keep: () => hasWork || boot !== null,
    restore: (saved) => {
      // Each box takes the draft's own value, then the fast copy's, then what it had: a draft
      // written by an older build can never blank a field that the person did fill in.
      setClientId(saved.clientId ?? boot?.clientId ?? '')
      setClientName(saved.clientName ?? boot?.clientName ?? '')
      setClientPhone(saved.clientPhone ?? boot?.clientPhone ?? '')
      setClientAddress(saved.clientAddress ?? boot?.clientAddress ?? '')
      setClientEmail(saved.clientEmail ?? boot?.clientEmail ?? '')
      setGender(saved.gender ?? boot?.gender ?? '')
      setHeardAbout(saved.heardAbout ?? boot?.heardAbout ?? '')
      setSocialPlatform(saved.socialPlatform ?? boot?.socialPlatform ?? '')
      setSocialHandle(saved.socialHandle ?? boot?.socialHandle ?? '')
      setBio(saved.bio ?? boot?.bio ?? '')
      setShowMore(Boolean(saved.showMore ?? boot?.showMore))
      if (saved.issuedAt || boot?.issuedAt) setIssuedAt(saved.issuedAt || (boot?.issuedAt ?? ''))
      setLines(
        Array.isArray(saved.lines) && saved.lines.length > 0
          ? withLevels(saved.lines, saved.speed, expressDaysOf(saved.expressDays), toKobo(saved.expressAmount ?? ''))
          : Array.isArray(boot?.lines) && boot.lines.length > 0
            ? withLevels(boot.lines, boot.speed, expressDaysOf(boot?.expressDays), toKobo(boot?.expressAmount ?? ''))
            : [emptyLine()],
      )
      setDiscount(saved.discount ?? boot?.discount ?? '')
      setDiscountReason(saved.discountReason ?? boot?.discountReason ?? '')
      setPleaseNote(saved.pleaseNote ?? boot?.pleaseNote ?? '')
      if (saved.pleaseNote && saved.pleaseNote !== PAID_NOTE && saved.pleaseNote !== OWING_NOTE) setNoteTouched(true)
      setNotPaidReason(saved.notPaidReason ?? boot?.notPaidReason ?? '')
      setNotPaidAgreed(Boolean(saved.notPaidAgreed ?? boot?.notPaidAgreed))
      setPayment({ ...emptyPaymentEntry(todayInput()), ...(boot?.payment ?? {}), ...(saved.payment ?? {}) })
      // PHASE 43: the sub account the draft remembers was chosen by the person, so it counts as
      // their own pick from here on. THE CAUSE OF THE BUG: this used to fall back to the person's
      // own office, which is empty for an owner, so a draft saved while the selector said "All
      // offices" wiped the sub account the selector was on and Save then asked for one. The
      // selector's current sub account is the fallback now, so the invoice keeps following it.
      const keptOffice = saved.officeId || boot?.officeId || ''
      setOfficeId(keptOffice || writingOffice() || officeOf(user.email))
      if (keptOffice) setOfficePicked(true)
      setMedia(mediaMapFromDraft(saved.media))
      setGroupMedia(mediaFromDraft(saved.groupMedia))
    },
  })
  // Where this screen was scrolled to, put back once the draft has filled it in again.
  useScrollMemory(user.email, draftForm, workDraft.loaded)

  /** Let this screen's draft go, after saying what that means. */
  async function discardDraft() {
    const sure = window.confirm(
      existing
        ? 'Discard this draft? What you changed on this screen is removed from this device. The saved invoice itself is not touched.'
        : 'Discard this draft? What you have typed on this screen is removed from this device.',
    )
    if (!sure) return
    await workDraft.discard()
    setError(null)
    onRestart?.()
  }

  function mediaFor(id: string): MediaState {
    return media[id] ?? emptyMedia()
  }

  /* PHASE 50, ITEMS 1 AND 2: the Express boxes are read only while Express is chosen. A blank is
     nothing at all, and the fee is the box in whole kobo. */
  const expressFeeKobo = expressTotalOf(lines)
  const priced = totalsFor({
    lines,
    discountKobo: toKobo(discount),
    demurrageKobo: 0,
    expressKobo: expressFeeKobo,
  })
  const anyNotPaid = lines.some((line) => line.notPaid)

  /** What the Payment card reads: this invoice as it stands. Nothing new is paid yet. */
  const paymentFacts = {
    invoiceId: existing?.id ?? '',
    clientId,
    orgId: user.orgId,
    totalKobo: priced.totalKobo,
    paidKobo: existing?.paidKobo ?? 0,
    balanceKobo: existing?.balanceKobo ?? priced.totalKobo,
    lines,
    creating: !existing,
  }

  /**
   * The two read-only money lines in Totals. They are worked out from the payment typed in the
   * card, and are never editable text (point 5). The card itself always judges the payment
   * against the invoice BEFORE it is applied, which is why it gets its own totals above.
   */
  const typedKobo = payment.paid ? nairaToKobo(payment.amount) : 0
  const paidNowKobo = Math.min(typedKobo, priced.totalKobo)
  const balanceNowKobo = Math.max(priced.totalKobo - paidNowKobo, 0)
  /** Paid in full: thanks only. Anything still owed: thanks and the demurrage reminder. */
  const autoNote = priced.totalKobo > 0 && balanceNowKobo === 0 ? PAID_NOTE : OWING_NOTE
  useEffect(() => {
    if (!noteTouched) setPleaseNote(autoNote)
  }, [autoNote, noteTouched])

  /**
   * What this client still owes on their OTHER invoices. Worked out from the
   * invoices themselves, shown read-only, and never added to this invoice's total.
   */
  const outstandingKobo = useMemo(
    () => (clientId ? clientOutstanding(clientId, user.orgId) : 0),
    [clientId, user.orgId],
  )

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    return clients
      .filter(
        (client) =>
          client.name.toLowerCase().includes(needle) ||
          client.phone.replace(/\s/g, '').includes(needle.replace(/\s/g, '')),
      )
      .slice(0, 6)
  }, [clients, query])

  function patchLine(id: string, given: Partial<InvoiceLine>) {
    // A category with "Express by default" switched on starts THIS line as Express. The person can
    // always change the line back, and no category name is written into the code.
    const patch: Partial<InvoiceLine> =
      given.category !== undefined && categoryIsExpress(given.category, user.orgId)
        ? { ...given, speed: 'express' }
        : given
    setLines((current) =>
      current.map((line) => {
        if (line.id !== id) return line
        const next = { ...line, ...patch }
        return { ...next, amountKobo: lineAmount(next) }
      }),
    )
  }

  /**
   * Picking a service fills its category and its default price, both still editable.
   *
   * The dropdown's option carries the service's NAME, while the services are looked up by id, and
   * that mismatch is why the box used to do nothing: the name found no service, so the line was
   * cleared back to empty every time (phase 4C, item 1). Look it up by name, and fall back to id.
   */
  function chooseService(id: string, serviceName: string) {
    const service =
      services.find((item) => item.name === serviceName) ?? services.find((item) => item.id === serviceName)
    const line = lines.find((item) => item.id === id)
    if (!service) {
      patchLine(id, { service: '' })
      return
    }
    patchLine(id, {
      service: service.name,
      category: service.category || line?.category || '',
      rateKobo: service.defaultRateKobo > 0 ? service.defaultRateKobo : (line?.rateKobo ?? 0),
    })
  }

  function pickClient(client: Client) {
    setClientId(client.id)
    setClientName(client.name)
    setClientPhone(client.phone)
    setClientAddress(client.address)
    setClientEmail(client.email)
    setGender(client.gender)
    setHeardAbout(client.heardAbout)
    setSocialPlatform(client.socialPlatform)
    setSocialHandle(client.socialHandle)
    setBio(client.bio)
    setQuery('')
    setShowMatches(false)
  }

  function clearClient() {
    setClientId('')
    setClientName('')
    setClientPhone('')
    setClientAddress('')
    setClientEmail('')
    setGender('')
    setHeardAbout('')
    setSocialPlatform('')
    setSocialHandle('')
    setBio('')
  }

  async function save(force = false, quick = false) {
    setError(null)
    setMismatch(null)
    /**
     * PHASE 43, ITEMS 1 AND 2: an invoice belongs to exactly one sub account, so once the business
     * has sub accounts one of them has to be chosen — and it is read HERE, from the selector as it
     * is now, not from what the form saw when it opened. The message below is reached only while
     * the selector really is on "All offices", and then the sub account is asked for from the list
     * of real sub accounts; everything typed stays exactly where it is either way.
     */
    let officeNow = officeForSave()
    if (!officeNow && activeOffices().length > 0) {
      const chosen = askWhichOffice()
      if (!chosen) {
        setError(
          offices.length > 0
            ? 'Nothing was saved and nothing you typed has been cleared: choose which sub account this invoice belongs to, then press Save again.'
            : 'Nothing was saved and nothing you typed has been cleared: this login has no sub account yet. An owner or an admin can give it one on the Staff screen, then press Save again.',
        )
        return
      }
      setOfficeId(chosen)
      setOfficePicked(true)
      officeNow = chosen
    }
    // SAVE DRAFT (busy periods): a new invoice may be saved without the client's name or number, to be
    // completed later. Everything else is checked exactly as for a normal save.
    if (!quick && !clientName.trim()) {
      openCard('client')
      setError('Say who the invoice is for: type the client name, or search for one already saved.')
      return
    }
    if (!quick && !clientPhone.trim()) {
      openCard('client')
      setError('The client number goes on the invoice.')
      return
    }
    if (quick && !lines.some((line) => (line.service.trim() || line.item.trim()) && (line.notPaid || line.rateKobo > 0))) {
      openCard('lines')
      setError('Add at least one service line with its rate before saving a draft.')
      return
    }
    if ((!quick || clientPhone.trim()) && phoneProblem(clientPhone)) {
      openCard('client')
      setError(PHONE_MESSAGE)
      return
    }
    const blankRate = lines.findIndex(
      (line) => (line.service.trim() || line.item.trim()) && !line.notPaid && line.rateKobo <= 0,
    )
    if (blankRate >= 0) {
      openCard('lines')
      setError(
        `Line ${blankRate + 1} has no rate. Type what it costs, or tick Not paid when nothing is charged yet.`,
      )
      return
    }
    if (anyNotPaid && !notPaidReason.trim()) {
      setError('Answer why the marked lines are not paid, so the invoice explains itself later.')
      return
    }
    if (anyNotPaid && !notPaidAgreed) {
      setError('Tick that the client agreed the rest of the balance stays outstanding before saving.')
      return
    }
    if (existing && pickupNew && pickupNew !== (existing.pickupDate ?? '') && existing.pickupDate && !pickupReason.trim()) {
      openCard('pickup')
      setError('Write a short reason for the new pick-up date.')
      return
    }
    // Paid on: every payment field is required, and a status that disagrees with the amount is
    // asked about first (points 2 and 3).
    // PHASE 50, ITEM 4: how much of what was typed is over the balance (0 for an ordinary payment).
    const extraKobo = payment.paid ? extraKoboOf(payment, paymentFacts) : 0
    /*
     * THIS TASK, ITEM 2: ON EDIT INVOICE NOTHING ASKS OR REFUSES ABOUT A PAYMENT AMOUNT.
     *
     * Every question below belongs to Create Invoice, where the payment is being worked out for the
     * first time. An admin who opens a saved invoice — to sign it, or just to correct a line — must
     * never be stopped by "this amount leaves X owed, record it anyway?" or by any other remark about
     * money: the Payment card there records what was actually paid, exactly as typed. So the whole
     * block runs on a new invoice only. Nothing else about the save changes.
     */
    if (payment.paid && !editing) {
      const problem = paymentProblem(payment, paymentFacts)
      if (problem) {
        openCard('payment')
        setError(problem)
        return
      }
      /*
       * PHASE 50, ITEM 4: money above the balance is never refused. The person is asked what it is
       * for on the Payment card; this only makes sure an answer was given. "Express fee" on an
       * Express invoice with no Express amount turns the extra into that fee, so the total grows to
       * cover the payment exactly and nothing is left over; every other answer is kept on the
       * payment itself as extraKobo / extraFor / extraNote.
       */
      const answer = extraProblem(payment, paymentFacts)
      if (answer) {
        openCard('payment')
        setError(answer)
        return
      }
      // "Express fee" only turns the extra into the fee when the invoice is Express and has no fee
      // of its own yet; an Express invoice that already carries a fee keeps it as it is.
      const feeAnswerTurnsIntoFee = speed === 'express' && expressFeeKobo === 0
      if (extraKobo > 0 && payment.extraFor === EXTRA_FEE && feeAnswerTurnsIntoFee) {
        setLines((current) => placeFee(current, extraKobo))
      }
      // Nothing more to ask once the extra has an answer: the amount matches the invoice.
      if (!force && extraKobo === 0) {
        const question = paymentMismatch(payment, paymentFacts)
        if (question) {
          openCard('payment')
          setMismatch(question)
          return
        }
      }
    }
    const extraAsFee =
      extraKobo > 0 && payment.extraFor === EXTRA_FEE && speed === 'express' && expressFeeKobo === 0
    setBusy(true)
    try {
      // THIS TASK, ITEM 2: a drawing still sitting on the signature pad is saved FIRST, in this same
      // action, so nobody loses a signature by pressing Save. It is its own small write — the
      // signature and updatedAt and nothing else — so it cannot touch a line, a total or a payment.
      if (existing) await signatureRef.current?.flush()
      // THE CLIENT IS WRITTEN IN THIS SAME STEP, on a new invoice and on an edit alike, and
      // whether or not Google Drive is connected: matched by the cleaned number, so the same
      // person is never saved twice, and never kept out of the collection by the Drive.
      // A draft saved without the client's name or number does not create a client record yet: it is
      // made when the details are completed on the invoice.
      const skipClient = quick && !existing && (!clientName.trim() || !clientPhone.trim())
      const clientSave = skipClient
        ? null
        : await saveClient(
            {
              id: clientId || existing?.clientId || undefined,
              name: clientName,
              phone: clientPhone,
              address: clientAddress,
              email: clientEmail,
              gender,
              heardAbout,
              socialPlatform,
              socialHandle,
              bio,
            },
            { email: user.email, orgId: user.orgId },
          )
      const client = clientSave
        ? clientSave.client
        : { id: clientId, name: clientName.trim(), phone: clientPhone.trim(), address: clientAddress.trim() }
      setClientNote(clientSave?.cloudError || null)
      const savedLines = cleanedLines(extraAsFee ? placeFee(lines, extraKobo) : lines)
      const draft: InvoiceDraft = {        clientId: client.id,
        clientName: client.name,
        clientPhone: client.phone,
        clientAddress: client.address,
        clientGender: gender,
        issuedAt: new Date(`${issuedAt}T09:00:00Z`).toISOString(),
        dueAt: new Date(`${dueAt}T17:00:00Z`).toISOString(),
        speed,
        // PHASE 50, ITEMS 1 AND 2: the two Express boxes, only while Express is chosen. A blank
        // arrives at the data layer as undefined, so an empty box is stored as nothing at all.
        expressDays: commonExpressDays(savedLines),
        expressAmountKobo: expressKoboOf(expressTotalOf(savedLines)),
        lines: savedLines,
        discountKobo: toKobo(discount),
        discountReason,
        demurrageDays: 0,
        demurrageKobo: 0,
        pleaseNote,
        notPaidReason,
        notPaidAgreed,
        // PHASE 43, ITEM 4: the sub account read at Save, so the invoice carries its officeId and
        // everything copied to Google Drive for it follows that sub account's folders.
        officeId: officeNow,
        // Nothing is stored unless the card was allowed to show the pick-up date (point 7).
        pickupDate: payment.paid ? payment.pickupDate || undefined : undefined,
      }

      const invoice = existing
        ? await updateInvoice(existing.id, draft, { email: user.email, role: user.role })
        : await createInvoice(draft, { email: user.email, orgId: user.orgId })

      // A saved invoice whose pick-up date was moved here: the same change the invoice screen makes,
      // with its reason, its audit line and its Drive note.
      if (existing && pickupNew && pickupNew !== (existing.pickupDate ?? '') && mayMovePickup) {
        try {
          const after = await changePickupDate(
            existing.id,
            pickupNew,
            { email: user.email, role: user.role, permissions: user.permissions as unknown as Record<string, boolean> },
            pickupReason,
          )
          writeAudit({
            action: 'invoice.pickup-date-changed',
            actorEmail: user.email,
            orgId: existing.orgId,
            target: existing.number,
            detail: `Pick-up date of ${existing.number} moved to ${pickupNew}${pickupReason.trim() ? `: ${pickupReason.trim()}` : ''}.`,
          })
          await queuePickupDateChanged(invoice, after, { email: user.email, name: user.name })
        } catch (cause) {
          setError(
            `The invoice is saved, but the pick-up date was not changed: ${
              cause instanceof Error ? cause.message : 'unknown reason'
            }. Open the invoice and change it there.`,
          )
        }
      }

      /*
       * ITEM 2 — THE SIGNATURE AND THE PAID STAMP ON A NEW INVOICE.
       *
       * The footer above kept the drawing and the stamp choice in memory while the form was open.
       * They are written here, straight after the invoice exists and before its Drive copies are
       * queued, so an invoice raised by the owner can be signed and stamped in the one Save. Each one
       * is its own write and its own failure: if either refuses, the invoice is still saved and the
       * sentence at the bottom says exactly which part did not go through.
       */
      if (!existing) {
        const picked = signatureRef.current?.collect() ?? null
        if (picked?.dataUrl) {
          try {
            await saveOwnerSignature(
              invoice.id,
              { dataUrl: picked.dataUrl },
              { email: user.email, name: user.name, role: user.role },
            )
          } catch (cause) {
            setError(
              `The invoice is saved, but the signature was not: ${
                cause instanceof Error ? cause.message : 'unknown reason'
              }. Open the invoice and sign it there.`,
            )
          }
        }
        if (picked?.stampOn) {
          try {
            await setPaidStamp(invoice.id, true, '', {
              email: user.email,
              role: user.role,
              permissions: user.permissions as unknown as Record<string, boolean>,
            })
          } catch (cause) {
            setError(
              `The invoice is saved, but the PAID stamp was not: ${
                cause instanceof Error ? cause.message : 'unknown reason'
              }. Open the invoice and turn it on there.`,
            )
          }
        }
      }

      // The Drive handoff (phase 6, item 3): the record, the photos, the videos and the links.
      // Nothing goes to Incoming Invoices here — that folder waits for the PAID stamp.
      const plan: AttachmentPlan = {
        group: {
          images: groupMedia.images.map((item) => item.file),
          videos: groupMedia.videos.map((item) => item.file),
          links: groupMedia.links,
        },
        lines: invoice.lines.map((line) => {
          const attached = mediaFor(line.id)
          return {
            lineId: line.id,
            images: attached.images.map((item) => item.file),
            videos: attached.videos.map((item) => item.file),
            links: attached.links,
          }
        }),
      }
      const hasAttachments =
        plan.group.images.length + plan.group.videos.length + plan.group.links.length > 0 ||
        plan.lines.some((line) => line.images.length + line.videos.length + line.links.length > 0)
      const folders = readDrive().folders
      if (!existing) {
        try {
          await queueInvoiceCreated(
            invoice,
            hasAttachments ? plan : undefined,
            { email: user.email, name: user.name, orgId: user.orgId },
            folders,
          )
        } catch (cause) {
          // The invoice is saved; only the Drive copy is behind. Say so rather than lose the save.
          setError(
            `The invoice is saved, but its Drive copy could not be queued: ${
              cause instanceof Error ? cause.message : 'unknown reason'
            }. Settings → Google Drive shows what is waiting.`,
          )
        }
      } else {
        writeAudit({
          action: 'invoice.edited',
          actorEmail: user.email,
          orgId: user.orgId,
          target: invoice.number,
          detail: `Invoice ${invoice.number} was changed${payment.paid ? ' and paid in the same save' : ''}.`,
        })
        // Changing an invoice: pictures, videos and links added while editing go up under the
        // same invoice, with the numbering carrying on. Nothing in the Drive is ever removed.
        try {
          await queueInvoiceMedia(invoice, hasAttachments ? plan : undefined, { email: user.email })
        } catch (cause) {
          setError(
            `The invoice is saved, but its new files could not be queued: ${
              cause instanceof Error ? cause.message : 'unknown reason'
            }. Settings → Google Drive shows what is waiting.`,
          )
        }
      }

      // Paid on: the FIRST payment goes with the invoice, in this same Save, under this same
      // number — the "Payment" record after the "Invoice created" record, then the PDF once.
      if (payment.paid) {
        const taken = await recordPaymentOnInvoice(
          invoice.id,
          {
            amountKobo: nairaToKobo(payment.amount),
            method: payment.method,
            // PHASE 31, ITEM 1: the date paid is a free date the person sets.
            datePaid: payment.datePaid || todayInput(),
            statusWord: PAYMENT_STATUSES.find((option) => option.id === payment.status)?.label ?? '',
            towardInvoice:
              payment.status === 'paying' ? payment.towardNumber.trim() || undefined : undefined,
            stillInOrganization: payment.stillInOrg ? payment.stillInOrg === 'yes' : undefined,
            chargeDemurrage: payment.chargeDemurrage ? payment.chargeDemurrage === 'yes' : undefined,
            note: payment.agreementNote,
            pickupDate: payment.pickupDate || undefined,
            // PHASE 50, ITEM 4: when the payment is more than the invoice needs, what the extra is
            // for travels with it. On the "Express fee" answer the extra has become the fee above,
            // so the whole amount is applied and nothing is left over.
            extraFor: extraAsFee ? undefined : payment.extraFor || undefined,
            extraNote: payment.extraNote || undefined,
          },
          {
            email: user.email,
            name: user.name,
            role: user.role,
            permissions: user.permissions as unknown as Record<string, boolean>,
          },
        )
        if (taken.failed) {
          setError(`The invoice and its payment are saved, but the Drive is behind: ${taken.notes.join(' ')}`)
        }
      }
      // The invoice is saved, so the draft on this device has done its work.
      await workDraft.discard()
      if (quick && !existing) {
        pendingReminder = `Saved ${invoice.number} as a draft invoice. Complete the client name and number on it when you can. It is under Not paid.`
        if (onStartNew) {
          onStartNew()
          return
        }
      }
      onSaved(invoice.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The invoice could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  /** A saved invoice with a date or a payment moves its pick-up date on its own; otherwise the date rides with the payment. */
  const pickupMoves = Boolean(existing && (existing.pickupDate || existing.paidKobo > 0))
  const pickupShown = pickupMoves ? pickupNew || existing?.pickupDate || '' : payment.pickupDate || ''
  /** The card's name: office logins see Notes; the admin panel adds the office choice. */
  const notesTitle = user.role === 'admin' ? 'Notes and Add office' : 'Notes'
  const expressCount = lines.filter((line) => line.speed === 'express').length
  const chip = (key: string, label: string) => (
    <button
      key={key}
      type="button"
      className="inv-filter"
      aria-pressed={isOpen(key)}
      onClick={() => toggle(key)}
    >
      {isOpen(key) ? '−' : '+'} {label}
    </button>
  )

  return (
    <div className="flex flex-col gap-3 pb-20">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[17px] font-semibold text-ink">{existing ? 'Edit invoice' : 'New invoice'}</h2>
        <button type="button" className="btn-line admin-small" onClick={onCancel}>
          <Icon name="prev" size={14} />
          Back
        </button>
      </div>

      {/* THE TOP LINE: find a saved client, start a new invoice, discard the draft. */}
      <div className="flex items-center gap-2">
        <input
          className="admin-input min-w-[100px] flex-1"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setShowMatches(true)
          }}
          onFocus={() => setShowMatches(true)}
          placeholder="Search a saved client"
          aria-label="Search a saved client"
        />
        {workDraft.waiting ? (
          <button type="button" className="inv-filter shrink-0" onClick={() => void workDraft.restoreNow()}>
            Edit draft
          </button>
        ) : null}
        <button type="button" className="inv-filter shrink-0" onClick={discardDraft}>
          Discard draft
        </button>
        {!existing ? (
          <button type="button" className="inv-filter shrink-0" onClick={() => void save(false, true)} disabled={busy}>
            Save draft
          </button>
        ) : null}

      </div>
      {showMatches && matches.length > 0 ? (
        <ul className="-mt-2 overflow-hidden rounded-[6px] border border-line bg-white">
          {matches.map((client) => (
            <li key={client.id}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-gold-wash"
                onClick={() => {
                  pickClient(client)
                  openCard('client')
                }}
              >
                <span className="text-[13px] text-ink">{client.name}</span>
                <span className="text-[12px] text-muted">{client.phone}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {clientsError ? (
        <p className="flex items-center gap-2 text-[12px] leading-4 text-ink">
          {clientsError}
          <button type="button" className="btn-line" onClick={() => setClientsTry((value) => value + 1)}>
            Retry
          </button>
        </p>
      ) : null}
      {reminder ? (
        <div className="flex items-start justify-between gap-2 rounded-[6px] border border-gold-deep bg-gold-wash px-3 py-2 text-[12px] leading-5 text-ink" role="status">
          <span>{reminder}</span>
          <button type="button" className="inv-filter shrink-0" onClick={() => setReminder('')}>
            Got it
          </button>
        </div>
      ) : null}
      {clientNote ? <p className="text-[12px] leading-4 text-ink">{clientNote}</p> : null}
      {showMatches && query.trim() && !clientsError && matches.length === 0 ? (
        <p className="-mt-2 text-[12px] text-muted">No saved client matches that. Filling the name below saves a new one.</p>
      ) : null}

      <div className="overflow-hidden rounded-[10px] border border-line bg-white">
        <Row
          title="Client"
          required
          value={clientName.trim() || 'Name and number'}
          open={isOpen('client')}
          onToggle={() => toggle('client')}
        >
        {clientId ? (
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[12px] text-muted">A saved client is chosen.</span>
            <button type="button" className="inv-filter" onClick={clearClient}>
              Clear
            </button>
          </div>
        ) : null}

        <div className="admin-grid mt-2">
          <label className="block">
            <span className="admin-label">Name</span>
            <input
              className="admin-input"
              value={clientName}
              onChange={(event) => {
                setClientName(event.target.value)
                setClientId('')
              }}
              placeholder="Chinedu Okafor"
            />
          </label>
          <label className="block">
            <span className="admin-label">Phone</span>
            <input
              className="admin-input"
              value={clientPhone}
              onChange={(event) => setClientPhone(event.target.value)}
              inputMode="tel"
            />
            <span className="mt-1 block text-[12px] leading-4 text-muted">
              Include the country code so WhatsApp can reach the client.
            </span>
            {phoneProblem(clientPhone) ? (
              <span className="mt-1 block text-[12px] leading-4 text-ink">{PHONE_MESSAGE}</span>
            ) : clientId ? null : phoneClash ? (
              <span className="mt-1 block text-[12px] leading-4 text-ink">
                This number belongs to {phoneClash.name}. Use that client?
              </span>
            ) : null}
          </label>
        </div>

        {outstandingKobo > 0 ? (
          <p className="mt-2 rounded-[6px] border border-line bg-cream px-3 py-2 text-[12px] leading-5 text-body">
            Outstanding balance from their other invoices: <strong>{formatNaira(outstandingKobo)}</strong>. It is
            shown for information and is not added to this invoice.
          </p>
        ) : null}

        <button
          type="button"
          className="inv-filter mt-3"
          onClick={() => setShowMore((value) => !value)}
          aria-expanded={showMore}
        >
          {showMore ? 'Hide more about client' : 'More about client'}
        </button>
        {showMore ? (
          <div className="admin-grid mt-2">
            <label className="block">
              <span className="admin-label">Address</span>
              <input
                className="admin-input"
                value={clientAddress}
                onChange={(event) => setClientAddress(event.target.value)}
                placeholder="12 Awolowo Road, Ikoyi"
              />
            </label>
            <label className="block">
              <span className="admin-label">Email</span>
              <input
                className="admin-input"
                value={clientEmail}
                onChange={(event) => setClientEmail(event.target.value)}
                placeholder="name@example.com"
                inputMode="email"
              />
            </label>
            <label className="block">
              <span className="admin-label">Gender</span>
              <select className="admin-input" value={gender} onChange={(event) => setGender(event.target.value)}>
                <option value="">Not said</option>
                {GENDERS.map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="admin-label">How they heard about us</span>
              <select className="admin-input" value={heardAbout} onChange={(event) => setHeardAbout(event.target.value)}>
                <option value="">Not said</option>
                {HEARD_ABOUT.map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="admin-label">Social platform</span>
              <select
                className="admin-input"
                value={socialPlatform}
                onChange={(event) => setSocialPlatform(event.target.value)}
              >
                <option value="">Not said</option>
                {['Instagram', 'Facebook', 'TikTok', 'X', 'WhatsApp', 'Other'].map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="admin-label">Handle</span>
              <input
                className="admin-input"
                value={socialHandle}
                onChange={(event) => setSocialHandle(event.target.value)}
                placeholder="@theirname"
              />
            </label>
            <label className="block inv-line__wide">
              <span className="admin-label">Bio</span>
              <textarea
                className="admin-input"
                rows={3}
                value={bio}
                onChange={(event) => setBio(event.target.value)}
                placeholder="Prefers weekend drop-offs"
              />
            </label>
          </div>
        ) : null}
        </Row>

        <Row
          title="Service lines"
          required
          value={`${expressCount > 0 ? `${expressCount} Express · ` : ''}${formatNaira(priced.subtotalKobo + priced.expressKobo)}`}
          open={isOpen('lines')}
          onToggle={() => toggle('lines')}
        >
        {linesLocked ? (
          <p className="mb-2 text-[12px] leading-5 text-muted">
            {moneyOn
              ? "A payment is confirmed on this invoice, so its lines are fixed. The client's details, the photos, the videos and the links can still be changed."
              : 'This invoice has been sent, so its lines are fixed. You can still sign it below.'}
          </p>
        ) : null}
        <div className="flex flex-col gap-2">
          {lines.map((line, index) => {
            const inCategory = line.category
              ? services.filter((service) => service.category === line.category)
              : services
            return (
              <div key={line.id} className={index > 0 ? 'border-t border-line pt-3' : ''}>
                {lines.length > 1 ? (
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold uppercase tracking-wide text-muted">Item {index + 1}</span>
                    {!linesLocked ? (
                      <button
                        type="button"
                        className="inv-filter"
                        onClick={() => setLines((current) => current.filter((item) => item.id !== line.id))}
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <div>
                  <div className="inv-line">
                    <label className="block">
                      <span className="admin-label">Service category</span>
                      <select
                        className="admin-input"
                        disabled={linesLocked}
                        value={line.category}
                        onChange={(event) => {
                          const category = event.target.value
                          const still = services.some(
                            (service) => service.name === line.service && (!category || service.category === category),
                          )
                          patchLine(line.id, { category, service: still ? line.service : '' })
                        }}
                      >
                        <option value="">{categoryNames.length ? 'Any category' : 'Add a category or service'}</option>
                        {categoryNames.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block">
                      <span className="admin-label">Service</span>
                      <select
                        className="admin-input"
                        disabled={linesLocked}
                        value={line.service}
                        onChange={(event) => chooseService(line.id, event.target.value)}
                      >
                        <option value="">{inCategory.length ? 'Pick a service' : 'Add a service'}</option>
                        {inCategory.map((service) => (
                          <option key={service.id} value={service.name}>
                            {service.name}
                            {service.defaultRateKobo ? ` · ${formatNaira(service.defaultRateKobo)}` : ''}
                          </option>
                        ))}
                        {inCategory.length && !inCategory.some((service) => service.name === line.service) && line.service ? (
                          <option value={line.service}>{line.service}</option>
                        ) : null}
                      </select>
                    </label>

                    <div className="inv-line__wide">
                      <span className="admin-label">Service level</span>
                      <div className="mt-1 flex flex-wrap gap-2">
                        {(['standard', 'express'] as InvoiceSpeed[]).map((choice) => (
                          <button
                            key={choice}
                            type="button"
                            disabled={linesLocked}
                            className={(line.speed ?? 'standard') === choice ? 'btn-dark admin-small' : 'btn-line admin-small'}
                            aria-pressed={(line.speed ?? 'standard') === choice}
                            onClick={() => patchLine(line.id, { speed: choice })}
                          >
                            {choice === 'standard' ? 'Standard' : 'Express'}
                          </button>
                        ))}
                      </div>
                    </div>

                    {line.speed === 'express' ? (
                      <>
                        <label className="block">
                          <span className="admin-label">Express days (optional)</span>
                          <input
                            className="admin-input"
                            disabled={linesLocked}
                            value={line.expressDays === undefined ? '' : String(line.expressDays)}
                            onChange={(event) => {
                              const digits = event.target.value.replace(/[^0-9]/g, '')
                              patchLine(line.id, { expressDays: digits === '' ? undefined : Number(digits) })
                            }}
                            onBlur={() => patchLine(line.id, { expressDays: expressDaysOf(line.expressDays) })}
                            inputMode="numeric"
                            placeholder="1–365"
                          />
                        </label>
                        <label className="block">
                          <span className="admin-label">Express amount (₦, optional)</span>
                          <input
                            className="admin-input"
                            disabled={linesLocked}
                            value={toNaira(line.expressAmountKobo ?? 0)}
                            onChange={(event) => patchLine(line.id, { expressAmountKobo: toKobo(event.target.value) || undefined })}
                            placeholder="0"
                            inputMode="decimal"
                          />
                        </label>
                      </>
                    ) : null}

                    <label className="block inv-line__wide">
                      <span className="admin-label">Item</span>
                      <input
                        className="admin-input"
                        disabled={linesLocked}
                        value={line.item}
                        onChange={(event) => patchLine(line.id, { item: event.target.value })}
                        placeholder={ITEM_PLACEHOLDER}
                      />
                    </label>

                    <label className="block inv-line__wide">
                      <span className="admin-label">Treatment Required</span>
                      <input
                        className="admin-input"
                        disabled={linesLocked}
                        value={line.description}
                        onChange={(event) => patchLine(line.id, { description: event.target.value })}
                        placeholder={DESCRIPTION_PLACEHOLDER}
                      />
                    </label>

                    <label className="block">
                      <span className="admin-label">Quantity</span>
                      <input
                        className="admin-input"
                        disabled={linesLocked}
                        value={line.quantity}
                        onChange={(event) =>
                          patchLine(line.id, { quantity: Number(event.target.value.replace(/[^0-9]/g, '')) || 1 })
                        }
                        inputMode="numeric"
                      />
                    </label>

                    <label className="block">
                      <span className="admin-label">Rate (₦)</span>
                      <input
                        className="admin-input"
                        disabled={linesLocked}
                        value={toNaira(line.rateKobo)}
                        onChange={(event) => patchLine(line.id, { rateKobo: toKobo(event.target.value) })}
                        placeholder="0"
                        inputMode="decimal"
                      />
                    </label>

                    <div className="block">
                      <span className="admin-label">Amount</span>
                      <p className="text-[13px] font-semibold text-ink">{formatNaira(line.amountKobo)}</p>
                    </div>

                    <label className="flex items-center gap-2 self-end">
                      <input
                        type="checkbox"
                        disabled={linesLocked}
                        checked={line.notPaid}
                        onChange={(event) => patchLine(line.id, { notPaid: event.target.checked })}
                      />
                      <span className="text-[12px] text-body">Not paid</span>
                    </label>

                    {mayUpload ? (
                      <div className="inv-line__wide">
                        <Attachments
                          media={mediaFor(line.id)}
                          onChange={(next) => setMedia((current) => ({ ...current, [line.id]: next }))}
                          onError={setError}
                          allowed={mayUpload}
                          label={`Attach image, video or link — line ${index + 1}`}
                        />
                      </div>
                    ) : null}

                  </div>
                </div>
              </div>
            )
          })}
        </div>

        <button
          type="button"
          className="btn-line admin-small mt-3"
          disabled={linesLocked}
          onClick={() => {
            const fresh = emptyLine()
            setLines((current) => [...current, { ...fresh, speed: 'standard' }])
          }}
        >
          <Icon name="plus" size={14} />
          Add a line
        </button>
        </Row>

        <Row
          title="Discount"
          value={`(−) ${formatNaira(toKobo(discount))}`}
          open={isOpen('discount')}
          onToggle={() => toggle('discount')}
        >
          <div className="admin-grid">
            <label className="block">
              <span className="admin-label">Discount (₦, optional)</span>
              <input
                className="admin-input"
                value={discount}
                onChange={(event) => setDiscount(event.target.value)}
                placeholder="0"
                inputMode="decimal"
              />
            </label>
            <label className="block">
              <span className="admin-label">Why (optional)</span>
              <input
                className="admin-input"
                value={discountReason}
                onChange={(event) => setDiscountReason(event.target.value)}
                placeholder="Regular client"
              />
            </label>
          </div>
        </Row>

        <div className="flex items-center justify-between bg-[#1c1c1c] px-4 py-3 text-white">
          <span className="text-[15px] font-semibold">Total</span>
          <span className="text-[15px] font-semibold">{formatNaira(priced.totalKobo)}</span>
        </div>
        <p className="px-4 py-2 text-[12px] leading-5 text-muted">
          Lines {formatNaira(priced.subtotalKobo)}
          {priced.expressKobo > 0
            ? ` · Express service${commonExpressDays(lines) ? ` (${commonExpressDays(lines)} ${commonExpressDays(lines) === 1 ? 'day' : 'days'})` : ''} ${formatNaira(priced.expressKobo)}`
            : ''}
          {toKobo(discount) > 0 ? ` · Discount −${formatNaira(toKobo(discount))}` : ''}
        </p>
        {anyNotPaid ? (
          <div className="mt-2 rounded-[6px] border border-line bg-cream px-3 py-2">
            <label className="block">
              <span className="admin-label">Why are these lines not paid?</span>
              <input
                className="admin-input"
                value={notPaidReason}
                onChange={(event) => setNotPaidReason(event.target.value)}
                placeholder="Work agreed, payment on collection"
              />
            </label>
            <label className="mt-2 flex items-center gap-2">
              <input type="checkbox" checked={notPaidAgreed} onChange={(event) => setNotPaidAgreed(event.target.checked)} />
              <span className="text-[12px] leading-5 text-body">
                The client agreed the rest of the balance stays outstanding.
              </span>
            </label>
          </div>
        ) : null}

        {mayPay ? (
          <Row
            title="Payments"
            value={payment.paid ? formatNaira(typedKobo) : existing && existing.paidKobo > 0 ? formatNaira(existing.paidKobo) : formatNaira(0)}
            open={isOpen('payment')}
            onToggle={() => toggle('payment')}
          >
            <div className="[&>*]:border-0 [&>*]:shadow-none">
              <PaymentCard
          facts={paymentFacts}
          entry={{ ...payment, datePaid: payment.datePaid || todayInput() }}
          invoiceNumber={existing?.number ?? ''}
          onChange={(patch) => {
            setError(null)
            setPayment((current) => ({ ...current, ...patch }))
          }}
          toggleLabel="Paid"
          note={
            payment.paid
              ? existing
                ? 'Saving writes this payment onto the invoice it belongs to, and changes the invoice in the same save.'
                : 'Saving writes the invoice and this payment together, under the one invoice number.'
              : existing
                ? 'Leave this off and the invoice is changed with no payment.'
                : 'Leave this off and the invoice is saved unpaid, with no payment.'
          }
          mismatch={mismatch}
          onConfirmAnyway={() => save(true)}
          onGoBack={() => setMismatch(null)}
        />
            </div>
          </Row>
        ) : null}

        {/* OLD INVOICE AND PICK-UP DATE: two plain rows, closed until tapped. */}
        <Row
          title="Pick-up date"
          value={pickupShown ? formatDateDDMMYYYY(pickupShown) : 'Not set'}
          open={isOpen('pickup')}
          onToggle={() => toggle('pickup')}
        >
          {pickupMoves ? (
            <>
              <p className="mb-2 text-[12px] leading-5 text-muted">
                {existing?.pickupDate
                  ? `Pick-up date now: ${formatDateDDMMYYYY(existing.pickupDate)}. Choose a new date and say why; it is saved with the invoice.`
                  : 'No pick-up date is set yet. Choose one; it is saved with the invoice.'}
              </p>
              <div className="admin-grid">
                <label className="block">
                  <span className="admin-label">{existing?.pickupDate ? 'New pick-up date' : 'Pick-up date'}</span>
                  <input
                    type="date"
                    className="admin-input"
                    value={pickupNew}
                    disabled={!mayMovePickup}
                    onChange={(event) => setPickupNew(event.target.value)}
                  />
                </label>
                {existing?.pickupDate ? (
                  <label className="block">
                    <span className="admin-label">Why it moved</span>
                    <input
                      className="admin-input"
                      value={pickupReason}
                      onChange={(event) => setPickupReason(event.target.value)}
                      placeholder="Client asked for more time"
                    />
                  </label>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <label className="block">
                <span className="admin-label">Pick-up date</span>
                <input
                  type="date"
                  className="admin-input"
                  value={payment.pickupDate ?? ''}
                  onChange={(event) => {
                    setError(null)
                    setPayment((current) => ({ ...current, pickupDate: event.target.value }))
                  }}
                />
              </label>
              <p className="mt-2 text-[12px] leading-5 text-muted">
                {payment.paid
                  ? 'This date is saved with the payment on this invoice.'
                  : 'The pick-up date comes with a payment: record one under Payments and this date is kept with it.'}
              </p>
            </>
          )}
        </Row>
      </div>
      {/* The extras, as chips: each opens its own section below. */}
      <div className="flex flex-wrap gap-2">
        {mayUpload ? chip('attach', 'Attach image, video or link') : null}
        {chip('note', notesTitle)}
        {chip('preview', 'Preview')}
        {maySignForOwner(user) ? chip('sign', 'Signature and Paid stamp') : null}
      </div>

      {mayUpload && isOpen('attach') ? (
        <Panel title="Attach image, video or link" summary="" open onToggle={() => toggle('attach')}>
          <Attachments media={groupMedia} onChange={setGroupMedia} onError={setError} allowed={mayUpload} label="" />
          {existing ? (
            <div className="mt-3">
              <PhotosBox invoiceNo={existing.number} editing />
            </div>
          ) : null}
        </Panel>
      ) : null}
      {!mayUpload && existing ? <PhotosBox invoiceNo={existing.number} editing /> : null}

      {isOpen('note') ? (
        <Panel title={notesTitle} summary="" open onToggle={() => toggle('note')}>
        <div className="admin-grid">
          {offices.length > 1 ? (
            <label className="block">
              <span className="admin-label">Office</span>
              <select
                className="admin-input"
                value={officeId}
                onChange={(event) => {
                  setOfficeId(event.target.value)
                  setOfficePicked(true)
                }}
              >
                {offices.map((office) => (
                  <option key={office.id} value={office.id}>
                    {office.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="block inv-line__wide">
            <span className="admin-label">Please Note</span>
            <textarea
              className="admin-input"
              rows={3}
              value={pleaseNote}
              onChange={(event) => {
                setNoteTouched(true)
                setPleaseNote(event.target.value)
              }}
              placeholder={OWING_NOTE}
            />
          </label>
        </div>
        </Panel>
      ) : null}

      {isOpen('preview') ? (
        <Panel title="Preview" summary="" open onToggle={() => toggle('preview')}>
        <InvoiceCard
          businessName={officeName}
          number={existing ? existing.number : ''}
          hideNumber={!existing}
          note={pleaseNote}
          date={issuedAt ? new Date(`${issuedAt}T09:00:00Z`).toISOString() : ''}
          clientName={clientName}
          clientPhone={clientPhone}
          lines={lines.map((line) => ({
            serial: line.serial,
            service: line.service,
            item: line.item,
            quantity: line.quantity,
            rateKobo: line.rateKobo,
            amountKobo: line.amountKobo,
            notPaid: line.notPaid,
            express:
              line.speed === 'express'
                ? `Express${line.expressDays ? ` · ${line.expressDays} ${line.expressDays === 1 ? 'day' : 'days'}` : ''}${(line.expressAmountKobo ?? 0) > 0 ? ` · ${formatNaira(line.expressAmountKobo ?? 0)}` : ''}`
                : undefined,
          }))}
          totalKobo={priced.totalKobo}
          filled={Boolean(clientName.trim())}
        />
        </Panel>
      ) : null}

      {/* SIGNATURE AND PAID STAMP: owner and admin only, never drawn for an office user. The body
          stays mounted while it is closed, so a drawing is never lost by closing it. */}
      {maySignForOwner(user) ? (
        <section className="app-card" style={isOpen('sign') ? undefined : { display: 'none' }}>
          <h3 className="text-[15px] font-semibold text-ink">Signature and Paid stamp</h3>
          <div className="mt-3 border-t border-line pt-3">
            {existing ? (
              <OwnerSignatureCard ref={signatureRef} invoiceId={existing.id} user={user} />
            ) : (
              <OwnerSignatureCard ref={signatureRef} invoiceId="" draft user={user} />
            )}
          </div>
        </section>
      ) : null}

      {error ? (
        <p className="rounded-[6px] border border-danger bg-cream px-3 py-2 text-[13px] leading-5 text-ink">{error}</p>
      ) : null}

      {/* Save, pinned to the bottom. It works whichever cards are open or empty: anything missing
          opens its own card and says what it is. */}
      <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t border-line bg-paper px-1 py-2">
        <div>
          <p className="text-[11px] uppercase tracking-wide text-muted">Total</p>
          <p className="text-[15px] font-semibold text-ink">{formatNaira(priced.totalKobo)}</p>
        </div>
        <button type="button" className="btn-dark" onClick={() => save()} disabled={busy}>
          <Icon name="check" size={15} />
          {busy ? 'Saving…' : existing ? 'Save changes' : 'Save invoice'}
        </button>
      </div>
    </div>
  )
}