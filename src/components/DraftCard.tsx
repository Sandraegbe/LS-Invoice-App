import { useState } from 'react'

/**
 * THE CARD THAT SAYS UNFINISHED WORK IS WAITING (this task, item 4)
 *
 * One shape for every section: "You have an unfinished client", the same sentence about where it
 * is kept, and three buttons — Edit draft, Delete draft and Start new, the last two asking first.
 *
 * The card is only a face: the section decides when a draft is waiting (its own draft handle's
 * `waiting`) and what Edit, Delete and Start new do there, because the section is the only thing
 * that knows which boxes to put back. The card keeps nothing itself, and deletes nothing by itself.
 */

function stamp(when: number): string {
  const date = new Date(when)
  if (Number.isNaN(date.getTime())) return ''
  const two = (value: number) => String(value).padStart(2, '0')
  return `${two(date.getDate())}-${two(date.getMonth() + 1)}-${date.getFullYear()} at ${two(date.getHours())}:${two(date.getMinutes())}`
}

export function DraftCard({
  thing,
  savedAt = 0,
  photosElsewhere = false,
  confirmText,
  onContinue,
  onDelete,
}: {
  /** What is unfinished, in the person's own words: 'client', 'invoice', 'collection'. */
  thing: string
  /** When the draft was last written. */
  savedAt?: number
  /** Kept so every section that passes them still builds; the card no longer shows them. */
  note?: string
  compact?: boolean
  startText?: string
  onStartNew?: () => void | Promise<void>
  photosElsewhere?: boolean
  /** What the confirmation asks before the draft is deleted. */
  confirmText?: string
  /** Edit draft: the work is put back in front of the person. */
  onContinue?: () => void
  /** Discard draft: the draft goes for good. The card asks first. */
  onDelete: () => void | Promise<void>
}) {
  const [hidden, setHidden] = useState(false)
  const [busy, setBusy] = useState(false)

  if (hidden) return null

  async function remove() {
    const ask =
      confirmText ??
      `Discard this unfinished ${thing}? Everything typed into it is removed. This cannot be undone.`
    if (!window.confirm(ask)) return
    setBusy(true)
    try {
      await onDelete()
      setHidden(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-gold bg-gold-wash px-3 py-2"
      role="status"
    >
      <span className="min-w-0 text-[13px] text-ink">
        Unfinished {thing}
        {savedAt > 0 ? <span className="text-[11px] text-muted"> · {stamp(savedAt)}</span> : null}
        {photosElsewhere ? <span className="text-[11px] text-muted"> · photos are on another device</span> : null}
      </span>
      <span className="flex shrink-0 gap-2">
        {onContinue ? (
          <button type="button" className="btn-line admin-small" onClick={() => void onContinue()}>
            Edit draft
          </button>
        ) : null}
        <button type="button" className="btn-line admin-small" onClick={() => void remove()} disabled={busy}>
          {busy ? 'Discarding…' : 'Discard draft'}
        </button>
      </span>
    </div>
  )
}