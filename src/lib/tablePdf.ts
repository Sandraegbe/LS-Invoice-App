/**
 * A TABLE ON A4, MADE IN THE BROWSER.
 *
 * Each page is drawn on a canvas, saved as a picture and wrapped in a small PDF, so no library and
 * no server is needed. The result is a real table that looks the same in WhatsApp, in an email and
 * on a printer.
 */

export interface TableColumn {
  head: string
  /** The share of the page width this column takes; the shares add up to 1. */
  share: number
  center?: boolean
}

export interface TablePdfInput {
  businessName: string
  title: string
  subtitle: string
  columns: TableColumn[]
  rows: string[][]
  /** A second, smaller line under a row's description, for example the unpaid-item note. */
  notes?: string[]
  /** An SVG string, drawn bottom right of the last page (the round stamp). */
  seal?: string
}

const WIDTH = 1654
const HEIGHT = 2339
const MARGIN = 80
const BODY = 25
const SMALL = 20

function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const test = line ? `${line} ${word}` : word
    if (context.measureText(test).width <= maxWidth || !line) line = test
    else {
      lines.push(line)
      line = word
    }
  }
  if (line) lines.push(line)
  return lines.length ? lines : ['']
}

async function sealImage(svg: string): Promise<HTMLImageElement | null> {
  try {
    const image = new Image()
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    await image.decode()
    return image
  } catch {
    return null
  }
}

function canvasBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) return reject(new Error('The page could not be drawn.'))
        void blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)))
      },
      'image/jpeg',
      0.92,
    )
  })
}

/** Wraps the page pictures in a PDF, one A4 sheet each. */
function pdfFromJpegs(pages: Uint8Array[]): Blob {
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []
  const offsets: number[] = []
  let length = 0
  const push = (part: Uint8Array | string) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part
    chunks.push(bytes)
    length += bytes.length
  }
  const object = (number: number, body: () => void) => {
    offsets[number] = length
    push(`${number} 0 obj\n`)
    body()
    push('\nendobj\n')
  }
  push('%PDF-1.4\n')
  const count = pages.length
  object(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'))
  object(2, () =>
    push(`<< /Type /Pages /Count ${count} /Kids [${pages.map((_, index) => `${3 + index * 3} 0 R`).join(' ')}] >>`),
  )
  pages.forEach((jpeg, index) => {
    const page = 3 + index * 3
    object(page, () =>
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 ${page + 2} 0 R >> >> /Contents ${page + 1} 0 R >>`,
      ),
    )
    const drawing = 'q 595 0 0 842 0 0 cm /Im0 Do Q'
    object(page + 1, () => push(`<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`))
    object(page + 2, () => {
      push(
        `<< /Type /XObject /Subtype /Image /Width ${WIDTH} /Height ${HEIGHT} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      )
      push(jpeg)
      push('\nendstream')
    })
  })
  const total = 3 + count * 3
  const xref = length
  push(`xref\n0 ${total}\n0000000000 65535 f \n`)
  for (let number = 1; number < total; number += 1) push(`${String(offsets[number]).padStart(10, '0')} 00000 n \n`)
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`)
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' })
}

export async function buildTablePdf(input: TablePdfInput): Promise<Blob> {
  const usable = WIDTH - MARGIN * 2
  const columnX: number[] = []
  let cursor = MARGIN
  for (const column of input.columns) {
    columnX.push(cursor)
    cursor += usable * column.share
  }
  const widthOf = (index: number) => usable * input.columns[index].share - 16

  const measure = document.createElement('canvas').getContext('2d')!
  measure.font = `${BODY}px Arial, sans-serif`

  /** Every row, wrapped, with its height worked out before any page is drawn. */
  const laid = input.rows.map((cells, index) => {
    const wrapped = cells.map((cell, column) => wrapText(measure, cell, widthOf(column)))
    const note = input.notes?.[index] ?? ''
    const lines = Math.max(...wrapped.map((part) => part.length))
    return { wrapped, note, height: lines * 32 + (note ? 28 : 0) + 18 }
  })

  const pageRows: (typeof laid)[] = [[]]
  let used = 0
  const bodyTop = MARGIN + 190
  const limit = HEIGHT - MARGIN - 80
  for (const row of laid) {
    if (bodyTop + used + row.height > limit && pageRows[pageRows.length - 1].length > 0) {
      pageRows.push([])
      used = 0
    }
    pageRows[pageRows.length - 1].push(row)
    used += row.height
  }

  const seal = input.seal ? await sealImage(input.seal) : null
  const jpegs: Uint8Array[] = []

  for (let pageIndex = 0; pageIndex < pageRows.length; pageIndex += 1) {
    const canvas = document.createElement('canvas')
    canvas.width = WIDTH
    canvas.height = HEIGHT
    const context = canvas.getContext('2d')!
    context.fillStyle = '#fff'
    context.fillRect(0, 0, WIDTH, HEIGHT)
    context.fillStyle = '#111'
    context.textBaseline = 'alphabetic'
    context.font = 'bold 44px Arial, sans-serif'
    context.fillText(input.businessName, MARGIN, MARGIN + 44)
    context.font = 'bold 32px Arial, sans-serif'
    context.fillText(input.title, MARGIN, MARGIN + 92)
    context.fillStyle = '#555'
    context.font = `${BODY}px Arial, sans-serif`
    context.fillText(input.subtitle, MARGIN, MARGIN + 130)

    let y = bodyTop
    context.fillStyle = '#e9e9e9'
    context.fillRect(MARGIN, y - 34, usable, 52)
    context.fillStyle = '#111'
    context.font = `bold ${SMALL + 2}px Arial, sans-serif`
    input.columns.forEach((column, index) => {
      context.textAlign = column.center ? 'center' : 'left'
      context.fillText(column.head, column.center ? columnX[index] + widthOf(index) / 2 : columnX[index] + 8, y)
    })
    context.textAlign = 'left'
    y += 28

    for (const row of pageRows[pageIndex]) {
      context.font = `${BODY}px Arial, sans-serif`
      context.fillStyle = '#111'
      row.wrapped.forEach((parts, column) => {
        const center = input.columns[column].center
        context.textAlign = center ? 'center' : 'left'
        parts.forEach((line, lineIndex) => {
          context.fillText(line, center ? columnX[column] + widthOf(column) / 2 : columnX[column] + 8, y + 24 + lineIndex * 32)
        })
      })
      context.textAlign = 'left'
      if (row.note) {
        const lines = Math.max(...row.wrapped.map((part) => part.length))
        context.font = `${SMALL}px Arial, sans-serif`
        context.fillStyle = '#555'
        context.fillText(row.note, columnX[3] + 8, y + 24 + lines * 32 - 4)
      }
      y += row.height
      context.strokeStyle = '#bbb'
      context.lineWidth = 1.5
      context.beginPath()
      context.moveTo(MARGIN, y)
      context.lineTo(WIDTH - MARGIN, y)
      context.stroke()
    }

    context.fillStyle = '#777'
    context.font = `${SMALL}px Arial, sans-serif`
    context.textAlign = 'center'
    context.fillText(`Page ${pageIndex + 1} of ${pageRows.length}`, WIDTH / 2, HEIGHT - MARGIN / 2)
    context.textAlign = 'left'
    if (seal && pageIndex === pageRows.length - 1) {
      const size = 300
      const room = HEIGHT - MARGIN - 60 - y
      const top = room > size + 40 ? y + 40 : HEIGHT - MARGIN - 60 - size
      context.drawImage(seal, WIDTH - MARGIN - size, top, size, size)
    }
    jpegs.push(await canvasBytes(canvas))
  }
  return pdfFromJpegs(jpegs)
}

/** Hands the file to the phone's share sheet (WhatsApp, Drive, Print); on a computer it is saved instead. */
export async function shareOrSavePdf(blob: Blob, fileName: string, title: string): Promise<'shared' | 'saved'> {
  const file = new File([blob], fileName, { type: 'application/pdf' })
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title })
      return 'shared'
    }
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') return 'shared'
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
  return 'saved'
}

/** Prints an HTML sheet through the device's own print window: printers on a computer, the phone's print service on a phone. */
export function printHtml(fullHtml: string): void {
  const parsed = new DOMParser().parseFromString(fullHtml, 'text/html')
  const holder = document.createElement('div')
  holder.id = 'print-sheet'
  holder.innerHTML = parsed.body.innerHTML
  const style = document.createElement('style')
  style.textContent = `${parsed.querySelector('style')?.textContent ?? ''}
@media screen { #print-sheet { display: none } }
@media print { body > *:not(#print-sheet) { display: none !important } #print-sheet { display: block } }`
  document.head.appendChild(style)
  document.body.appendChild(holder)
  const clean = () => {
    holder.remove()
    style.remove()
    window.removeEventListener('afterprint', clean)
  }
  window.addEventListener('afterprint', clean)
  window.setTimeout(() => window.print(), 80)
  window.setTimeout(clean, 120000)
}
