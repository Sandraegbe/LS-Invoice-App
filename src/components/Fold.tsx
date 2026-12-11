/**
 * A thin bar that opens and closes whatever sits under it (goes in src\components).
 *
 * Closed, it is one line with the title and "Open". Open, it shows the children and the same bar
 * now reads "Close", so a card can always be put away without typing anything.
 */
import { useEffect, useState, type ReactNode } from 'react'

export function Fold({
  title,
  hint = '',
  forceOpen = false,
  keepMounted = false,
  children,
}: {
  title: string
  hint?: string
  /** Opens the bar when it turns true, for example when a saved draft is brought back. */
  forceOpen?: boolean
  /** Keeps the content running while the bar is closed, only hidden. */
  keepMounted?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (forceOpen) setOpen(true)
  }, [forceOpen])
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 rounded-[8px] border border-line bg-white px-3 py-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="min-w-0">
          <span className="block text-[14px] font-semibold text-ink">{title}</span>
          {hint ? <span className="block truncate text-[12px] text-muted">{hint}</span> : null}
        </span>
        <span className="shrink-0 text-[12px] text-muted">{open ? 'Close' : 'Open'}</span>
      </button>
      {keepMounted ? <div hidden={!open}>{children}</div> : open ? children : null}
    </div>
  )
}