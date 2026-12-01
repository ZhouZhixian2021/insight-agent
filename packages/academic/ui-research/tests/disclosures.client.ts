import { fireEvent, screen, waitFor } from '@testing-library/react'

/** Open a native disclosure and wait for its lazily mounted contents. */
export async function openDisclosure(label: string | RegExp) {
  const summary = await screen.findByText(label, { selector: 'summary' })
  const details = summary.closest('details')!
  if (!details.open) fireEvent.click(summary)
  await waitFor(() => {
    if (!details.open || !summary.nextElementSibling) throw new Error('Waiting for disclosure contents')
  })
  return details
}
