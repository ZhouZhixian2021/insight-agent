import { useState, type ReactNode } from 'react'
import css from './RunPanel.module.css'

/** Keep large lists, report frames and diagnostic controls out of the DOM until requested. */
export function RunDisclosure({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <details className={css.disclosure} onToggle={(e) => {
    if (e.target === e.currentTarget) setOpen(e.currentTarget.open)
  }}><summary>{label}</summary>{open && children}</details>
}
