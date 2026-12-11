import { useState } from 'react'
import { readSeal, writeSeal, sealSvg, sealDay, type SealConfig, type SealCentre, type SealDate } from '../data/seal'

/** Settings: the organisation's round stamp. It goes on every staff work list by itself. */
export function SealCard() {
  const [seal, setSeal] = useState<SealConfig>(() => readSeal())

  function change(patch: Partial<SealConfig>) {
    const next = { ...seal, ...patch }
    setSeal(next)
    writeSeal(next)
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-center" dangerouslySetInnerHTML={{ __html: sealSvg(seal, sealDay(seal), 180) }} />
      <label className="block text-[13px]">
        Written round the stamp
        <input
          className="admin-input mt-1 w-full"
          value={seal.top}
          maxLength={40}
          placeholder="Leather Spa Co Ltd Nigeria"
          onChange={(event) => change({ top: event.target.value })}
        />
      </label>
      <label className="block text-[13px]">
        Inside the stamp
        <select
          className="admin-input mt-1 w-full"
          value={seal.centre}
          onChange={(event) => change({ centre: event.target.value as SealCentre })}
        >
          <option value="signature">Signature</option>
          <option value="logo">Logo</option>
          <option value="none">Nothing</option>
        </select>
      </label>
      <label className="block text-[13px]">
        Date on the stamp
        <select
          className="admin-input mt-1 w-full"
          value={seal.dateFrom}
          onChange={(event) => change({ dateFrom: event.target.value as SealDate })}
        >
          <option value="assigned">Day the staff was given the item</option>
          <option value="today">Today</option>
          <option value="typed">A date I choose</option>
          <option value="none">No date</option>
        </select>
      </label>
      {seal.dateFrom === 'typed' ? (
        <input
          type="date"
          className="admin-input w-full"
          value={seal.typedDate}
          onChange={(event) => change({ typedDate: event.target.value })}
        />
      ) : null}
      <label className="flex items-center gap-2 text-[13px]">
        Colour
        <input type="color" value={seal.color} onChange={(event) => change({ color: event.target.value })} />
      </label>
    </div>
  )
}
