import { useEffect, useId, useRef, useState } from 'react'
import { formatImportSpecification, importReferenceExamples, importReferenceSections, importReferenceTitle } from './sheets-import-reference'
import './SheetsImportReference.css'

type CopyFeedback = { message: string; fallback?: string }

export function SheetsImportReference({ onDismiss }: { onDismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const manualCopy = useRef<HTMLTextAreaElement>(null)
  const titleId = useId()
  const [feedback, setFeedback] = useState<CopyFeedback>()

  useEffect(() => {
    dialog.current?.showModal()
    heading.current?.focus()
  }, [])

  useEffect(() => { if (feedback?.fallback) manualCopy.current?.focus() }, [feedback])

  function dismiss() {
    dialog.current?.close()
    onDismiss()
  }

  async function copy(text: string, label: string) {
    setFeedback(undefined)
    try {
      await navigator.clipboard.writeText(text)
      setFeedback({ message: `${label} copied.` })
    } catch {
      setFeedback({ message: 'Could not copy to the clipboard. Copy the selected text below.', fallback: text })
    }
  }

  return <dialog ref={dialog} className="import-reference" aria-labelledby={titleId} onCancel={event => {
    event.preventDefault()
    dismiss()
  }}>
    <header className="import-reference-header">
      <h2 id={titleId} ref={heading} tabIndex={-1}>{importReferenceTitle}</h2>
      <button type="button" onClick={dismiss}>Close</button>
    </header>
    <div className="import-reference-content" role="region" aria-label="Reference content" tabIndex={0}>
      {importReferenceSections.map(({ title, paragraphs, entries }) => <section key={title}>
        <h3>{title}</h3>
        {paragraphs?.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
        {entries && <dl>{entries.map(({ term, description }) => <div key={term}>
          <dt><code>{term}</code></dt><dd>{description}</dd>
        </div>)}</dl>}
      </section>)}
      <section>
        <h3>Copyable TSV examples</h3>
        {importReferenceExamples.map(({ title, description, tsv }) => <div className="import-reference-example" key={title}>
          <h4>{title}</h4>
          <p>{description}</p>
          <pre tabIndex={0} role="region" aria-label={`${title} TSV`}><code>{tsv}</code></pre>
          <button type="button" aria-label={`Copy TSV: ${title}`} onClick={() => void copy(tsv, title)}>Copy TSV</button>
        </div>)}
      </section>
    </div>
    <footer className="import-reference-footer">
      <div className="actions">
        <button type="button" className="primary" onClick={() => void copy(formatImportSpecification(), 'Import specification')}>Copy Import Specification</button>
        <span role="status">{feedback && !feedback.fallback && feedback.message}</span>
      </div>
      {feedback?.fallback && <>
        <p role="alert">{feedback.message}</p>
        <label>Text to copy manually<textarea ref={manualCopy} readOnly rows={3} value={feedback.fallback}
          onFocus={event => event.currentTarget.select()} /></label>
      </>}
    </footer>
  </dialog>
}
