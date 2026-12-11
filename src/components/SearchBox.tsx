/**
 * ITEM 8 — ONE SEARCH BOX, USED BY EVERY SECTION BUT SETTINGS.
 *
 * The box is deliberately the plainest component in the app, because the hard part of searching a
 * list is not the typing: it is not losing what was typed. So this component owns no list, holds no
 * state of its own and is never given a `key`. The section keeps the text in its own state, filters
 * its own rows on every keystroke (no Enter, no button, no reload) and passes the count back in
 * here to be shown under the box:
 *
 *   "4 results"  while something is typed,  "No match"  when nothing does.
 *
 * The magnifier sits on the left, a small × appears on the right as soon as there is text, and the
 * whole thing is full width, rounded, and sits directly under the page title — under the sub-account
 * selector where a section has one — above the list it filters.
 */
import { Icon } from './Icon'

interface Props {
  value: string
  onChange: (next: string) => void
  /** "Search invoices", "Search clients", "Search assigned", "Search pickup", "Search demurrage"… */
  placeholder: string
  /** How many rows matched. Leave it out on a section that does not count rows. */
  count?: number
  /** What one row is, for the count line: "result" (the default) or something like "staff". */
  noun?: string
  className?: string
}

export function SearchBox({ value, onChange, placeholder, count, noun = 'result', className }: Props) {
  const typed = value.trim().length > 0
  const label =
    count === undefined
      ? ''
      : count === 0
        ? 'No match'
        : `${count} ${noun}${count === 1 ? '' : 's'}`

  return (
    <div className={className ? `w-full ${className}` : 'w-full'}>
      <div className="inv-search w-full">
        <Icon name="search" size={15} className="text-muted" />
        <span className="sr-only">{placeholder}</span>
        <input
          type="search"
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
        {typed ? (
          <button
            type="button"
            className="inv-search__clear"
            aria-label="Clear the search"
            onClick={() => onChange('')}
          >
            <Icon name="close" size={13} />
          </button>
        ) : null}
      </div>
      {label ? (
        <p className="mt-1 pl-1 text-[12px] leading-5 text-muted" aria-live="polite">
          {label}
        </p>
      ) : null}
    </div>
  )
}
