import { useEffect, useId, useRef, useState } from 'react'
import { SheetsPreview } from './GoogleSheetsExport'
import { readTrainingReport } from './training-report-store'
import type { ReportPeriod, TrainingReport } from './training-report'

interface Props {
  date: string
  personId: string
  openDatabase: () => Promise<IDBDatabase>
  disabled: boolean
  weekAvailable: boolean
}

export function TrainingReportExport({ date, personId, openDatabase, disabled, weekAvailable }: Props) {
  const [period, setPeriod] = useState<ReportPeriod>()
  return <>
    <div className="actions report-triggers" role="group" aria-label="Export training report">
      <button type="button" aria-haspopup="dialog" disabled={disabled} onClick={() => setPeriod('day')}>Export Day</button>
      <button type="button" aria-haspopup="dialog" disabled={disabled || !weekAvailable} onClick={() => setPeriod('week')}>Export Week</button>
    </div>
    {period && <ReportDialog period={period} date={date} personId={personId} openDatabase={openDatabase}
      onClose={() => setPeriod(undefined)} />}
  </>
}

function ReportDialog({ period, date, personId, openDatabase, onClose }: Pick<Props, 'date' | 'personId' | 'openDatabase'> & {
  period: ReportPeriod; onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const headingId = useId()
  const [result, setResult] = useState<{ report: TrainingReport } | { error: string }>()
  const [attempt, setAttempt] = useState(0)
  const [showSheets, setShowSheets] = useState(false)

  useEffect(() => {
    const element = dialog.current!
    const opener = document.activeElement
    element.showModal()
    title.current?.focus()
    return () => {
      element.close()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])

  useEffect(() => {
    let active = true
    void readTrainingReport(openDatabase, period, date, personId).then(
      report => { if (active) setResult({ report }) },
      () => { if (active) setResult({ error: 'Could not read the saved report data. Try again.' }) },
    )
    return () => { active = false }
  }, [openDatabase, period, date, personId, attempt])

  return <dialog ref={dialog} className="report-dialog" aria-labelledby={headingId}
    onCancel={event => { event.preventDefault(); onClose() }}>
    <header className="report-heading">
      <h2 id={headingId} ref={title} tabIndex={-1}>{period === 'day' ? 'Daily report preview' : 'Weekly report preview'}</h2>
      <button type="button" onClick={onClose}>Close</button>
    </header>
    {!result ? <p role="status">Reading saved workouts and journal…</p>
      : 'error' in result ? <><p role="alert">{result.error}</p>
        <button type="button" onClick={() => { setResult(undefined); setAttempt(value => value + 1) }}>Retry report</button></>
      : <>
        <div className="actions report-formats" role="group" aria-label="Export format">
          <button type="button" aria-pressed={!showSheets} onClick={() => setShowSheets(false)}>Markdown report</button>
          <button type="button" aria-pressed={showSheets} onClick={() => setShowSheets(true)}>Google Sheets (TSV)</button>
        </div>
        {showSheets ? <SheetsPreview rows={result.report.sheets.rows} description={period === 'week'
          ? `Completed workouts for the selected journal person, ${result.report.sheets.first} through ${result.report.sheets.last} (Monday–Sunday).`
          : `Completed workouts for the selected journal person, ${result.report.sheets.first}.`} />
          : <ReportPreview report={result.report} />}
      </>}
  </dialog>
}

function ReportPreview({ report }: { report: TrainingReport }) {
  const [copy, setCopy] = useState<'copying' | 'copied' | 'failed'>()
  const [download, setDownload] = useState<'started' | 'failed'>()
  const fallback = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (copy === 'failed') {
      fallback.current?.focus()
      fallback.current?.select()
    }
  }, [copy])

  async function copyReport() {
    setCopy('copying')
    try {
      await navigator.clipboard.writeText(report.markdown)
      setCopy('copied')
    } catch {
      setCopy('failed')
    }
  }

  function downloadReport() {
    try {
      const url = URL.createObjectURL(new Blob([report.markdown], { type: 'text/markdown;charset=utf-8' }))
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = report.filename
        link.click()
        setDownload('started')
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch {
      setDownload('failed')
    }
  }

  return <>
    <div className="actions report-actions">
      <div>
        <button type="button" className="primary" disabled={copy === 'copying'} onClick={() => void copyReport()}>Copy Report</button>
        <div role="status">{copy === 'copied' ? 'Report copied.' : copy === 'copying' ? 'Copying…' : ''}</div>
      </div>
      <div>
        <button type="button" onClick={downloadReport}>Download Markdown</button>
        <div role="status">{download === 'started' ? 'Markdown download started.' : ''}</div>
        {download === 'failed' && <p role="alert">Could not start the download. Try Copy Report.</p>}
      </div>
    </div>
    {copy === 'failed' && <div className="report-fallback">
      <p role="alert">Could not copy automatically. Copy the selected Markdown below, or download the file.</p>
      <label>Markdown to copy manually<textarea ref={fallback} readOnly rows={4} value={report.markdown}
        onFocus={event => event.currentTarget.select()} /></label>
    </div>}
    <article className="report-preview" aria-label={report.title}>
      {report.blocks.map((block, index) => {
        if (block.type === 'heading') {
          const Heading = (['h3', 'h4', 'h5', 'h6'] as const)[block.level - 1]
          return <Heading key={index}>{block.text}</Heading>
        }
        if (block.type === 'paragraph') return <p key={index}>{block.text}</p>
        return <ul key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}</ul>
      })}
    </article>
  </>
}
