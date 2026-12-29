import { useEffect, useId, useRef, useState } from 'react'
import { sheetsExportTsv, sheetsHeaders, sheetsMuscleHeaders, sheetsRows } from './sheets-export'
import type { Session } from './workouts'

interface Props {
  session: Session
  day: string
}

export function GoogleSheetsExport({ session, day }: Props) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return <div className="sheets-export">
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
      Export to Google Sheets
    </button>
    <div id={id} hidden={!open}>{open && <SheetsPreview rows={sheetsRows(session, day)} />}</div>
  </div>
}

type CopyFeedback =
  | { state: 'copying' }
  | { state: 'copied'; withHeaders: boolean }
  | { state: 'failed'; tsv: string }

function useSheetsClipboard() {
  const [feedback, setFeedback] = useState<CopyFeedback>()
  const copying = feedback?.state === 'copying'

  async function copy(rows: readonly (readonly string[])[], withHeaders = false) {
    if (copying) return
    const tsv = sheetsExportTsv(rows, withHeaders)
    setFeedback({ state: 'copying' })
    try {
      await navigator.clipboard.writeText(tsv)
      setFeedback({ state: 'copied', withHeaders })
    } catch {
      setFeedback({ state: 'failed', tsv })
    }
  }

  return { feedback, copying, copy }
}

function SheetsCopyFeedback({ feedback, focusOnFailure }: { feedback?: CopyFeedback; focusOnFailure?: boolean }) {
  const fallback = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (focusOnFailure && feedback?.state === 'failed') fallback.current?.focus()
  }, [feedback, focusOnFailure])
  return <>
    <div role="status">
      {feedback?.state === 'copying' && 'Copying to clipboard…'}
      {feedback?.state === 'copied' && (feedback.withHeaders ? 'Rows and headers copied.' : 'Rows copied.')}
    </div>
    {feedback?.state === 'failed' && <>
      <p role="alert">Could not copy to the clipboard. Select and copy the TSV below.</p>
      <label>TSV to copy manually<textarea ref={fallback} readOnly rows={4} value={feedback.tsv} onFocus={event => event.currentTarget.select()} /></label>
    </>}
  </>
}

export function CopySessionForSheets({ session, day, describedBy }: Props & { describedBy: string }) {
  const { feedback, copying, copy } = useSheetsClipboard()
  const empty = session.exercises.length === 0
  function copySession() {
    const rows = sheetsRows(session, day)
    // Keep the original history clipboard width when the session has no instruction column to copy.
    void copy(rows.some(row => row[sheetsMuscleHeaders.length]) ? rows : rows.map(row => row.slice(0, sheetsMuscleHeaders.length)))
  }
  return <>
    <button type="button" className="history-copy" aria-describedby={describedBy} aria-disabled={copying || undefined}
      disabled={empty} onClick={copySession}>Copy for Sheets</button>
    <div className="history-copy-feedback">
      <SheetsCopyFeedback feedback={feedback} />
      {empty && <p>No exercises to export.</p>}
    </div>
  </>
}

export function SheetsPreview({ rows, description }: { rows: readonly (readonly string[])[]; description?: string }) {
  const { feedback, copying, copy } = useSheetsClipboard()
  const heading = useId()

  return <section className="sheets-preview" aria-labelledby={heading}>
    <h3 id={heading}>Google Sheets preview</h3>
    {description && <p>{description}</p>}
    <p>Use Copy With Headers for a new sheet. Before using Copy Rows in an existing sheet, add Muscle Targets and Exercise Instructions after Coach Notes.</p>
    <div className="actions">
      <button type="button" className="primary" disabled={copying || rows.length === 0} onClick={() => void copy(rows)}>Copy Rows</button>
      <button type="button" disabled={copying} onClick={() => void copy(rows, true)}>Copy With Headers</button>
    </div>
    <SheetsCopyFeedback feedback={feedback} focusOnFailure />
    {rows.length === 0 && <p>No exercises to export.</p>}
    <div className="sheets-table" role="region" aria-label="Export columns and rows" tabIndex={0}>
      <table aria-labelledby={heading}>
        <thead><tr>{sheetsHeaders.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>
          {row.map((value, column) => <td key={column}>{value}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </section>
}
