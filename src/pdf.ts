import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { extractRegions } from './regions'
GlobalWorkerOptions.workerSrc = worker

export async function readPdf(file: File) {
  if (!/\.pdf$/i.test(file.name) || (file.type && file.type !== 'application/pdf') || file.size > 25 * 1024 * 1024)
    throw new Error('Selecione um PDF de até 25 MB.')
  const bytes = await file.arrayBuffer()
  if (!new TextDecoder().decode(bytes.slice(0, 5)).startsWith('%PDF-')) throw new Error('Arquivo PDF inválido.')
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('')
  const task = getDocument({data: bytes, isEvalSupported: false})
  const rows = []
  try {
    const document = await task.promise
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number)
      rows.push(...extractRegions((await page.getTextContent()).items, number))
    }
  } finally { await task.destroy() }
  return {file, hash, rows}
}
