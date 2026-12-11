/** Turns rows into CSV text that Excel opens correctly, and CSV text back into rows. */

const needsQuotes = /[",\r\n]/

function cell(value: string | number | boolean | undefined): string {
  const text = value === undefined ? '' : String(value)
  return needsQuotes.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(head: string[], rows: (string | number | boolean | undefined)[][]): string {
  return [head, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')
}

/** Saves CSV text as a file; the leading mark lets Excel read names with accents and the naira sign. */
export function downloadCsv(fileName: string, text: string): void {
  const blob = new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}

/** Reads CSV text, with quoted cells, doubled quotes and line breaks inside cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let current = ''
  let quoted = false
  const input = text.replace(/^﻿/, '')
  for (let index = 0; index < input.length; index += 1) {
    const letter = input[index]
    if (quoted) {
      if (letter === '"' && input[index + 1] === '"') {
        current += '"'
        index += 1
      } else if (letter === '"') quoted = false
      else current += letter
    } else if (letter === '"') quoted = true
    else if (letter === ',' || letter === ';') {
      row.push(current)
      current = ''
    } else if (letter === '\n' || letter === '\r') {
      if (letter === '\r' && input[index + 1] === '\n') index += 1
      row.push(current)
      current = ''
      if (row.some((value) => value.trim() !== '')) rows.push(row)
      row = []
    } else current += letter
  }
  row.push(current)
  if (row.some((value) => value.trim() !== '')) rows.push(row)
  return rows
}
