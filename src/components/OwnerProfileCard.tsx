/**
 * SETTINGS: THE OWNER'S SIGNATURE (goes in src\components).
 *
 * The owner or an admin signs here once. The drawing is kept in the database and is put on every
 * invoice raised afterwards, by any office. Invoices already raised are not changed.
 */
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { SignedInUser } from '../data/auth'
import { readOwnerProfile, writeOwnerProfile } from '../data/ownerProfile'

const PAD_W = 1400
const PAD_H = 400
const PEN = 4
const INK = '#0b0b0b'

interface Point {
  x: number
  y: number
}

function paint(context: CanvasRenderingContext2D, stroke: Point[]): void {
  if (stroke.length === 0) return
  context.strokeStyle = INK
  context.fillStyle = INK
  context.lineWidth = PEN
  context.lineCap = 'round'
  context.lineJoin = 'round'
  if (stroke.length === 1) {
    context.beginPath()
    context.arc(stroke[0].x, stroke[0].y, PEN / 2, 0, Math.PI * 2)
    context.fill()
    return
  }
  context.beginPath()
  context.moveTo(stroke[0].x, stroke[0].y)
  for (let index = 1; index < stroke.length; index += 1) {
    const before = stroke[index - 1]
    const here = stroke[index]
    context.quadraticCurveTo(before.x, before.y, (before.x + here.x) / 2, (before.y + here.y) / 2)
  }
  const last = stroke[stroke.length - 1]
  context.lineTo(last.x, last.y)
  context.stroke()
}

export function OwnerProfileCard({ user }: { user: SignedInUser }) {
  const [saved, setSaved] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const [count, setCount] = useState(0)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const strokes = useRef<Point[][]>([])
  const penDown = useRef(false)

  useEffect(() => {
    let live = true
    void readOwnerProfile(user.orgId).then((found) => {
      if (!live) return
      setSaved(found?.signatureDataUrl ?? '')
      setLoaded(true)
    })
    return () => {
      live = false
    }
  }, [user.orgId])

  const showPad = loaded && (drawing || !saved)

  function pointIn(event: PointerEvent<HTMLCanvasElement>): Point {
    const box = event.currentTarget.getBoundingClientRect()
    const x = box.width > 0 ? ((event.clientX - box.left) / box.width) * PAD_W : 0
    const y = box.height > 0 ? ((event.clientY - box.top) / box.height) * PAD_H : 0
    return { x: Math.max(0, Math.min(PAD_W, x)), y: Math.max(0, Math.min(PAD_H, y)) }
  }

  function redraw() {
    const context = canvasRef.current?.getContext('2d')
    if (!context) return
    context.clearRect(0, 0, PAD_W, PAD_H)
    for (const stroke of strokes.current) paint(context, stroke)
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (busy) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    penDown.current = true
    setError('')
    setNote('')
    strokes.current = [...strokes.current, [pointIn(event)]]
    setCount(strokes.current.length)
    redraw()
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (!penDown.current) return
    event.preventDefault()
    const stroke = strokes.current[strokes.current.length - 1]
    if (!stroke) return
    const point = pointIn(event)
    const previous = stroke[stroke.length - 1]
    if (previous && Math.abs(point.x - previous.x) + Math.abs(point.y - previous.y) < 2) return
    stroke.push(point)
    redraw()
  }

  function end(event: PointerEvent<HTMLCanvasElement>) {
    if (!penDown.current) return
    penDown.current = false
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  function undo() {
    strokes.current = strokes.current.slice(0, -1)
    setCount(strokes.current.length)
    redraw()
  }

  function clear() {
    strokes.current = []
    setCount(0)
    redraw()
  }

  async function save() {
    if (busy || strokes.current.length === 0) return
    const out = document.createElement('canvas')
    out.width = PAD_W
    out.height = PAD_H
    const context = out.getContext('2d')
    if (!context) return
    for (const stroke of strokes.current) paint(context, stroke)
    const dataUrl = out.toDataURL('image/png')
    if (dataUrl.length > 250 * 1024) {
      setError('That drawing is too large. Clear the pad and sign again.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await writeOwnerProfile(user.orgId, {
        signatureDataUrl: dataUrl,
        signatoryName: user.name || '',
        signedByEmail: user.email.toLowerCase(),
      })
      setSaved(dataUrl)
      strokes.current = []
      setCount(0)
      setDrawing(false)
      setNote('Signature saved. Every invoice raised from now on carries it.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The signature could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (busy) return
    if (!window.confirm('Delete the saved signature? New invoices will go out without it.')) return
    setBusy(true)
    setError('')
    try {
      await writeOwnerProfile(user.orgId, { signatureDataUrl: '', signatoryName: '', signedByEmail: '' })
      setSaved('')
      setNote('Signature deleted.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The signature could not be deleted.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-4 border-t border-line pt-3">
      <h3 className="text-[14px] font-semibold text-ink">Owner signature</h3>
      <p className="mt-1 text-[13px] leading-5 text-body">
        Sign once here. It is put on every invoice any office raises from now on, on the Authorised Signatory line.
        Invoices already raised are not changed.
      </p>

      {!loaded ? <p className="mt-3 text-[12px] text-muted">Reading…</p> : null}

      {showPad ? (
        <div className="mt-3 space-y-2">
          <div className="relative w-full">
            <canvas
              ref={canvasRef}
              width={PAD_W}
              height={PAD_H}
              aria-label="Signature pad"
              className="block w-full rounded-[6px] border border-line bg-white"
              style={{ aspectRatio: `${PAD_W} / ${PAD_H}`, touchAction: 'none' }}
              onPointerDown={start}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={end}
              onPointerLeave={end}
            />
            {count === 0 ? (
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[13px] text-muted">
                Sign here
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-line admin-small" onClick={undo} disabled={busy || count === 0}>
              Undo last stroke
            </button>
            <button type="button" className="btn-line admin-small" onClick={clear} disabled={busy || count === 0}>
              Clear
            </button>
            <button type="button" className="btn-dark admin-small" onClick={() => void save()} disabled={busy || count === 0}>
              {busy ? 'Saving…' : 'Save signature'}
            </button>
            {saved ? (
              <button
                type="button"
                className="btn-line admin-small"
                disabled={busy}
                onClick={() => {
                  clear()
                  setDrawing(false)
                }}
              >
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {loaded && !showPad && saved ? (
        <div className="mt-3 space-y-3">
          <div className="owner-sign">
            <img className="owner-sign__image" src={saved} alt="The saved signature" />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-line admin-small"
              disabled={busy}
              onClick={() => {
                clear()
                setDrawing(true)
              }}
            >
              Sign again
            </button>
            <button type="button" className="btn-line admin-small" disabled={busy} onClick={() => void remove()}>
              Delete signature
            </button>
          </div>
        </div>
      ) : null}

      {note ? <p className="mt-2 text-[12px] leading-5 text-gold-deep">{note}</p> : null}
      {error ? <p className="form-error mt-2">{error}</p> : null}
    </div>
  )
}
