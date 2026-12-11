import { useMemo } from 'react'

/** The year and month picker the Invoices section uses: arrows either side of one drop-down. */
export function periodKey(day: string): string {
  const when = day ? new Date(day) : null
  if (!when || Number.isNaN(when.getTime())) return ''
  return `${when.getFullYear()}-${String(when.getMonth()).padStart(2, '0')}`
}

/** True when the day falls inside the chosen period ('all', 'y:2026' or 'm:2026-11'). */
export function inPeriod(day: string, value: string): boolean {
  if (value === 'all') return true
  const key = periodKey(day)
  if (!key) return false
  return value.startsWith('y:') ? key.startsWith(`${value.slice(2)}-`) : key === value.slice(2)
}

/** True when the day is within the last number of days. */
export function isRecent(day: string, days: number): boolean {
  const when = day ? new Date(day) : null
  if (!when || Number.isNaN(when.getTime())) return true
  return Date.now() - when.getTime() <= days * 86400000
}

interface PeriodPickerProps {
  value: string
  onChange: (value: string) => void
  /** The day of every record the list could show, so only years and months that exist are offered. */
  days: string[]
}

export function PeriodPicker({ value, onChange, days }: PeriodPickerProps) {
  const years = useMemo(() => {
    const keys = Array.from(new Set(days.map(periodKey).filter(Boolean))).sort().reverse()
    const out: { year: string; months: { value: string; label: string }[] }[] = []
    for (const key of keys) {
      const year = key.slice(0, 4)
      let entry = out.find((item) => item.year === year)
      if (!entry) {
        entry = { year, months: [] }
        out.push(entry)
      }
      const label = `${new Date(Number(year), Number(key.slice(5)), 1).toLocaleString('en-GB', { month: 'short' })} ${year}`
      entry.months.push({ value: `m:${key}`, label })
    }
    return out
  }, [days])
  const flat = useMemo(
    () => ['all', ...years.flatMap((entry) => [`y:${entry.year}`, ...entry.months.map((month) => month.value)])],
    [years],
  )
  const active = flat.includes(value) ? value : 'all'
  return (
    <div className="flex items-center justify-center gap-2">
      <button
        type="button"
        className="inv-filter"
        aria-label="Earlier month"
        disabled={flat.indexOf(active) >= flat.length - 1}
        onClick={() => onChange(flat[flat.indexOf(active) + 1])}
      >
        ‹
      </button>
      <select
        className="admin-input w-auto max-w-[170px]"
        value={active}
        onChange={(event) => onChange(event.target.value)}
        aria-label="Year and month"
      >
        <option value="all">All dates</option>
        {years.map((entry) => (
          <optgroup key={entry.year} label={entry.year}>
            <option value={`y:${entry.year}`}>All of {entry.year}</option>
            {entry.months.map((month) => (
              <option key={month.value} value={month.value}>
                {month.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <button
        type="button"
        className="inv-filter"
        aria-label="Later month"
        disabled={flat.indexOf(active) <= 0}
        onClick={() => onChange(flat[flat.indexOf(active) - 1])}
      >
        ›
      </button>
    </div>
  )
}
